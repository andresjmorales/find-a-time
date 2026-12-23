import { randomUUID } from "crypto";
import fs from "fs";
import path from "path";
import { Redis } from "@upstash/redis";
import { EventWithAvailability, Availability } from "./types";
import {
  EVENT_RETENTION_DAYS,
  MAX_PARTICIPANTS,
  addDays,
  sameParticipant,
} from "./eventTime";

const LEGACY_STORAGE_KEY = "find-a-time:events";
const EVENT_KEY_PREFIX = "find-a-time:event:";

function eventKey(id: string): string {
  return `${EVENT_KEY_PREFIX}${id}`;
}

/** Normalize stored events so availability always has slotsIfNeeded (backward compat for slotsPrefer). */
function normalizeEvent(e: Record<string, unknown>): EventWithAvailability {
  const availabilityRaw = Array.isArray(e.availability) ? e.availability : [];
  return {
    ...(e as unknown as EventWithAvailability),
    availability: availabilityRaw.map((raw) => {
      const a = (raw ?? {}) as Record<string, unknown>;
      return {
        participantName: String(a.participantName ?? ""),
        timezone: typeof a.timezone === "string" ? a.timezone : undefined,
        slots: Array.isArray(a.slots) ? (a.slots as string[]) : [],
        slotsIfNeeded: Array.isArray(a.slotsIfNeeded)
          ? (a.slotsIfNeeded as string[])
          : Array.isArray(a.slotsPrefer)
            ? (a.slotsPrefer as string[])
            : undefined,
        otherAvailabilityNote:
          typeof a.otherAvailabilityNote === "string"
            ? a.otherAvailabilityNote
            : undefined,
      };
    }),
  };
}

function normalizeEvents(
  events: Record<string, unknown>
): Record<string, EventWithAvailability> {
  const result: Record<string, EventWithAvailability> = {};
  for (const id of Object.keys(events)) {
    result[id] = normalizeEvent(events[id] as Record<string, unknown>);
  }
  return result;
}

/** Supports both Upstash (UPSTASH_*) and Vercel KV (KV_REST_API_*) env names */
function hasRedisConfig(): boolean {
  return !!(
    (process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN) ||
    (process.env.KV_REST_API_URL && process.env.KV_REST_API_TOKEN)
  );
}

function getRedis(): Redis {
  if (process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN) {
    return Redis.fromEnv();
  }
  if (process.env.KV_REST_API_URL && process.env.KV_REST_API_TOKEN) {
    return new Redis({
      url: process.env.KV_REST_API_URL,
      token: process.env.KV_REST_API_TOKEN,
    });
  }
  throw new Error("Redis env vars not set");
}

/**
 * Seconds until this event should be deleted: EVENT_RETENTION_DAYS after the
 * later of its last poll date and its expiration date (never less than that
 * many days from now, so a freshly touched event always has a useful life).
 */
function retentionSeconds(event: EventWithAvailability): number {
  const lastDate = [...event.dates].sort().at(-1);
  const candidates = [Date.now()];
  if (lastDate) candidates.push(Date.parse(`${lastDate}T00:00:00Z`));
  if (event.expiresAt) {
    const exp = Date.parse(
      event.expiresAt.includes("T") ? event.expiresAt : `${event.expiresAt}T00:00:00Z`
    );
    if (Number.isFinite(exp)) candidates.push(exp);
  }
  const anchor = Math.max(...candidates.filter(Number.isFinite));
  const deleteAt = Date.parse(
    `${addDays(new Date(anchor).toISOString().slice(0, 10), EVENT_RETENTION_DAYS)}T00:00:00Z`
  );
  return Math.max(86_400, Math.ceil((deleteAt - Date.now()) / 1000));
}

/** A response with this name exists and the caller didn't ask to replace it. */
export class NameTakenError extends Error {
  constructor() {
    super("Name already taken");
  }
}

export class TooManyParticipantsError extends Error {
  constructor() {
    super("Too many participants");
  }
}

function parseStored(raw: unknown): EventWithAvailability | null {
  if (raw == null) return null;
  const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
  return normalizeEvent(parsed as Record<string, unknown>);
}

// --- File store (local dev when Redis not configured) ---
const DATA_DIR = path.join(process.cwd(), "data");
const EVENTS_FILE = path.join(DATA_DIR, "events.json");

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

function readEventsSync(): Record<string, EventWithAvailability> {
  ensureDataDir();
  if (!fs.existsSync(EVENTS_FILE)) {
    return {};
  }
  const raw = fs.readFileSync(EVENTS_FILE, "utf-8");
  return normalizeEvents(JSON.parse(raw));
}

function writeEventsSync(events: Record<string, EventWithAvailability>) {
  ensureDataDir();
  fs.writeFileSync(EVENTS_FILE, JSON.stringify(events, null, 2));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Migrate one event out of the legacy all-events blob into a per-event key.
 * Safe to call concurrently; last writer wins for the per-event key (same data).
 */
async function migrateLegacyEvent(
  redis: Redis,
  id: string
): Promise<EventWithAvailability | null> {
  const raw = await redis.get(LEGACY_STORAGE_KEY);
  if (raw == null) return null;
  const parsed = typeof raw === "string" ? JSON.parse(raw as string) : raw;
  const events = normalizeEvents(parsed as Record<string, unknown>);
  const event = events[id];
  if (!event) return null;
  await redis.set(eventKey(id), JSON.stringify(event), {
    ex: retentionSeconds(event),
  });
  return event;
}

async function readEventRedis(id: string): Promise<EventWithAvailability | null> {
  const redis = getRedis();
  const raw = await redis.get(eventKey(id));
  const direct = parseStored(raw);
  if (direct) return direct;
  return migrateLegacyEvent(redis, id);
}

async function writeEventRedis(event: EventWithAvailability): Promise<void> {
  const redis = getRedis();
  await redis.set(eventKey(event.id), JSON.stringify(event), {
    ex: retentionSeconds(event),
  });
}

/**
 * Acquire a short-lived lock so concurrent availability writes for the same
 * event don't clobber each other (classic read-modify-write race).
 */
async function withEventLock<T>(
  id: string,
  fn: () => Promise<T>
): Promise<T> {
  const redis = getRedis();
  const lockKey = `${EVENT_KEY_PREFIX}lock:${id}`;
  const token = randomUUID();
  for (let attempt = 0; attempt < 8; attempt++) {
    const locked = await redis.set(lockKey, token, { nx: true, px: 4000 });
    if (locked) {
      try {
        return await fn();
      } finally {
        // Only release the lock if it's still ours (it may have expired and
        // been taken by another request if fn ran unusually long).
        await redis
          .eval(
            "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end",
            [lockKey],
            [token]
          )
          .catch((err) => console.error("Lock release failed:", err));
      }
    }
    await sleep(40 + attempt * 30);
  }
  throw new Error("Could not acquire event lock");
}

export async function createEvent(
  event: EventWithAvailability
): Promise<EventWithAvailability> {
  if (hasRedisConfig()) {
    const redis = getRedis();
    // NX: refuse to overwrite if an ID somehow already exists
    const ok = await redis.set(eventKey(event.id), JSON.stringify(event), {
      nx: true,
      ex: retentionSeconds(event),
    });
    if (!ok) {
      throw new Error("Event ID collision");
    }
    return event;
  }

  const events = readEventsSync();
  if (Object.hasOwn(events, event.id)) {
    throw new Error("Event ID collision");
  }
  events[event.id] = event;
  writeEventsSync(events);
  return event;
}

export async function getEvent(
  id: string
): Promise<EventWithAvailability | null> {
  if (hasRedisConfig()) {
    return readEventRedis(id);
  }
  const events = readEventsSync();
  return Object.hasOwn(events, id) ? events[id] : null;
}

/** Read-modify-write one event. Returns null if it doesn't exist. */
async function updateEvent(
  id: string,
  update: (event: EventWithAvailability) => EventWithAvailability
): Promise<EventWithAvailability | null> {
  if (hasRedisConfig()) {
    return withEventLock(id, async () => {
      const event = await readEventRedis(id);
      if (!event) return null;
      const updated = update(event);
      await writeEventRedis(updated);
      return updated;
    });
  }

  const events = readEventsSync();
  if (!Object.hasOwn(events, id)) return null;
  const updated = update(events[id]);
  events[id] = updated;
  writeEventsSync(events);
  return updated;
}

export interface SaveAvailabilityOptions {
  /** Replace an existing response with the same name instead of throwing NameTakenError. */
  replaceExisting?: boolean;
  /** Name this response was saved under before; that entry is removed (rename). */
  previousName?: string;
}

export async function saveAvailability(
  eventId: string,
  entry: Availability,
  { replaceExisting = true, previousName }: SaveAvailabilityOptions = {}
): Promise<EventWithAvailability | null> {
  return updateEvent(eventId, (event) => {
    const renaming =
      !!previousName && !sameParticipant(previousName, entry.participantName);
    const existing = renaming
      ? event.availability.filter(
          (a) => !sameParticipant(a.participantName, previousName)
        )
      : event.availability;
    const others = existing.filter(
      (a) => !sameParticipant(a.participantName, entry.participantName)
    );
    const nameTaken = others.length < existing.length;
    if (nameTaken && !replaceExisting) throw new NameTakenError();
    if (others.length >= MAX_PARTICIPANTS) throw new TooManyParticipantsError();
    return { ...event, availability: [...others, entry] };
  });
}

/** Remove a response by name. Removing one that's already gone is not an error. */
export async function deleteAvailability(
  eventId: string,
  participantName: string
): Promise<EventWithAvailability | null> {
  return updateEvent(eventId, (event) => ({
    ...event,
    availability: event.availability.filter(
      (a) => !sameParticipant(a.participantName, participantName)
    ),
  }));
}

import fs from "fs";
import path from "path";
import postgres from "postgres";
import { EventWithAvailability, Availability } from "./types";
import {
  EVENT_RETENTION_DAYS,
  MAX_PARTICIPANTS,
  addDays,
  sameParticipant,
} from "./eventTime";

/** Normalize stored events so availability always has slotsIfNeeded (backward compat for slotsPrefer). */
export function normalizeEvent(e: Record<string, unknown>): EventWithAvailability {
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

/**
 * When this event should be deleted: EVENT_RETENTION_DAYS after the later of
 * its last poll date, its expiration date and now (so a freshly touched event
 * always has a useful life).
 */
export function deleteAfter(event: EventWithAvailability): Date {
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
  return new Date(
    `${addDays(new Date(anchor).toISOString().slice(0, 10), EVENT_RETENTION_DAYS)}T00:00:00Z`
  );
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

// --- Postgres store (production) ---
// Plain Postgres via DATABASE_URL (POSTGRES_URL also accepted). Any Postgres
// host works; on a pooled (PgBouncer-style) URL, prepared statements are off.

function databaseUrl(): string | undefined {
  return process.env.DATABASE_URL || process.env.POSTGRES_URL || undefined;
}

function hasDatabaseConfig(): boolean {
  return !!databaseUrl();
}

let sqlClient: postgres.Sql | null = null;

function getSql(): postgres.Sql {
  if (!sqlClient) {
    const url = databaseUrl();
    if (!url) throw new Error("DATABASE_URL not set");
    sqlClient = postgres(url, {
      prepare: false,
      max: 3,
      idle_timeout: 20,
      connect_timeout: 15,
    });
  }
  return sqlClient;
}

let schemaReady: Promise<void> | null = null;

/** Create the table on first use, so a new database needs no manual setup. */
function db(): Promise<postgres.Sql> {
  const sql = getSql();
  if (!schemaReady) {
    schemaReady = (async () => {
      await sql`
        CREATE TABLE IF NOT EXISTS events (
          id text PRIMARY KEY,
          data jsonb NOT NULL,
          delete_after timestamptz NOT NULL,
          created_at timestamptz NOT NULL DEFAULT now(),
          updated_at timestamptz NOT NULL DEFAULT now()
        )`;
      await sql`CREATE INDEX IF NOT EXISTS events_delete_after_idx ON events (delete_after)`;
    })().catch((err) => {
      schemaReady = null;
      throw err;
    });
  }
  return schemaReady.then(() => sql);
}

function toJson(event: EventWithAvailability): postgres.JSONValue {
  return JSON.parse(JSON.stringify(event)) as postgres.JSONValue;
}

function parseRow(data: unknown): EventWithAvailability {
  const parsed = typeof data === "string" ? JSON.parse(data) : data;
  return normalizeEvent(parsed as Record<string, unknown>);
}

/** Delete polls past their retention date. Returns how many were removed. */
export async function deleteExpiredEvents(): Promise<number> {
  if (!hasDatabaseConfig()) return 0;
  const sql = await db();
  const result = await sql`DELETE FROM events WHERE delete_after <= now()`;
  return result.count;
}

// --- File store (local dev when DATABASE_URL is not set) ---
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

export async function createEvent(
  event: EventWithAvailability
): Promise<EventWithAvailability> {
  if (hasDatabaseConfig()) {
    const sql = await db();
    // Refuse to overwrite if an ID somehow already exists
    const rows = await sql`
      INSERT INTO events (id, data, delete_after)
      VALUES (${event.id}, ${sql.json(toJson(event))}, ${deleteAfter(event)})
      ON CONFLICT (id) DO NOTHING
      RETURNING id`;
    if (rows.length === 0) {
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
  if (hasDatabaseConfig()) {
    const sql = await db();
    const rows = await sql`
      SELECT data FROM events WHERE id = ${id} AND delete_after > now()`;
    return rows.length ? parseRow(rows[0].data) : null;
  }
  const events = readEventsSync();
  return Object.hasOwn(events, id) ? events[id] : null;
}

/** Read-modify-write one event. Returns null if it doesn't exist. */
async function updateEvent(
  id: string,
  update: (event: EventWithAvailability) => EventWithAvailability
): Promise<EventWithAvailability | null> {
  if (hasDatabaseConfig()) {
    const sql = await db();
    // The row lock (FOR UPDATE) keeps concurrent availability writes for the
    // same event from clobbering each other.
    return sql.begin(async (tx) => {
      const rows = await tx`
        SELECT data FROM events
        WHERE id = ${id} AND delete_after > now()
        FOR UPDATE`;
      if (!rows.length) return null;
      const updated = update(parseRow(rows[0].data));
      await tx`
        UPDATE events
        SET data = ${tx.json(toJson(updated))},
            delete_after = ${deleteAfter(updated)},
            updated_at = now()
        WHERE id = ${id}`;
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

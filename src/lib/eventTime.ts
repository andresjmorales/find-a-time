import { Event, EventWithAvailability } from "./types";

/** Max dates allowed when creating an event (matches home UI). */
export const MAX_EVENT_DATES = 7;

/** Reasonable bounds for free-text fields. */
export const MAX_EVENT_NAME_LENGTH = 120;
export const MAX_PARTICIPANT_NAME_LENGTH = 80;
export const MAX_OTHER_NOTE_LENGTH = 500;

/** Cap on respondents per event, so a single poll can't grow without bound. */
export const MAX_PARTICIPANTS = 200;

/**
 * Events are deleted automatically this many days after their last poll date
 * (or expiration date, whichever is later), so storage doesn't grow forever.
 */
export const EVENT_RETENTION_DAYS = 90;

/** Event ids: 8-char base64url today; older events used UUIDs. */
const EVENT_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

export function isValidEventId(id: string): boolean {
  return EVENT_ID_RE.test(id);
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const SLOT_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:(?:00|30)$/;

export function isValidDateString(value: string): boolean {
  if (!DATE_RE.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

export function isValidTimeZone(value: string | undefined): boolean {
  if (!value) return true;
  try {
    new Intl.DateTimeFormat("en", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

const offsetFormatterCache = new Map<string, Intl.DateTimeFormat>();

function getOffsetFormatter(timeZone: string): Intl.DateTimeFormat {
  let f = offsetFormatterCache.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
      hourCycle: "h23",
    });
    offsetFormatterCache.set(timeZone, f);
  }
  return f;
}

/** Offset (ms) of `timeZone` from UTC at the given instant: local wall time minus UTC. */
function getTimeZoneOffsetMs(utcMs: number, timeZone: string): number {
  const parts = getOffsetFormatter(timeZone).formatToParts(new Date(utcMs));
  const get = (type: string) =>
    Number(parts.find((p) => p.type === type)?.value ?? 0);
  const asUtc = Date.UTC(
    get("year"),
    get("month") - 1,
    get("day"),
    get("hour") % 24,
    get("minute"),
    get("second")
  );
  // Drop sub-second precision from the input so the difference is whole seconds.
  return asUtc - Math.floor(utcMs / 1000) * 1000;
}

const zonedCache = new Map<string, number>();

/**
 * Convert a wall-clock time in `timeZone` to a UTC Date.
 * Minute may be any 0–59 (used for expiration end-of-day). `hour` may be 24
 * (midnight at the end of `dateStr`). For wall times skipped by a DST
 * transition, the result is the instant just after the gap.
 */
export function zonedDateTimeToUtc(
  dateStr: string,
  hour: number,
  minute: number,
  timeZone: string
): Date {
  const cacheKey = `${timeZone}|${dateStr}|${hour}|${minute}`;
  const cached = zonedCache.get(cacheKey);
  if (cached !== undefined) return new Date(cached);

  const [y, m, d] = dateStr.split("-").map(Number);
  const wallAsUtc = Date.UTC(y, m - 1, d, hour, minute, 0);
  let result = wallAsUtc;
  try {
    // A DST transition never happens twice within 48h, so the offsets a day
    // before and a day after cover every possible offset for this wall time.
    const before = getTimeZoneOffsetMs(wallAsUtc - 86_400_000, timeZone);
    const after = getTimeZoneOffsetMs(wallAsUtc + 86_400_000, timeZone);
    const valid = [...new Set([before, after])]
      .map((offset) => wallAsUtc - offset)
      .filter((c) => c - (wallAsUtc - getTimeZoneOffsetMs(c, timeZone)) === 0)
      .sort((a, b) => a - b);
    // Ambiguous (fall back): first occurrence. Gap (spring forward): the
    // instant the clock jumps to, i.e. the wall time read with the old offset.
    result = valid.length > 0 ? valid[0] : wallAsUtc - before;
  } catch {
    result = wallAsUtc;
  }
  if (zonedCache.size > 5000) zonedCache.clear();
  zonedCache.set(cacheKey, result);
  return new Date(result);
}

/** Calendar date (YYYY-MM-DD) of an instant as seen in `timeZone`. */
export function dateInTimeZone(date: Date, timeZone: string): string {
  const parts = getOffsetFormatter(timeZone).formatToParts(date);
  const get = (type: string) =>
    String(parts.find((p) => p.type === type)?.value ?? "");
  return `${get("year")}-${get("month").padStart(2, "0")}-${get("day").padStart(2, "0")}`;
}

/** Whole-day difference between two YYYY-MM-DD strings (b - a). */
export function dayDiff(a: string, b: string): number {
  const [ay, am, ad] = a.split("-").map(Number);
  const [by, bm, bd] = b.split("-").map(Number);
  return Math.round(
    (Date.UTC(by, bm - 1, bd) - Date.UTC(ay, am - 1, ad)) / 86_400_000
  );
}

/** Shift a YYYY-MM-DD string by `days`. */
export function addDays(dateStr: string, days: number): string {
  const [y, m, d] = dateStr.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}-${String(dt.getUTCDate()).padStart(2, "0")}`;
}

/** "9:00 AM", "12:00 AM" (for 0 or 24 = midnight). */
export function formatHourLabel(hour: number, withMinutes = true): string {
  const h24 = hour % 24;
  const ampm = h24 >= 12 ? "PM" : "AM";
  const h = h24 % 12 === 0 ? 12 : h24 % 12;
  return withMinutes ? `${h}:00 ${ampm}` : `${h} ${ampm}`;
}

/**
 * Expiration is a calendar date (YYYY-MM-DD) meaning end of that day in the
 * event's timezone (UTC if unset). Full ISO strings are parsed as-is.
 */
export function getExpirationInstant(
  expiresAt: string,
  eventTimezone?: string
): Date {
  if (expiresAt.includes("T")) return new Date(expiresAt);
  const tz =
    eventTimezone && isValidTimeZone(eventTimezone) ? eventTimezone : "UTC";
  return zonedDateTimeToUtc(expiresAt, 23, 59, tz);
}

export function isEventExpired(
  event: Pick<Event, "expiresAt" | "eventTimezone">,
  now: Date = new Date()
): boolean {
  if (!event.expiresAt) return false;
  return now.getTime() > getExpirationInstant(event.expiresAt, event.eventTimezone).getTime();
}

export function shouldHideResults(
  event: Pick<Event, "expiresAt" | "eventTimezone" | "hideResultsUntilExpiration">,
  now: Date = new Date()
): boolean {
  return (
    !!event.hideResultsUntilExpiration &&
    !!event.expiresAt &&
    !isEventExpired(event, now)
  );
}

/**
 * Shape an event for API responses. While results are hidden until expiration,
 * nobody's availability leaves the server — only the response count.
 */
export function toPublicEvent(
  event: EventWithAvailability,
  now: Date = new Date()
): EventWithAvailability {
  const responseCount = event.availability.length;
  if (shouldHideResults(event, now)) {
    return { ...event, availability: [], responseCount, resultsHidden: true };
  }
  return { ...event, responseCount };
}

export function slotKey(date: string, hour: number, half: 0 | 1): string {
  return `${date}T${String(hour).padStart(2, "0")}:${half === 0 ? "00" : "30"}`;
}

/** Build the set of valid slot keys for an event's date/hour window. */
export function buildValidSlotSet(
  dates: string[],
  startHour: number,
  endHour: number
): Set<string> {
  const valid = new Set<string>();
  for (const date of dates) {
    for (let hour = startHour; hour < endHour; hour++) {
      valid.add(slotKey(date, hour, 0));
      valid.add(slotKey(date, hour, 1));
    }
  }
  return valid;
}

export function filterValidSlots(
  slots: unknown,
  valid: Set<string>
): string[] {
  if (!Array.isArray(slots)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const s of slots) {
    if (typeof s !== "string" || !SLOT_RE.test(s) || !valid.has(s)) continue;
    if (seen.has(s)) continue;
    seen.add(s);
    out.push(s);
  }
  return out;
}

export function normalizeParticipantName(name: string): string {
  return name.trim().replace(/\s+/g, " ");
}

/** Case-insensitive match for re-submitting as the same person. */
export function sameParticipant(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

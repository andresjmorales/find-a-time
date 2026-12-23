/** Timezone option for dropdowns: value is IANA id, label includes abbrev (e.g. PST) */
export interface TimezoneOption {
  value: string;
  label: string;
}

/** Major US timezones first, then 12 other common global ones. */
const CURATED_TIMEZONE_IDS = [
  // American (major)
  "America/Los_Angeles",   // Pacific
  "America/Denver",       // Mountain
  "America/Chicago",      // Central
  "America/New_York",     // Eastern
  "America/Anchorage",    // Alaska
  "Pacific/Honolulu",     // Hawaii
  // Popular global (12)
  "UTC",
  "Europe/London",
  "Europe/Paris",
  "Europe/Berlin",
  "Asia/Dubai",
  "Asia/Kolkata",
  "Asia/Shanghai",
  "Asia/Tokyo",
  "Australia/Sydney",
  "Pacific/Auckland",
  "America/Sao_Paulo",
  "America/Toronto",
  "Europe/Moscow",
];

function getLabel(value: string): string {
  try {
    const formatter = new Intl.DateTimeFormat("en", {
      timeZone: value,
      timeZoneName: "short",
    });
    const parts = formatter.formatToParts(new Date());
    const tzPart = parts.find((p) => p.type === "timeZoneName");
    if (tzPart?.value) {
      return `${value} (${tzPart.value})`;
    }
  } catch {
    // fallback
  }
  return value;
}

/** Short display name for a timezone (e.g. "CST", "PST") for messages. */
export function getTimezoneShortName(value: string): string {
  try {
    const formatter = new Intl.DateTimeFormat("en", {
      timeZone: value,
      timeZoneName: "short",
    });
    const parts = formatter.formatToParts(new Date());
    const tzPart = parts.find((p) => p.type === "timeZoneName");
    if (tzPart?.value) return tzPart.value;
  } catch {
    // fallback
  }
  return value;
}

import { zonedDateTimeToUtc } from "./eventTime";

/**
 * Get the UTC Date that corresponds to (dateStr, hour, half) interpreted in eventTimezone.
 * Used to convert creator's grid times to viewer's timezone for display.
 */
export function getSlotUtcDate(
  dateStr: string,
  hour: number,
  half: 0 | 1,
  eventTimezone: string
): Date {
  const minute = half === 0 ? 0 : 30;
  return zonedDateTimeToUtc(dateStr, hour, minute, eventTimezone);
}

/** "9 AM", "9:30 AM": minutes are shown only when they aren't :00. */
function formatClockTime(date: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en", {
    timeZone,
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  const minute = get("minute");
  return `${get("hour")}${minute === "00" ? "" : `:${minute}`} ${get("dayPeriod").toUpperCase()}`;
}

/**
 * Format a slot (date, hour, half) in event TZ for display in viewer TZ.
 * Zones offset by 30/45 minutes (e.g. India, Nepal) turn on-the-hour slots into
 * "10:30 PM", so minutes come from the converted time, not from `half`.
 */
export function formatSlotTimeInTimezone(
  dateStr: string,
  hour: number,
  half: 0 | 1,
  eventTimezone: string,
  viewerTimezone: string
): string {
  return formatClockTime(
    getSlotUtcDate(dateStr, hour, half, eventTimezone),
    viewerTimezone
  );
}

/** Curated list: major US (Pacific, Mountain, Central, Eastern, Alaska, Hawaii) + 12 common global timezones. */
/** Pass currentTimezone (e.g. from the browser) to prepend it if it's not in the list. */
export function getTimezoneOptions(currentTimezone?: string): TimezoneOption[] {
  const base = CURATED_TIMEZONE_IDS.map((value) => ({
    value,
    label: getLabel(value),
  }));
  if (
    currentTimezone &&
    currentTimezone.trim() &&
    !CURATED_TIMEZONE_IDS.includes(currentTimezone)
  ) {
    return [
      { value: currentTimezone, label: getLabel(currentTimezone) },
      ...base,
    ];
  }
  return base;
}

/** UTC start and end of a run of slots; it ends 30 min after `lastSlot` starts. */
export function slotRangeToUtc(
  firstSlot: string,
  lastSlot: string,
  eventTimezone: string
): { start: Date; end: Date } {
  const toUtc = (slot: string) => {
    const [dateStr, timePart] = slot.split("T");
    const [hourStr, minuteStr] = (timePart ?? "00:00").split(":");
    const half = (parseInt(minuteStr, 10) || 0) >= 30 ? 1 : 0;
    return getSlotUtcDate(dateStr, parseInt(hourStr, 10), half, eventTimezone);
  };
  return {
    start: toUtc(firstSlot),
    end: new Date(toUtc(lastSlot).getTime() + 30 * 60 * 1000),
  };
}

/**
 * Label for a run of consecutive slots, e.g. "Mon, Dec 14 @ 9 AM – 10:30 AM".
 * `firstSlot`/`lastSlot` are slot keys in eventTimezone; the range ends 30 min
 * after lastSlot starts. Without an event timezone, times are shown as stored.
 */
export function formatSlotRangeLabel(
  firstSlot: string,
  lastSlot: string,
  eventTimezone: string | undefined,
  displayTimezone: string | undefined
): string {
  const srcTz = eventTimezone || "UTC";
  const dstTz = eventTimezone ? displayTimezone || eventTimezone : "UTC";
  const { start, end } = slotRangeToUtc(firstSlot, lastSlot, srcTz);
  const dateFormatter = new Intl.DateTimeFormat("en", {
    timeZone: dstTz,
    weekday: "short",
    month: "short",
    day: "numeric",
  });
  return `${dateFormatter.format(start)} @ ${formatClockTime(start, dstTz)} – ${formatClockTime(end, dstTz)}`;
}

import { slotRangeToUtc } from "./timezones";

export interface CalendarEntry {
  title: string;
  /** First and last half-hour slot keys, in eventTimezone. */
  firstSlot: string;
  lastSlot: string;
  /** Unset on very old polls; times are then exported without a zone ("floating"). */
  eventTimezone?: string;
  /** Link back to the poll. */
  url: string;
}

/** Date as YYYYMMDDTHHMMSS, with a trailing Z when it's a real UTC instant. */
function formatStamp(date: Date, floating = false): string {
  const stamp = date.toISOString().slice(0, 19).replace(/[-:]/g, "");
  return floating ? stamp : `${stamp}Z`;
}

function getStamps(entry: CalendarEntry): { start: string; end: string } {
  const { start, end } = slotRangeToUtc(
    entry.firstSlot,
    entry.lastSlot,
    entry.eventTimezone || "UTC"
  );
  const floating = !entry.eventTimezone;
  return { start: formatStamp(start, floating), end: formatStamp(end, floating) };
}

export function getGoogleCalendarUrl(entry: CalendarEntry): string {
  const { start, end } = getStamps(entry);
  const params = new URLSearchParams({
    action: "TEMPLATE",
    text: entry.title,
    dates: `${start}/${end}`,
    details: entry.url,
  });
  return `https://calendar.google.com/calendar/render?${params}`;
}

/** Escape text values per RFC 5545. */
function escapeText(value: string): string {
  return value.replace(/[\\;,]/g, "\\$&").replace(/\r?\n/g, "\\n");
}

/** Split lines longer than 75 bytes, as RFC 5545 requires (without cutting a character). */
function foldLine(line: string): string {
  const encoder = new TextEncoder();
  let out = "";
  let bytes = 0;
  for (const char of line) {
    const size = encoder.encode(char).length;
    if (bytes + size > 75) {
      out += "\r\n ";
      bytes = 1;
    }
    out += char;
    bytes += size;
  }
  return out;
}

export function buildIcs(entry: CalendarEntry, now: Date = new Date()): string {
  const { start, end } = getStamps(entry);
  const pollId = entry.url.split("/").pop();
  return (
    [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//find-a-time//EN",
      "BEGIN:VEVENT",
      `UID:${pollId}-${start}@find-a-time`,
      `DTSTAMP:${formatStamp(now)}`,
      `DTSTART:${start}`,
      `DTEND:${end}`,
      `SUMMARY:${escapeText(entry.title)}`,
      `DESCRIPTION:${escapeText(entry.url)}`,
      `URL:${entry.url}`,
      "END:VEVENT",
      "END:VCALENDAR",
    ]
      .map(foldLine)
      .join("\r\n") + "\r\n"
  );
}

"use client";

import { useState } from "react";
import { buildIcs, getGoogleCalendarUrl, type CalendarEntry } from "@/lib/calendar";

function downloadIcs(entry: CalendarEntry) {
  const blob = new Blob([buildIcs(entry)], { type: "text/calendar;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "event.ics";
  document.body.appendChild(link);
  link.click();
  link.remove();
  // Give the browser time to start the download before the URL goes away.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

const LINK_CLASS = "font-medium text-violet-600 underline hover:text-violet-700";

/** "Add to calendar" link that expands into the available formats. */
export default function AddToCalendar(entry: CalendarEntry) {
  const [open, setOpen] = useState(false);

  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className={LINK_CLASS}>
        Add to calendar
      </button>
    );
  }
  return (
    <span>
      <a
        href={getGoogleCalendarUrl(entry)}
        target="_blank"
        rel="noopener noreferrer"
        className={LINK_CLASS}
      >
        Google
      </a>
      {" · "}
      <button type="button" onClick={() => downloadIcs(entry)} className={LINK_CLASS}>
        Apple / Outlook (.ics)
      </button>
    </span>
  );
}

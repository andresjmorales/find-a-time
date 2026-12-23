"use client";

import { useState, useSyncExternalStore } from "react";

interface DatePickerProps {
  selectedDates: string[];
  onDatesChange: (dates: string[]) => void;
  /** Maximum number of dates that can be selected (optional). */
  maxDates?: number;
}

function getDaysInMonth(year: number, month: number): number {
  return new Date(year, month + 1, 0).getDate();
}

function getFirstDayOfMonth(year: number, month: number): number {
  return new Date(year, month, 1).getDay();
}

function formatDate(year: number, month: number, day: number): string {
  return `${year}-${String(month + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function getTodayStr(): string {
  const d = new Date();
  return formatDate(d.getFullYear(), d.getMonth(), d.getDate());
}

function subscribeToCalendarDay(onStoreChange: () => void): () => void {
  const onVisible = () => onStoreChange();
  document.addEventListener("visibilitychange", onVisible);
  // Re-check periodically in case the tab stays open past midnight.
  const id = window.setInterval(onStoreChange, 60_000);
  return () => {
    document.removeEventListener("visibilitychange", onVisible);
    window.clearInterval(id);
  };
}

const WEEKDAYS = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];

/**
 * Same-size stand-in for the prerendered HTML. The page is static, so rendering
 * a real month there would freeze it at build time.
 */
function DatePickerPlaceholder() {
  return (
    <div className="w-full max-w-sm" aria-hidden>
      <div className="mb-4 py-1.5">&nbsp;</div>
      <div className="grid grid-cols-7 gap-1 text-center text-sm">
        {WEEKDAYS.map((day) => (
          <div key={day} className="font-medium text-gray-500 py-1">
            {day}
          </div>
        ))}
        {Array.from({ length: 35 }).map((_, i) => (
          <div key={i} className="py-2">
            &nbsp;
          </div>
        ))}
      </div>
    </div>
  );
}

export default function DatePicker({
  selectedDates,
  onDatesChange,
  maxDates,
}: DatePickerProps) {
  // Client-only "today" so SSR/build never bakes in a server timezone date.
  const todayStr = useSyncExternalStore(
    subscribeToCalendarDay,
    getTodayStr,
    () => ""
  );
  /** Month being viewed ("YYYY-MM"), once the user has interacted; until then it follows the dates. */
  const [pinnedMonth, setPinnedMonth] = useState<string | null>(null);

  if (!todayStr) return <DatePickerPlaceholder />;

  const viewKey = pinnedMonth ?? (selectedDates[0] ?? todayStr).slice(0, 7);
  const viewYear = Number(viewKey.slice(0, 4));
  const viewMonth = Number(viewKey.slice(5, 7)) - 1;

  const daysInMonth = getDaysInMonth(viewYear, viewMonth);
  const firstDay = getFirstDayOfMonth(viewYear, viewMonth);

  const monthName = new Date(viewYear, viewMonth).toLocaleString("default", {
    month: "long",
    year: "numeric",
  });

  function toggleDate(dateStr: string) {
    // Deselecting the first date shouldn't make the calendar jump to another month.
    setPinnedMonth(viewKey);
    if (selectedDates.includes(dateStr)) {
      onDatesChange(selectedDates.filter((d) => d !== dateStr));
    } else if (maxDates == null || selectedDates.length < maxDates) {
      const next = [...selectedDates, dateStr].sort();
      onDatesChange(next);
    }
  }

  function shiftMonth(delta: number) {
    const d = new Date(viewYear, viewMonth + delta, 1);
    setPinnedMonth(formatDate(d.getFullYear(), d.getMonth(), 1).slice(0, 7));
  }

  return (
    <div className="w-full max-w-sm">
      <div className="flex items-center justify-between mb-4">
        <button
          type="button"
          onClick={() => shiftMonth(-1)}
          aria-label="Previous month"
          className="p-2 hover:bg-gray-100 rounded-lg text-gray-600 transition-colors"
        >
          <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
          </svg>
        </button>
        <h3 className="font-semibold text-gray-800">{monthName}</h3>
        <button
          type="button"
          onClick={() => shiftMonth(1)}
          aria-label="Next month"
          className="p-2 hover:bg-gray-100 rounded-lg text-gray-600 transition-colors"
        >
          <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
          </svg>
        </button>
      </div>

      <div className="grid grid-cols-7 gap-1 text-center text-sm">
        {WEEKDAYS.map((day) => (
          <div key={day} className="font-medium text-gray-500 py-1">
            {day}
          </div>
        ))}

        {Array.from({ length: firstDay }).map((_, i) => (
          <div key={`empty-${i}`} />
        ))}

        {Array.from({ length: daysInMonth }).map((_, i) => {
          const day = i + 1;
          const dateStr = formatDate(viewYear, viewMonth, day);
          const isSelected = selectedDates.includes(dateStr);
          const isPast = dateStr < todayStr;

          return (
            <button
              key={day}
              type="button"
              aria-pressed={isSelected}
              onClick={() => !isPast && toggleDate(dateStr)}
              disabled={isPast}
              className={`
                py-2 rounded-lg text-sm font-medium transition-all
                ${isPast ? "text-gray-300 cursor-not-allowed" : "cursor-pointer hover:bg-emerald-50"}
                ${isSelected ? "bg-emerald-500 text-white hover:bg-emerald-600" : ""}
                ${dateStr === todayStr && !isSelected ? "ring-2 ring-emerald-300" : ""}
              `}
              style={isSelected ? { backgroundColor: "#10b981", color: "#fff" } : undefined}
            >
              {day}
            </button>
          );
        })}
      </div>
    </div>
  );
}

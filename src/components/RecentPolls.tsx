"use client";

import { useSyncExternalStore } from "react";
import Link from "next/link";
import {
  forgetPoll,
  getNoRecentPolls,
  getRecentPolls,
  subscribeRecentPolls,
} from "@/lib/recentPolls";

function formatDay(dateStr: string): string {
  return new Date(`${dateStr}T12:00:00`).toLocaleDateString("default", {
    month: "short",
    day: "numeric",
  });
}

function formatDates(dates: string[]): string {
  const first = formatDay(dates[0]);
  return dates.length === 1 ? first : `${first} – ${formatDay(dates[dates.length - 1])}`;
}

/** Links back to polls opened in this browser, so a lost link isn't a lost poll. */
export default function RecentPolls() {
  const polls = useSyncExternalStore(subscribeRecentPolls, getRecentPolls, getNoRecentPolls);
  if (polls.length === 0) return null;

  return (
    <section className="mt-10 pt-6 border-t border-slate-200" aria-labelledby="recent-polls">
      <h2 id="recent-polls" className="text-sm font-medium text-slate-700 mb-2">
        Your recent polls
      </h2>
      <ul className="bg-white rounded-xl border border-slate-200 divide-y divide-slate-100">
        {polls.map((poll) => (
          <li key={poll.id} className="flex items-center">
            <Link
              href={`/event/${poll.id}`}
              className="flex-1 min-w-0 flex items-baseline gap-2 px-4 py-2.5 text-sm hover:text-violet-700"
            >
              <span className="truncate font-medium text-violet-600">{poll.name}</span>
              <span className="shrink-0 text-xs text-slate-500">{formatDates(poll.dates)}</span>
            </Link>
            <button
              type="button"
              onClick={() => forgetPoll(poll.id)}
              aria-label={`Remove ${poll.name} from this list`}
              title="Remove from this list"
              className="shrink-0 px-4 py-2.5 text-slate-400 hover:text-slate-700"
            >
              ×
            </button>
          </li>
        ))}
      </ul>
      <p className="mt-2 text-xs text-slate-500">
        Only saved in this browser. Removing one here doesn’t delete the poll.
      </p>
    </section>
  );
}

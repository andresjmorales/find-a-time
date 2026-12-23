"use client";

import { useState, useEffect, useCallback, useMemo, useRef, useSyncExternalStore } from "react";
import Link from "next/link";
import { useParams, useSearchParams, useRouter, usePathname } from "next/navigation";
import AddToCalendar from "@/components/AddToCalendar";
import AvailabilityGrid from "@/components/AvailabilityGrid";
import { forgetPoll, rememberPoll } from "@/lib/recentPolls";
import { Availability, EventWithAvailability } from "@/lib/types";
import { getTimezoneOptions, getTimezoneShortName, formatSlotRangeLabel } from "@/lib/timezones";
import { availabilityColors, getUnavailableTextUnselectedHex } from "@/lib/availabilityColors";
import { getSlotScoreValue, DEFAULT_IF_NEEDED_WEIGHT } from "@/lib/scoring";
import {
  formatHourLabel,
  isEventExpired,
  isValidTimeZone,
  sameParticipant,
  shouldHideResults,
} from "@/lib/eventTime";

/** Remembers which name this browser responded with, so returning visitors can edit. */
function myNameStorageKey(eventId: string): string {
  return `find-a-time:my-name:${eventId}`;
}

function readMyName(eventId: string): string | null {
  try {
    return window.localStorage.getItem(myNameStorageKey(eventId));
  } catch {
    return null;
  }
}

function writeMyName(eventId: string, name: string) {
  try {
    window.localStorage.setItem(myNameStorageKey(eventId), name);
  } catch {
    // Private mode / storage disabled: editing later just won't be pre-filled.
  }
}

function clearMyName(eventId: string) {
  try {
    window.localStorage.removeItem(myNameStorageKey(eventId));
  } catch {
    // Storage disabled: nothing was saved.
  }
}

function subscribeNoop(): () => void {
  return () => {};
}

function canNativeShare(): boolean {
  return typeof navigator !== "undefined" && typeof navigator.share === "function";
}

function formatExpirationDate(expiresAt: string): string {
  if (expiresAt.includes("T")) {
    return new Date(expiresAt).toLocaleString(undefined, {
      weekday: "short",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });
  }
  return new Date(`${expiresAt}T12:00:00`).toLocaleDateString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
  });
}

function getDefaultTimezone(): string {
  if (typeof Intl !== "undefined" && Intl.DateTimeFormat) {
    return Intl.DateTimeFormat().resolvedOptions().timeZone;
  }
  return "UTC";
}

function slotKey(date: string, hour: number, half: number): string {
  return `${date}T${String(hour).padStart(2, "0")}:${half === 0 ? "00" : "30"}`;
}

/** Name who can't make it, as long as the list stays short. */
const MAX_MISSING_NAMES = 3;

/** "everyone but Ana and Dev", or "" when nobody is missing or most people are. */
function formatMissing(names: string[], availableCount: number): string {
  if (names.length === 0 || names.length > MAX_MISSING_NAMES) return "";
  if (names.length >= availableCount) return "";
  return `everyone but ${new Intl.ListFormat("en").format(names)}`;
}

interface TopSlot {
  slot: string;
  lastSlot: string;
  label: string;
  score: number;
  availableCount: number;
  great: number;
  totalParticipants: number;
  /** People who aren't available for this range. */
  missing: string[];
}

/**
 * Rank meeting times. Consecutive half-hours on the same day where exactly the
 * same people are available (with the same Great / If needed marks) are merged
 * into one range, so recommendations read "9 AM – 11 AM" rather than listing
 * 9:00, 9:30 and 10:00 separately.
 */
function computeTopSlots(
  event: EventWithAvailability,
  viewerTimezone?: string
): TopSlot[] {
  if (!event.availability.length) return [];

  const { dates, startHour, endHour, disableIfNeeded, ifNeededWeight } = event;
  const totalParticipants = event.availability.length;
  const weight = disableIfNeeded ? 0 : (ifNeededWeight ?? DEFAULT_IF_NEEDED_WEIGHT);
  const people = event.availability.map((a) => ({
    name: a.participantName,
    great: new Set(a.slots),
    ifNeeded: new Set(a.slotsIfNeeded ?? []),
  }));

  type Range = {
    first: string;
    last: string;
    length: number;
    signature: string;
    score: number;
    availableCount: number;
    great: number;
  };
  const ranges: Range[] = [];

  for (const date of dates) {
    let current: Range | null = null;
    for (let hour = startHour; hour < endHour; hour++) {
      for (const half of [0, 1] as const) {
        const slot = slotKey(date, hour, half);
        let great = 0;
        let ifNeeded = 0;
        let signature = "";
        people.forEach((p, i) => {
          if (p.great.has(slot)) {
            great++;
            signature += `g${i},`;
          } else if (p.ifNeeded.has(slot)) {
            ifNeeded++;
            signature += `n${i},`;
          }
        });
        const availableCount = great + ifNeeded;
        if (availableCount === 0) {
          current = null;
          continue;
        }
        if (current && current.signature === signature) {
          current.last = slot;
          current.length++;
          continue;
        }
        current = {
          first: slot,
          last: slot,
          length: 1,
          signature,
          score: getSlotScoreValue(great, ifNeeded, weight),
          availableCount,
          great,
        };
        ranges.push(current);
      }
    }
  }

  // Sort: by score, then total people available, then Great count, then longer
  // windows, then earliest.
  ranges.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (b.availableCount !== a.availableCount) return b.availableCount - a.availableCount;
    if (b.great !== a.great) return b.great - a.great;
    if (b.length !== a.length) return b.length - a.length;
    return a.first.localeCompare(b.first);
  });

  const eventTz = event.eventTimezone;
  const useViewerTz = !!eventTz && !!viewerTimezone && eventTz !== viewerTimezone;

  return ranges.slice(0, 3).map((r) => ({
    slot: r.first,
    lastSlot: r.last,
    label: useViewerTz
      ? `${formatSlotRangeLabel(r.first, r.last, eventTz, viewerTimezone)} ${getTimezoneShortName(viewerTimezone!)} (${formatSlotRangeLabel(r.first, r.last, eventTz, eventTz).split(" @ ")[1]} ${getTimezoneShortName(eventTz!)})`
      : formatSlotRangeLabel(r.first, r.last, eventTz, eventTz),
    score: r.score,
    availableCount: r.availableCount,
    great: r.great,
    totalParticipants,
    missing: people
      .filter((p) => !p.great.has(r.first) && !p.ifNeeded.has(r.first))
      .map((p) => p.name),
  }));
}

export default function EventPage() {
  const params = useParams();
  const id = params.id as string;
  const searchParams = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();

  const [event, setEvent] = useState<EventWithAvailability | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const [participantName, setParticipantName] = useState("");
  const [timezone, setTimezone] = useState("");
  const [otherAvailabilityNote, setOtherAvailabilityNote] = useState("");
  const [slotsGreat, setSlotsGreat] = useState<string[]>([]);
  const [slotsIfNeeded, setSlotsIfNeeded] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const shareInputRef = useRef<HTMLInputElement>(null);
  const nativeShare = useSyncExternalStore(subscribeNoop, canNativeShare, () => false);
  /** Name of an existing response the user chose to edit/replace (sent as replaceExisting). */
  const [replacingName, setReplacingName] = useState<string | null>(null);
  /** Set when the server refused because the name is taken and we couldn't warn ahead of time. */
  const [nameConflict, setNameConflict] = useState<string | null>(null);
  const [confirmEmpty, setConfirmEmpty] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deletedName, setDeletedName] = useState<string | null>(null);
  const prefillDoneRef = useRef(false);

  const [tab, setTab] = useState<"respond" | "results">("respond");
  const [filterByParticipant, setFilterByParticipant] = useState<string | null>(null);

  // Expired polls can't take responses, so open them on the results tab.
  useEffect(() => {
    if (!event) return;
    if (isEventExpired(event)) setTab("results");
    // Intentionally key off event identity/options, not the whole object (availability updates shouldn't flip tabs).
  // eslint-disable-next-line react-hooks/exhaustive-deps -- see above
  }, [event?.id, event?.expiresAt, event?.eventTimezone]);
  const timezoneOptions = useMemo(() => {
    const opts = getTimezoneOptions(timezone);
    if (!timezone) return [{ value: "", label: "Your time zone…" }, ...opts];
    return opts;
  }, [timezone]);

  const fetchEvent = useCallback(async (opts?: { silent?: boolean }) => {
    try {
      const res = await fetch(`/api/events/${id}`, { cache: "no-store" });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        if (res.status === 404) forgetPoll(id);
        if (res.status === 503) {
          throw new Error(
            (data.error as string) ||
              "Storage unavailable. Please try again later."
          );
        }
        throw new Error((data.error as string) || "Event not found");
      }
      const data = await res.json();
      setEvent(data);
    } catch (err) {
      // Background refreshes keep showing what we already have.
      if (!opts?.silent) {
        setError(err instanceof Error ? err.message : "Event not found");
      }
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    fetchEvent();
  }, [fetchEvent]);

  // Keep results fresh: refetch when the tab regains focus, and every 30s while
  // the results tab is open and visible.
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible") fetchEvent({ silent: true });
    };
    document.addEventListener("visibilitychange", onVisible);
    const interval =
      tab === "results"
        ? window.setInterval(() => {
            if (document.visibilityState === "visible") fetchEvent({ silent: true });
          }, 30_000)
        : undefined;
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      if (interval !== undefined) window.clearInterval(interval);
    };
  }, [fetchEvent, tab]);

  // List this poll under "Your recent polls" on the home page.
  useEffect(() => {
    if (event) rememberPoll(event);
    // Once per visit; background refreshes don't change the name or dates.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- see above
  }, [event?.id]);

  const loadResponse = useCallback((a: Availability) => {
    setParticipantName(a.participantName);
    setSlotsGreat(a.slots);
    setSlotsIfNeeded(a.slotsIfNeeded ?? []);
    setOtherAvailabilityNote(a.otherAvailabilityNote ?? "");
    setReplacingName(a.participantName);
    setNameConflict(null);
  }, []);

  // Returning visitor: pre-fill the response this browser submitted before.
  useEffect(() => {
    if (!event || prefillDoneRef.current) return;
    prefillDoneRef.current = true;
    const myName = readMyName(event.id);
    if (!myName) return;
    const mine = event.availability.find((a) =>
      sameParticipant(a.participantName, myName)
    );
    if (mine) loadResponse(mine);
    else if (event.resultsHidden) {
      // Results are withheld, so we can't show the old answers, but we know
      // this browser owns that name and may replace it.
      setParticipantName(myName);
      setReplacingName(myName);
    }
  }, [event, loadResponse]);

  // Default timezone: if creator just came from event creation with ?tz=, use that so they don't have to pick twice.
  // Otherwise use browser timezone. Strip ?tz= from URL after reading so the share link is clean (new tab = browser TZ).
  useEffect(() => {
    const tzFromUrl = searchParams.get("tz");
    const chosen = tzFromUrl?.trim();
    // The param is user-editable; an unknown zone would make date formatting throw.
    setTimezone(chosen && isValidTimeZone(chosen) ? chosen : getDefaultTimezone());
    if (chosen) {
      const next = new URLSearchParams(searchParams);
      next.delete("tz");
      const q = next.toString();
      router.replace(q ? `${pathname}?${q}` : pathname);
    }
    // Run once on mount only — re-running would fight user timezone changes / strip again.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- mount-only TZ bootstrap
  }, []);

  // Keep tab title in sync when event loads (e.g. after client fetch)
  useEffect(() => {
    if (!event?.name) return;
    const title = `Let’s Find a Time! — ${event.name}`;
    document.title = title;
    return () => {
      document.title = "Let’s Find a Time!";
    };
  }, [event?.name]);

  const topSlots = useMemo(
    () => (event ? computeTopSlots(event, timezone) : []),
    [event, timezone]
  );

  const trimmedName = participantName.trim();
  const existingMatch = useMemo(
    () =>
      trimmedName && event
        ? event.availability.find((a) => sameParticipant(a.participantName, trimmedName))
        : undefined,
    [event, trimmedName]
  );
  const isReplacingOwn =
    !!replacingName && !!trimmedName && sameParticipant(replacingName, trimmedName);

  /** Editing an existing response, but the name was changed: the old entry gets renamed. */
  const isRenaming = !!replacingName && !!trimmedName && !isReplacingOwn;

  function resetForm() {
    setParticipantName("");
    setOtherAvailabilityNote("");
    setSlotsGreat([]);
    setSlotsIfNeeded([]);
    setReplacingName(null);
    setNameConflict(null);
    setConfirmEmpty(false);
    setConfirmDelete(false);
    setError("");
  }

  async function handleDelete() {
    if (!replacingName) return;
    setSubmitting(true);
    setError("");
    try {
      const res = await fetch(`/api/events/${id}/availability`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ participantName: replacingName }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError((data.error as string) || "Failed to delete the response. Please try again.");
        return;
      }
      const myName = readMyName(id);
      if (myName && sameParticipant(myName, replacingName)) clearMyName(id);
      setEvent(data as EventWithAvailability);
      setDeletedName(replacingName);
      resetForm();
    } catch {
      setError("Couldn't reach the server. Check your connection and try again.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSubmit(forceReplace = false) {
    if (!trimmedName) {
      setError("Please enter your name");
      return;
    }
    const nothingMarked =
      slotsGreat.length === 0 &&
      slotsIfNeeded.length === 0 &&
      !otherAvailabilityNote.trim();
    if (nothingMarked && !confirmEmpty) {
      setConfirmEmpty(true);
      return;
    }

    setSubmitting(true);
    setError("");
    setNameConflict(null);

    try {
      const res = await fetch(`/api/events/${id}/availability`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          participantName: trimmedName,
          timezone: timezone || undefined,
          slots: slotsGreat,
          slotsIfNeeded: slotsIfNeeded.length ? slotsIfNeeded : undefined,
          otherAvailabilityNote: otherAvailabilityNote.trim() || undefined,
          // The user was shown "this will replace X's response" (or it's their own).
          replaceExisting: forceReplace || isReplacingOwn || !!existingMatch,
          previousName: isRenaming ? replacingName : undefined,
        }),
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (res.status === 410) {
          setError("This survey has expired.");
          fetchEvent({ silent: true });
          return;
        }
        if (res.status === 409 && data.code === "name_taken") {
          setNameConflict(trimmedName);
          return;
        }
        setError(
          (data.error as string) || "Failed to submit availability. Please try again."
        );
        return;
      }

      writeMyName(id, trimmedName);
      setReplacingName(trimmedName);
      setConfirmEmpty(false);
      setConfirmDelete(false);
      setDeletedName(null);
      const updated = data as EventWithAvailability;
      setEvent(updated);
      setSubmitted(true);
      // With hidden results there's nothing to see there; the respond tab shows
      // the "Availability submitted" confirmation instead.
      if (!updated.resultsHidden) setTab("results");
    } catch {
      setError("Couldn't reach the server. Check your connection and try again.");
    } finally {
      setSubmitting(false);
    }
  }

  const shareUrl =
    typeof window !== "undefined" ? `${window.location.origin}/event/${id}` : `/event/${id}`;

  async function copyLink() {
    // Share a clean event URL (no leftover query params like ?tz=).
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopyFailed(false);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard API unavailable (http, some in-app browsers): select the
      // link so the user can copy it manually.
      setCopyFailed(true);
      shareInputRef.current?.focus();
      shareInputRef.current?.select();
    }
  }

  async function shareLink() {
    try {
      await navigator.share({ title: event?.name, url: shareUrl });
    } catch {
      // User cancelled or share failed; nothing to do.
    }
  }

  if (loading) {
    return (
      <div className="text-center py-20 text-slate-500">Loading event…</div>
    );
  }

  if (error && !event) {
    return (
      <div className="text-center py-20">
        <p className="text-red-500 mb-4">{error}</p>
        <Link href="/" className="text-violet-600 hover:underline">
          Let’s Find a Time!
        </Link>
      </div>
    );
  }

  if (!event) return null;

  const isExpired = isEventExpired(event);
  const hideResults = event.resultsHidden || shouldHideResults(event);
  // The filtered person may have been renamed or removed since.
  const shownParticipant = event.availability.find(
    (a) => a.participantName === filterByParticipant
  );
  const responseCount = event.responseCount ?? event.availability.length;

  return (
    <div className="max-w-4xl mx-auto">
      <div className="mb-6">
        <h1 className="text-2xl font-bold text-slate-900 mb-1">{event.name}</h1>
        <p className="text-slate-500 text-sm">
          {event.dates.length} day{event.dates.length !== 1 ? "s" : ""} ·{" "}
          {formatHourLabel(event.startHour)} – {formatHourLabel(event.endHour)}
          {event.eventTimezone && (
            <> · Created in <span className="font-medium text-slate-600">{getTimezoneShortName(event.eventTimezone)}</span></>
          )}
          {responseCount > 0 && (
            <> · {responseCount} response{responseCount !== 1 ? "s" : ""}</>
          )}
        </p>
      </div>

      {/* Share link — one tap copy */}
      <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-4 mb-6">
        <p className="text-sm text-slate-600 mb-2">
          Share this link so others can add their availability:
        </p>
        <div className="flex items-center gap-2 flex-wrap sm:flex-nowrap">
          <input
            ref={shareInputRef}
            type="text"
            readOnly
            value={shareUrl}
            onFocus={(e) => e.currentTarget.select()}
            aria-label="Event link"
            className="flex-1 min-w-0 px-3 py-2.5 text-sm border border-slate-300 rounded-xl bg-slate-50 text-slate-700 outline-none focus:ring-2 focus:ring-violet-500"
          />
          <button
            onClick={copyLink}
            className="px-4 py-2.5 text-sm font-medium bg-violet-600 text-white rounded-xl hover:bg-violet-700 transition-colors shrink-0"
          >
            {copied ? "Copied!" : "Copy link"}
          </button>
          {nativeShare && (
            <button
              onClick={shareLink}
              className="px-4 py-2.5 text-sm font-medium border border-violet-200 text-violet-700 rounded-xl hover:bg-violet-50 transition-colors shrink-0"
            >
              Share…
            </button>
          )}
        </div>
        {copyFailed && (
          <p className="text-xs text-slate-500 mt-2">
            Couldn&apos;t copy automatically — the link is selected, so copy it from the box above.
          </p>
        )}
      </div>

      {isExpired && (
        <div className="mb-6 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-amber-800 text-sm">
          This survey has expired. You can still view group results below.
        </div>
      )}

      <div className="flex gap-1 mb-6 bg-slate-100 rounded-xl p-1">
        <button
          onClick={() => !isExpired && setTab("respond")}
          disabled={isExpired}
          className={`flex-1 py-2.5 text-sm font-medium rounded-lg transition-colors ${
            tab === "respond"
              ? "bg-white text-slate-900 shadow-sm"
              : isExpired
                ? "text-slate-400 cursor-not-allowed"
                : "text-slate-500 hover:text-slate-700"
          }`}
        >
          Add your availability
        </button>
        <button
          onClick={() => setTab("results")}
          className={`flex-1 py-2.5 text-sm font-medium rounded-lg transition-colors ${
            tab === "results"
              ? "bg-white text-slate-900 shadow-sm"
              : "text-slate-500 hover:text-slate-700"
          }`}
        >
          Group results
        </button>
      </div>

      {tab === "respond" && !isExpired && (
        <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-4 sm:p-6">
          {submitted ? (
            <div className="text-center py-8">
              <div className="text-4xl mb-3">✓</div>
              <h2 className="text-xl font-semibold text-slate-900 mb-2">
                Availability submitted
              </h2>
              <p className="text-slate-500 mb-4">
                Saved as <strong>{participantName}</strong>. You can come back to this
                link any time to update it.
              </p>
              <div className="flex items-center justify-center gap-4">
                <button
                  onClick={() => setSubmitted(false)}
                  className="text-violet-600 hover:underline text-sm font-medium"
                >
                  Edit my response
                </button>
                <span className="text-slate-300" aria-hidden>
                  |
                </span>
                <button
                  onClick={() => {
                    setSubmitted(false);
                    resetForm();
                  }}
                  className="text-violet-600 hover:underline text-sm"
                >
                  Submit as someone else
                </button>
              </div>
            </div>
          ) : (
            <>
              {deletedName && !replacingName && (
                <p
                  role="status"
                  className="text-sm text-slate-600 mb-4 rounded-lg bg-slate-100 border border-slate-200 px-3 py-2"
                >
                  <strong>{deletedName}</strong>&apos;s response was deleted.
                </p>
              )}
              {replacingName && (
                <p className="text-sm text-violet-800 mb-4 rounded-lg bg-violet-50 border border-violet-200 px-3 py-2">
                  {isRenaming ? (
                    <>
                      Submitting will rename <strong>{replacingName}</strong>&apos;s response
                      to <strong>{trimmedName}</strong>.{" "}
                      <button
                        type="button"
                        onClick={() => setReplacingName(null)}
                        className="font-medium underline hover:text-violet-900"
                      >
                        Keep both instead
                      </button>{" "}
                      or
                    </>
                  ) : event.resultsHidden ? (
                    <>
                      You already responded as <strong>{replacingName}</strong>. Submitting
                      again will replace your previous answers.
                    </>
                  ) : (
                    <>
                      Editing your response as <strong>{replacingName}</strong> — make
                      changes and submit to update it.
                    </>
                  )}{" "}
                  <button
                    type="button"
                    onClick={resetForm}
                    className="font-medium underline hover:text-violet-900"
                  >
                    {isRenaming ? "start a new response" : "Start a new response"}
                  </button>
                  {" · "}
                  {confirmDelete ? (
                    <>
                      Delete <strong>{replacingName}</strong>&apos;s response?{" "}
                      <button
                        type="button"
                        onClick={handleDelete}
                        disabled={submitting}
                        className="font-medium text-red-700 underline hover:text-red-900 disabled:opacity-50"
                      >
                        Yes, delete
                      </button>{" "}
                      <button
                        type="button"
                        onClick={() => setConfirmDelete(false)}
                        className="font-medium underline hover:text-violet-900"
                      >
                        Cancel
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmDelete(true)}
                      className="font-medium underline hover:text-violet-900"
                    >
                      Delete this response
                    </button>
                  )}
                </p>
              )}
              <div className="mb-4">
                <label className="block text-sm font-medium text-slate-700 mb-2">
                  Your time zone
                </label>
                <select
                  value={timezone}
                  onChange={(e) => setTimezone(e.target.value)}
                  className="w-full max-w-md px-4 py-2.5 border border-slate-300 rounded-xl focus:ring-2 focus:ring-violet-500 focus:border-violet-500 outline-none text-slate-900"
                >
                  {timezoneOptions.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              {event.eventTimezone && timezone !== event.eventTimezone && (
                <p className="text-sm text-slate-600 mb-3 rounded-lg bg-slate-100 border border-slate-200 px-3 py-2">
                  These times are shown in your timezone. The poll was created in{" "}
                  <span className="font-medium text-slate-700">{getTimezoneShortName(event.eventTimezone)}</span>.
                </p>
              )}

              <p className="text-sm text-slate-600 mb-3">
                Click or drag to mark times:{" "}
                {event.disableIfNeeded ? (
                  <>
                    <span className={`font-medium ${availabilityColors.great.textUnselected}`}>Great</span>
                    {" or "}
                    <span className="font-medium" style={{ color: getUnavailableTextUnselectedHex() }}>Unavailable</span>
                    {" "}
                    <span className="font-bold" style={{ color: getUnavailableTextUnselectedHex() }}>(default)</span>
                    {". "}
                  </>
                ) : (
                  <>
                    <span className={`font-medium ${availabilityColors.great.textUnselected}`}>Great</span>
                    {", "}
                    <span className={`font-medium ${availabilityColors.ifNeeded.textUnselected}`}>If needed</span>
                    {", or "}
                    <span className="font-medium" style={{ color: getUnavailableTextUnselectedHex() }}>Unavailable</span>
                    {" "}
                    <span className="font-bold" style={{ color: getUnavailableTextUnselectedHex() }}>(default)</span>
                    {". "}
                  </>
                )}
                On touch screens: hold briefly on a cell, then drag to paint multiple.
              </p>

              <AvailabilityGrid
                dates={event.dates}
                startHour={event.startHour}
                endHour={event.endHour}
                eventTimezone={event.eventTimezone}
                viewerTimezone={timezone}
                slotsGreat={slotsGreat}
                slotsIfNeeded={slotsIfNeeded}
                onSlotsChange={({ great, ifNeeded }) => {
                  setSlotsGreat(great);
                  setSlotsIfNeeded(ifNeeded);
                  setConfirmEmpty(false);
                }}
                mode="input"
                othersAvailability={
                  // Don't leak group results via the input overlay when results are hidden.
                  hideResults
                    ? []
                    : event.availability.map((a) => ({
                        slots: a.slots,
                        slotsIfNeeded: a.slotsIfNeeded,
                      }))
                }
                disableIfNeeded={event.disableIfNeeded}
                ifNeededWeight={event.ifNeededWeight}
              />

              <div className="mt-4">
                <label className="block text-sm font-medium text-slate-700 mb-2">
                  Other availability <span className="text-slate-400 font-normal">(optional)</span>
                </label>
                <input
                  type="text"
                  value={otherAvailabilityNote}
                  onChange={(e) => setOtherAvailabilityNote(e.target.value)}
                  maxLength={500}
                  placeholder="e.g. Friday 2–4pm my time, if that doesn't fit the grid"
                  className="w-full px-4 py-2.5 border border-slate-300 rounded-xl focus:ring-2 focus:ring-violet-500 focus:border-violet-500 outline-none text-slate-900"
                />
                <p className="text-xs text-slate-500 mt-1">
                  If some of your available times don’t align to the grid above, note them here.
                  They’ll show at the bottom of Group results.
                </p>
              </div>

              <div className="mt-6 mb-4">
                <label
                  htmlFor="participant-name"
                  className="block text-sm font-medium text-slate-700 mb-2"
                >
                  Your name
                </label>
                <input
                  id="participant-name"
                  type="text"
                  value={participantName}
                  onChange={(e) => {
                    setParticipantName(e.target.value);
                    setNameConflict(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !submitting) handleSubmit();
                  }}
                  maxLength={80}
                  autoComplete="name"
                  placeholder="Enter your name"
                  className="w-full max-w-xs px-4 py-2.5 border border-slate-300 rounded-xl focus:ring-2 focus:ring-violet-500 focus:border-violet-500 outline-none text-slate-900"
                />
                {existingMatch && !isReplacingOwn && (
                  <p className="text-sm text-amber-800 mt-2 rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 max-w-md">
                    <strong>{existingMatch.participantName}</strong> has already responded.
                    Submitting with this name will replace their response — use a different
                    name if you&apos;re someone else.{" "}
                    <button
                      type="button"
                      onClick={() => loadResponse(existingMatch)}
                      className="font-medium underline hover:text-amber-900"
                    >
                      Load their answers to edit
                    </button>
                  </p>
                )}
                {nameConflict && sameParticipant(nameConflict, trimmedName) && (
                  <p className="text-sm text-amber-800 mt-2 rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 max-w-md">
                    Someone named <strong>{nameConflict}</strong> has already responded. Use a
                    different name, or{" "}
                    <button
                      type="button"
                      onClick={() => handleSubmit(true)}
                      className="font-medium underline hover:text-amber-900"
                    >
                      replace their response
                    </button>
                    .
                  </p>
                )}
              </div>

              {confirmEmpty && (
                <p className="text-sm text-amber-800 mt-4 rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 max-w-md">
                  You haven&apos;t marked any times, so you&apos;ll show as unavailable for all of
                  them. Click or drag on the grid above, or submit anyway.
                </p>
              )}

              {error && <p className="text-red-500 text-sm mt-4">{error}</p>}

              <button
                onClick={() => handleSubmit()}
                disabled={submitting}
                className="mt-6 px-6 py-3 bg-violet-600 text-white font-semibold rounded-xl hover:bg-violet-700 transition-colors disabled:opacity-50"
              >
                {submitting
                  ? "Submitting…"
                  : confirmEmpty
                    ? "Submit anyway"
                    : replacingName
                      ? "Update my availability"
                      : "Submit availability"}
              </button>
            </>
          )}
        </div>
      )}

      {tab === "results" && (
        <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-4 sm:p-6">
          {hideResults ? (
            <div className="text-center py-8 text-slate-500">
              <p>
                Results are hidden until the survey closes
                {event.expiresAt && (
                  <>
                    {" "}
                    at the end of {formatExpirationDate(event.expiresAt)}
                    {event.eventTimezone && !event.expiresAt.includes("T")
                      ? ` (${getTimezoneShortName(event.eventTimezone)})`
                      : ""}
                  </>
                )}
                .
              </p>
              {responseCount > 0 && (
                <p className="mt-2 text-sm">
                  {responseCount} response{responseCount !== 1 ? "s" : ""} so far.
                </p>
              )}
            </div>
          ) : event.availability.length === 0 ? (
            <div className="text-center py-8 text-slate-500">
              <p>No responses yet. Share the link to get started.</p>
            </div>
          ) : (
            <>
              {event.eventTimezone && timezone !== event.eventTimezone && (
                <p className="text-sm text-slate-600 mb-4 rounded-lg bg-slate-100 border border-slate-200 px-3 py-2">
                  These times are shown in your timezone. The poll was created in{" "}
                  <span className="font-medium text-slate-700">{getTimezoneShortName(event.eventTimezone)}</span>.
                </p>
              )}
              <div className="mb-4">
                <h2 className="text-lg font-semibold text-slate-900 mb-1">
                  Group availability
                </h2>
                <p className="text-sm text-slate-500">
                  {event.availability.length} response
                  {event.availability.length !== 1 ? "s" : ""}:{" "}
                  {event.availability.map((a, i) => (
                    <span key={a.participantName}>
                      {i > 0 && ", "}
                      <button
                        type="button"
                        onClick={() => setFilterByParticipant(a.participantName)}
                        className="font-medium text-violet-600 underline hover:text-violet-700 focus:outline-none focus:underline"
                      >
                        {a.participantName}
                        {a.timezone ? ` (${getTimezoneShortName(a.timezone)})` : ""}
                      </button>
                    </span>
                  ))}
                </p>
              </div>

              {shownParticipant && (
                <p className="text-sm text-slate-600 mb-4 rounded-lg bg-slate-100 border border-slate-200 px-3 py-2">
                  Showing just {shownParticipant.participantName}&apos;s availability.{" "}
                  <button
                    type="button"
                    onClick={() => setFilterByParticipant(null)}
                    className="font-medium text-violet-600 underline hover:text-violet-700 focus:outline-none focus:underline"
                  >
                    Show all
                  </button>
                </p>
              )}

              {topSlots.length > 0 && topSlots.some((s) => s.availableCount > 1) ? (
                <div className="mb-5 rounded-xl bg-slate-50 border border-slate-200 p-4">
                  <h3 className="text-sm font-semibold text-slate-800 mb-2">
                    Recommended times
                  </h3>
                  <ul className="space-y-2 text-sm text-slate-800">
                    {topSlots.map((slot, index) => (
                      <li key={slot.slot}>
                        <span className={index === 0 ? "font-semibold" : ""}>
                          {slot.label}
                        </span>{" "}
                        <span className="text-slate-500">
                          ({slot.great === slot.availableCount && slot.availableCount > 0
                            ? `great for ${slot.availableCount}/${slot.totalParticipants}`
                            : `works for ${slot.availableCount}/${slot.totalParticipants}`}
                          {formatMissing(slot.missing, slot.availableCount)
                            ? `, ${formatMissing(slot.missing, slot.availableCount)}`
                            : ""})
                        </span>{" "}
                        <span className="whitespace-nowrap text-xs text-slate-500">
                          <AddToCalendar
                            title={event.name}
                            firstSlot={slot.slot}
                            lastSlot={slot.lastSlot}
                            eventTimezone={event.eventTimezone}
                            url={shareUrl}
                          />
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : topSlots.length > 0 ? (
                <div className="mb-5 rounded-xl bg-amber-50 border border-amber-200 p-4">
                  <p className="text-sm text-amber-800">
                    {event.availability.length === 1
                      ? "Only one response so far — no recommended times yet. Share the link to get more."
                      : "No times work for everyone — there's no overlap in availability. Check the grid below to compare."}
                  </p>
                </div>
              ) : null}

              <AvailabilityGrid
                dates={event.dates}
                startHour={event.startHour}
                endHour={event.endHour}
                eventTimezone={event.eventTimezone}
                viewerTimezone={timezone}
                availability={
                  shownParticipant ? [shownParticipant] : event.availability
                }
                mode="view"
                disableIfNeeded={event.disableIfNeeded}
                ifNeededWeight={event.ifNeededWeight}
              />

              {event.availability.some((a) => a.otherAvailabilityNote) && (
                <div className="mt-6 pt-4 border-t border-slate-200">
                  <h3 className="text-sm font-semibold text-slate-700 mb-2">
                    Other availability
                  </h3>
                  <ul className="text-sm text-slate-600 space-y-1">
                    {event.availability
                      .filter((a) => a.otherAvailabilityNote)
                      .map((a) => (
                        <li key={a.participantName}>
                          <strong>{a.participantName}</strong>
                          {a.timezone ? ` (${getTimezoneShortName(a.timezone)})` : ""} had other availability:{" "}
                          {a.otherAvailabilityNote}
                        </li>
                      ))}
                  </ul>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}

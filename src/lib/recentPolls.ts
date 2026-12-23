/** Polls opened in this browser, newest first. Kept in localStorage only. */
export interface RecentPoll {
  id: string;
  name: string;
  /** Poll dates (YYYY-MM-DD, sorted). */
  dates: string[];
}

const STORAGE_KEY = "find-a-time:recent-polls";
const MAX_RECENT_POLLS = 5;
const NO_POLLS: RecentPoll[] = [];

function isRecentPoll(value: unknown): value is RecentPoll {
  const p = value as RecentPoll | null;
  return (
    !!p &&
    typeof p.id === "string" &&
    typeof p.name === "string" &&
    Array.isArray(p.dates) &&
    p.dates.length > 0 &&
    p.dates.every((d) => typeof d === "string")
  );
}

/** Parsed list for the last raw value, so repeated reads return the same array. */
let cachedRaw: string | null = null;
let cachedPolls: RecentPoll[] = NO_POLLS;

export function getRecentPolls(): RecentPoll[] {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === cachedRaw) return cachedPolls;
    cachedRaw = raw;
    cachedPolls = NO_POLLS;
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (Array.isArray(parsed)) cachedPolls = parsed.filter(isRecentPoll);
  } catch {
    // Storage disabled or corrupted: behave as if there are none.
  }
  return cachedPolls;
}

/** Server/hydration snapshot for useSyncExternalStore. */
export function getNoRecentPolls(): RecentPoll[] {
  return NO_POLLS;
}

const listeners = new Set<() => void>();

export function subscribeRecentPolls(listener: () => void): () => void {
  listeners.add(listener);
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

function save(polls: RecentPoll[]) {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(polls));
  } catch {
    // Private mode / storage disabled: the list just won't persist.
  }
  listeners.forEach((listener) => listener());
}

export function rememberPoll({ id, name, dates }: RecentPoll) {
  const others = getRecentPolls().filter((p) => p.id !== id);
  save([{ id, name, dates }, ...others].slice(0, MAX_RECENT_POLLS));
}

export function forgetPoll(id: string) {
  const polls = getRecentPolls();
  if (polls.some((p) => p.id === id)) save(polls.filter((p) => p.id !== id));
}

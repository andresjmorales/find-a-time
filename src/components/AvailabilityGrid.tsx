"use client";

import { Fragment, useState, useCallback, useRef, useEffect, useLayoutEffect, useMemo } from "react";
import { createPortal } from "react-dom";
import { availabilityColors, CHIP_TEXT_SELECTED, UNAVAILABLE_HEX, getUnavailableGridBg, getUnavailableTextUnselectedHex } from "@/lib/availabilityColors";
import { getSlotScoreValue, DEFAULT_IF_NEEDED_WEIGHT } from "@/lib/scoring";
import { formatSlotTimeInTimezone, getSlotUtcDate } from "@/lib/timezones";
import { addDays, dateInTimeZone, dayDiff } from "@/lib/eventTime";

const TOOLTIP_MAX_WIDTH = 280;
const TOOLTIP_MIN_WIDTH = 120;

export type SlotMark = "great" | "ifNeeded" | "unavailable";

interface AvailabilityGridInputProps {
  dates: string[];
  startHour: number;
  endHour: number;
  slotsGreat: string[];
  slotsIfNeeded: string[];
  onSlotsChange: (opts: { great: string[]; ifNeeded: string[] }) => void;
  mode: "input";
  /** Creator's timezone (ground truth); grid slots are in this TZ. */
  eventTimezone?: string;
  /** Viewer's timezone; when set, time column labels are shown in this TZ. */
  viewerTimezone?: string;
  /** Other participants' availability to show as overlay underneath */
  othersAvailability?: { slots: string[]; slotsIfNeeded?: string[] }[];
  /** When true, only Great / Unavailable are shown; "If needed" is hidden. */
  disableIfNeeded?: boolean;
  /** Weight for "If needed" in scoring (0–1). Only used for tooltip when If needed is enabled. */
  ifNeededWeight?: number;
}

interface GroupAvailabilityGridProps {
  dates: string[];
  startHour: number;
  endHour: number;
  availability: {
    participantName: string;
    slots: string[];
    slotsIfNeeded?: string[];
  }[];
  mode: "view";
  /** Creator's timezone (ground truth). */
  eventTimezone?: string;
  /** Viewer's timezone; when set, time column labels are shown in this TZ. */
  viewerTimezone?: string;
  /** When true, "If needed" slots are not counted in score (weight 0). */
  disableIfNeeded?: boolean;
  /** Weight for "If needed" in scoring: 0–1, default 0.8. */
  ifNeededWeight?: number;
}

type Props = AvailabilityGridInputProps | GroupAvailabilityGridProps;

function formatHour(hour: number): string {
  const ampm = hour >= 12 ? "PM" : "AM";
  const h = hour === 0 ? 12 : hour > 12 ? hour - 12 : hour;
  return `${h} ${ampm}`;
}

interface DateHeader {
  weekday: string;
  day: string;
}

function formatDateHeader(dateStr: string): DateHeader {
  const date = new Date(dateStr + "T12:00:00");
  return {
    weekday: date.toLocaleDateString("default", { weekday: "short" }),
    day: date.toLocaleDateString("default", { month: "short", day: "numeric" }),
  };
}

/** Stacked on two lines so columns can be narrow on phones. */
function DayHeader({ header }: { header: DateHeader }) {
  return (
    <>
      <span className="block text-slate-500">{header.weekday}</span>
      <span className="block whitespace-nowrap">{header.day}</span>
    </>
  );
}

/** Day columns shrink to MIN (then the grid scrolls sideways) and grow to MAX. */
const DAY_COLUMN_MIN_PX = 52;
const DAY_COLUMN_MAX_PX = 120;

function gridColumns(axis: TimeAxis, dayCount: number): React.CSSProperties {
  // Room for "10 AM", "10:30 PM", or "10:30 PM +1".
  const labelPx = axis.hasDayOffsets ? 80 : axis.converted ? 66 : 50;
  return {
    gridTemplateColumns: `${labelPx}px repeat(${dayCount}, minmax(${DAY_COLUMN_MIN_PX}px, ${DAY_COLUMN_MAX_PX}px))`,
    // Without this the grid box stays viewport-wide and the sticky labels unstick.
    minWidth: labelPx + dayCount * DAY_COLUMN_MIN_PX,
  };
}

function slotKey(date: string, hour: number, half: number): string {
  return `${date}T${String(hour).padStart(2, "0")}:${half === 0 ? "00" : "30"}`;
}

/** Grid position of a slot: column = date index, row = half-hours since startHour. */
function slotPosition(slot: string, dates: string[], startHour: number) {
  const [date, time] = slot.split("T");
  const [h, m] = time.split(":").map(Number);
  return { col: dates.indexOf(date), row: (h - startHour) * 2 + (m >= 30 ? 1 : 0) };
}

function slotAt(col: number, row: number, dates: string[], startHour: number): string {
  return slotKey(dates[col], startHour + Math.floor(row / 2), row % 2);
}

/** Slots on the straight line between two cells, excluding the first. */
function slotsOnLine(
  from: string,
  to: string,
  dates: string[],
  startHour: number
): string[] {
  const a = slotPosition(from, dates, startHour);
  const b = slotPosition(to, dates, startHour);
  const steps = Math.max(Math.abs(b.col - a.col), Math.abs(b.row - a.row));
  return Array.from({ length: steps }, (_, i) => {
    const t = (i + 1) / steps;
    return slotAt(
      Math.round(a.col + (b.col - a.col) * t),
      Math.round(a.row + (b.row - a.row) * t),
      dates,
      startHour
    );
  });
}

interface TimeAxis {
  hours: number[];
  /** True when row labels are converted to the viewer's timezone (half-hour labels). */
  converted: boolean;
  /** Column header text per event date (shifted to the viewer's date when the whole column moves). */
  headers: DateHeader[];
  /** Row label per `${hour}-${half}`. */
  labels: Map<string, { text: string; dayOffset: number }>;
  /** True if any row label is marked as falling on a different day than its column header. */
  hasDayOffsets: boolean;
}

/**
 * Row/column labels for the grid. Slots are stored in the event's timezone;
 * when the viewer is elsewhere we relabel times in their zone. If every slot in
 * a column lands on the same (different) day for the viewer, the column header
 * moves with it; otherwise labels that spill into another day get a +1/−1 mark.
 */
function useTimeAxis(
  dates: string[],
  startHour: number,
  endHour: number,
  eventTz: string | undefined,
  viewerTz: string | undefined
): TimeAxis {
  return useMemo(() => {
    const hours: number[] = [];
    for (let h = startHour; h < endHour; h++) hours.push(h);
    const converted =
      !!eventTz && !!viewerTz && eventTz !== viewerTz && dates.length > 0;
    const labels = new Map<string, { text: string; dayOffset: number }>();

    if (!converted) {
      for (const h of hours) {
        labels.set(`${h}-0`, { text: formatHour(h), dayOffset: 0 });
        labels.set(`${h}-1`, { text: formatHour(h).replace(" ", ":30 "), dayOffset: 0 });
      }
      return {
        hours,
        converted,
        headers: dates.map(formatDateHeader),
        labels,
        hasDayOffsets: false,
      };
    }

    // Labels are computed against the first date; offsets are identical on the
    // other days except across a DST change, which is rare within one poll.
    const firstDate = dates[0];
    const offsets: number[] = [];
    for (const h of hours) {
      for (const half of [0, 1] as const) {
        const viewerDate = dateInTimeZone(
          getSlotUtcDate(firstDate, h, half, eventTz!),
          viewerTz!
        );
        const dayOffset = dayDiff(firstDate, viewerDate);
        offsets.push(dayOffset);
        labels.set(`${h}-${half}`, {
          text: formatSlotTimeInTimezone(firstDate, h, half, eventTz!, viewerTz!),
          dayOffset,
        });
      }
    }
    const columnShift = offsets.length ? offsets[0] : 0;
    let hasDayOffsets = false;
    for (const [key, label] of labels) {
      const relative = label.dayOffset - columnShift;
      labels.set(key, { ...label, dayOffset: relative });
      if (relative !== 0) hasDayOffsets = true;
    }
    return {
      hours,
      converted,
      headers: dates.map((d) => formatDateHeader(addDays(d, columnShift))),
      labels,
      hasDayOffsets,
    };
  }, [dates, startHour, endHour, eventTz, viewerTz]);
}

function TimeLabel({ label }: { label?: { text: string; dayOffset: number } }) {
  if (!label) return null;
  return (
    <>
      {label.text}
      {label.dayOffset !== 0 && (
        <sup
          className="ml-0.5 text-[9px] font-semibold text-violet-600"
          title={label.dayOffset > 0 ? "Next day" : "Previous day"}
        >
          {label.dayOffset > 0 ? `+${label.dayOffset}` : `−${-label.dayOffset}`}
        </sup>
      )}
    </>
  );
}

function TimeAxisLabels({
  axis,
  hour,
  hourIndex,
}: {
  axis: TimeAxis;
  hour: number;
  hourIndex: number;
}) {
  if (axis.converted) {
    return (
      <>
        {([0, 1] as const).map((half) => (
          <div
            key={half}
            className="sticky left-0 z-[5] bg-white col-start-1 min-h-0 relative"
            style={{ gridRow: `${2 + hourIndex * 2 + half} / span 1` }}
          >
            <span
              className="absolute right-2 top-0 text-xs text-slate-500 whitespace-nowrap"
              style={{ transform: "translateY(-0.5rem)" }}
            >
              <TimeLabel label={axis.labels.get(`${hour}-${half}`)} />
            </span>
          </div>
        ))}
      </>
    );
  }
  return (
    <div
      className="sticky left-0 z-[5] bg-white col-start-1 min-h-0 relative"
      style={{ gridRow: `${2 + hourIndex * 2} / span 2` }}
    >
      <span
        className="absolute right-2 top-0 text-xs text-slate-500 whitespace-nowrap"
        style={{ transform: "translateY(-0.5rem)" }}
      >
        <TimeLabel label={axis.labels.get(`${hour}-0`)} />
      </span>
    </div>
  );
}

function DayOffsetNote({ axis }: { axis: TimeAxis }) {
  if (!axis.hasDayOffsets) return null;
  return (
    <p className="mt-2 text-xs text-slate-500">
      <span className="font-semibold text-violet-600">+1</span> /{" "}
      <span className="font-semibold text-violet-600">−1</span> = the next / previous
      day in your time zone.
    </p>
  );
}

function SlotTooltip({
  tooltipRef,
  tooltipAnchorRect,
  greatNames,
  ifNeededNames,
  unavailableNames,
}: {
  tooltipRef: React.RefObject<HTMLDivElement | null>;
  tooltipAnchorRect: DOMRect;
  greatNames: string[];
  ifNeededNames: string[];
  unavailableNames: string[];
}) {
  const cellCenter = tooltipAnchorRect.left + tooltipAnchorRect.width / 2;
  const bottom = window.innerHeight - tooltipAnchorRect.top + 4;
  const hasAny =
    greatNames.length || ifNeededNames.length || unavailableNames.length;

  return (
    <div
      ref={tooltipRef}
      className="fixed z-50 px-2.5 py-2 bg-slate-800 text-white text-xs rounded shadow-lg text-left pointer-events-none"
      style={{
        left: cellCenter,
        bottom,
        transform: "translateX(-50%)",
        width: "max-content",
        minWidth: TOOLTIP_MIN_WIDTH,
        maxWidth: Math.min(TOOLTIP_MAX_WIDTH, window.innerWidth - 16),
      }}
    >
      {hasAny ? (
        <>
          {greatNames.length > 0 && (
            <p className="mb-1.5 last:mb-0">
              <span className="font-semibold text-slate-200">Great:</span>{" "}
              <span className="text-white">{greatNames.join(", ")}</span>
            </p>
          )}
          {ifNeededNames.length > 0 && (
            <p className="mb-1.5 last:mb-0">
              <span className="font-semibold text-slate-200">If needed:</span>{" "}
              <span className="text-white">{ifNeededNames.join(", ")}</span>
            </p>
          )}
          {unavailableNames.length > 0 && (
            <p className="mb-0">
              <span className="font-semibold text-slate-200">Unavailable:</span>{" "}
              <span className="text-white">{unavailableNames.join(", ")}</span>
            </p>
          )}
        </>
      ) : (
        <p className="mb-0">No one available</p>
      )}
    </div>
  );
}

export default function AvailabilityGrid(props: Props) {
  if (props.mode === "view") return <AvailabilityGridView {...props} />;
  return <AvailabilityGridInput {...props} />;
}

function AvailabilityGridView(props: GroupAvailabilityGridProps) {
  const { dates, startHour, endHour } = props;
  const [activeTooltipSlot, setActiveTooltipSlot] = useState<string | null>(null);
  const [tooltipAnchorRect, setTooltipAnchorRect] = useState<DOMRect | null>(null);
  const viewGridRef = useRef<HTMLDivElement>(null);
  const tooltipRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const close = (e: MouseEvent | TouchEvent) => {
      const target = e.target as Node;
      if (viewGridRef.current && !viewGridRef.current.contains(target)) {
        setActiveTooltipSlot(null);
        setTooltipAnchorRect(null);
      }
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("touchstart", close);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("touchstart", close);
    };
  }, []);

  // Hide tooltip when grid scrolls (cell moves, tooltip would be misaligned)
  useEffect(() => {
    if (!activeTooltipSlot) return;
    const el = viewGridRef.current;
    if (!el) return;
    const onScroll = () => {
      setActiveTooltipSlot(null);
      setTooltipAnchorRect(null);
    };
    el.addEventListener("scroll", onScroll);
    return () => el.removeEventListener("scroll", onScroll);
  }, [activeTooltipSlot]);

  // Nudge tooltip to stay within grid container (not viewport margins)
  useLayoutEffect(() => {
    if (!activeTooltipSlot || !tooltipRef.current || !viewGridRef.current) return;
    const el = tooltipRef.current;
    const gridRect = viewGridRef.current.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    const pad = 8;
    if (r.left < gridRect.left + pad) {
      el.style.left = `${gridRect.left + pad}px`;
      el.style.transform = "none";
    } else if (r.right > gridRect.right - pad) {
      el.style.left = `${gridRect.right - el.offsetWidth - pad}px`;
      el.style.transform = "none";
    }
  }, [activeTooltipSlot, tooltipAnchorRect]);

  function showTooltip(slot: string, cell: HTMLElement) {
    setActiveTooltipSlot(slot);
    setTooltipAnchorRect(cell.getBoundingClientRect());
  }

  function hideTooltip() {
    setActiveTooltipSlot(null);
    setTooltipAnchorRect(null);
  }

  const axis = useTimeAxis(
    dates,
    startHour,
    endHour,
    props.eventTimezone,
    props.viewerTimezone
  );
  const { hours } = axis;

  const totalParticipants = props.availability.length;

  // slot -> who marked it Great / If needed (built once per data change).
  const slotNames = useMemo(() => {
    const map = new Map<string, { great: string[]; ifNeeded: string[] }>();
    const entry = (slot: string) => {
      let e = map.get(slot);
      if (!e) {
        e = { great: [], ifNeeded: [] };
        map.set(slot, e);
      }
      return e;
    };
    for (const a of props.availability) {
      const greatSet = new Set(a.slots);
      for (const slot of greatSet) entry(slot).great.push(a.participantName);
      for (const slot of new Set(a.slotsIfNeeded ?? [])) {
        if (!greatSet.has(slot)) entry(slot).ifNeeded.push(a.participantName);
      }
    }
    return map;
  }, [props.availability]);

  function getSlotTooltipNames(slot: string): {
    great: string[];
    ifNeeded: string[];
    unavailable: string[];
  } {
    const e = slotNames.get(slot);
    const great = e?.great ?? [];
    const ifNeeded = e?.ifNeeded ?? [];
    const marked = new Set([...great, ...ifNeeded]);
    const unavailable = props.availability
      .map((a) => a.participantName)
      .filter((n) => !marked.has(n));
    return { great, ifNeeded, unavailable };
  }

  const weight =
    props.disableIfNeeded ? 0 : (props.ifNeededWeight ?? DEFAULT_IF_NEEDED_WEIGHT);
  const isSingleParticipant = props.availability.length === 1;

  function getCellColor(slot: string): string | undefined {
    const e = slotNames.get(slot);
    // Single-participant view: use their actual choices (green / yellow / no fill)
    if (isSingleParticipant) {
      if (e?.great.length) return availabilityColors.great.rgb;
      if (e?.ifNeeded.length) return availabilityColors.ifNeeded.rgb;
      return undefined; // unavailable → default bg
    }
    if (!e || totalParticipants === 0) return undefined;
    const score = getSlotScoreValue(e.great.length, e.ifNeeded.length, weight);
    if (score <= 0) return undefined;
    // Group view: shade relative to the whole group, so full green means
    // "great for everyone" rather than just "the best slot we have".
    const greenRgb = { r: 22, g: 163, b: 74 }; // green-600
    const t = Math.min(1, score / totalParticipants);
    const opacity = 0.15 + 0.85 * t;
    return `rgba(${greenRgb.r}, ${greenRgb.g}, ${greenRgb.b}, ${opacity})`;
  }

  return (
    <div>
      <div ref={viewGridRef} className="overflow-x-auto">
        <div
          className="grid gap-0 pt-3"
          style={gridColumns(axis, dates.length)}
        >
        <div className="sticky left-0 z-[5] bg-white" />
        {dates.map((date, i) => (
          <div
            key={date}
            className="text-center text-xs font-medium text-slate-600 pb-2 px-1"
          >
            <DayHeader header={axis.headers[i]} />
          </div>
        ))}

        {hours.map((hour, hourIndex) => (
          <Fragment key={hour}>
            <TimeAxisLabels axis={axis} hour={hour} hourIndex={hourIndex} />
            {[0, 1].map((half) =>
              dates.map((date) => {
                const slot = slotKey(date, hour, half);
                const cellColor = getCellColor(slot);
                const isEmpty = totalParticipants === 0;
                const isActive = activeTooltipSlot === slot;

                return (
                  <div
                    key={slot}
                    data-slot={slot}
                    role="button"
                    tabIndex={0}
                    className={`h-6 border border-slate-200 transition-colors cursor-default group relative ${
                      isEmpty ? "bg-slate-50" : ""
                    }`}
                    style={cellColor ? { backgroundColor: cellColor } : undefined}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (isActive) hideTooltip();
                      else showTooltip(slot, e.currentTarget as HTMLElement);
                    }}
                    onMouseEnter={(e) => showTooltip(slot, e.currentTarget as HTMLElement)}
                    onMouseLeave={hideTooltip}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        if (isActive) hideTooltip();
                        else {
                          const el = (e.target as HTMLElement).closest("[data-slot]") as HTMLElement;
                          if (el) showTooltip(slot, el);
                        }
                      }
                    }}
                  >
                    {/* Tooltip content rendered in portal below */}
                  </div>
                );
              })
            )}
          </Fragment>
        ))}
        </div>
      </div>
      <DayOffsetNote axis={axis} />
      {totalParticipants > 1 && (
        <p className="mt-4 text-xs text-slate-500">
          Darker green = works for more people. Hover or tap a cell to see who&apos;s available.
        </p>
      )}

      {activeTooltipSlot &&
        tooltipAnchorRect &&
        typeof document !== "undefined" &&
        (() => {
          const names = getSlotTooltipNames(activeTooltipSlot);
          return createPortal(
            <SlotTooltip
              tooltipRef={tooltipRef}
              tooltipAnchorRect={tooltipAnchorRect}
              greatNames={names.great}
              ifNeededNames={names.ifNeeded}
              unavailableNames={names.unavailable}
            />,
            document.body
          );
        })()}
    </div>
  );
}

function AvailabilityGridInput(props: AvailabilityGridInputProps) {
  const { dates, startHour, endHour } = props;
  const [paintAs, setPaintAs] = useState<SlotMark>("great");
  const dragApplyRef = useRef<SlotMark>("great");
  /** Last cell painted by the drag in progress; null when not dragging. */
  const dragLastSlotRef = useRef<string | null>(null);

  // Input mode: scoring info tooltip (portal, viewport-aware)
  const scoringInfoRef = useRef<HTMLElement>(null);
  const scoringInfoTooltipRef = useRef<HTMLDivElement>(null);
  const [scoringInfoVisible, setScoringInfoVisible] = useState(false);
  const [scoringInfoAnchorRect, setScoringInfoAnchorRect] = useState<DOMRect | null>(null);

  // Close scoring info tooltip when clicking outside (including touch)
  useEffect(() => {
    if (!scoringInfoVisible) return;
    const close = (e: MouseEvent | TouchEvent) => {
      const target = e.target as Node;
      if (scoringInfoRef.current && !scoringInfoRef.current.contains(target)) {
        setScoringInfoVisible(false);
        setScoringInfoAnchorRect(null);
      }
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("touchstart", close);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("touchstart", close);
    };
  }, [scoringInfoVisible]);

  // Nudge scoring info tooltip to stay within viewport (away from edges)
  useLayoutEffect(() => {
    if (!scoringInfoVisible || !scoringInfoTooltipRef.current) return;
    const el = scoringInfoTooltipRef.current;
    const r = el.getBoundingClientRect();
    const pad = 16;
    if (r.left < pad) {
      el.style.left = `${pad}px`;
      el.style.transform = "none";
    } else if (r.right > window.innerWidth - pad) {
      el.style.left = `${window.innerWidth - el.offsetWidth - pad}px`;
      el.style.transform = "none";
    }
  }, [scoringInfoVisible, scoringInfoAnchorRect]);

  // Input mode: long-press then drag to paint on touch (avoids conflicting with scroll)
  const touchLongPressTimerRef = useRef<number | null>(null);
  const touchPaintActiveRef = useRef(false);
  const touchIdentifierRef = useRef<number | null>(null);
  const touchStartXRef = useRef(0);
  const touchStartYRef = useRef(0);
  const lastPaintedSlotRef = useRef<string | null>(null);
  const didTouchPaintRef = useRef(false); // skip next synthetic click after touch-paint
  const inputGridRef = useRef<HTMLDivElement>(null);
  const paintHandlersRef = useRef<{
    handleMouseDown: (slot: string) => void;
    handleMouseEnter: (slot: string) => void;
    handleMouseUp: () => void;
  } | null>(null);

  function getSlotFromPoint(clientX: number, clientY: number): string | null {
    const el = document.elementFromPoint(clientX, clientY);
    const cell = el?.closest?.("[data-slot]");
    return cell?.getAttribute("data-slot") ?? null;
  }

  // touchmove with passive: false so we can preventDefault when painting
  useEffect(() => {
    const el = inputGridRef.current;
    if (!el) return;
    const onTouchMove = (e: TouchEvent) => {
      if (e.touches.length !== 1) return;
      const touch = e.touches[0];
      if (touch.identifier !== touchIdentifierRef.current) return;

      if (touchLongPressTimerRef.current != null) {
        const dx = touch.clientX - touchStartXRef.current;
        const dy = touch.clientY - touchStartYRef.current;
        if (dx * dx + dy * dy > 100) {
          clearTimeout(touchLongPressTimerRef.current);
          touchLongPressTimerRef.current = null;
        }
        return;
      }
      if (touchPaintActiveRef.current) {
        e.preventDefault();
        const slot = getSlotFromPoint(touch.clientX, touch.clientY);
        if (slot && slot !== lastPaintedSlotRef.current) {
          lastPaintedSlotRef.current = slot;
          paintHandlersRef.current?.handleMouseEnter(slot);
        }
      }
    };
    el.addEventListener("touchmove", onTouchMove, { passive: false });
    return () => el.removeEventListener("touchmove", onTouchMove);
  }, []);

  const axis = useTimeAxis(
    dates,
    startHour,
    endHour,
    props.eventTimezone,
    props.viewerTimezone
  );
  const { hours } = axis;

  const others = useMemo(() => props.othersAvailability ?? [], [props.othersAvailability]);

  // Keep latest slot arrays in refs so drag-paint doesn't lose cells to stale closures.
  const slotsGreatRef = useRef(props.slotsGreat);
  const slotsIfNeededRef = useRef(props.slotsIfNeeded);
  useEffect(() => {
    slotsGreatRef.current = props.slotsGreat;
    slotsIfNeededRef.current = props.slotsIfNeeded;
  }, [props.slotsGreat, props.slotsIfNeeded]);

  const emitSlots = useCallback(
    (great: string[], ifNeeded: string[]) => {
      slotsGreatRef.current = great;
      slotsIfNeededRef.current = ifNeeded;
      props.onSlotsChange({ great, ifNeeded });
    },
    [props]
  );

  // slot -> how many other respondents marked it Great or If needed.
  const othersCountBySlot = useMemo(() => {
    const map = new Map<string, number>();
    for (const o of others) {
      for (const slot of new Set([...o.slots, ...(o.slotsIfNeeded ?? [])])) {
        map.set(slot, (map.get(slot) ?? 0) + 1);
      }
    }
    return map;
  }, [others]);

  const applyMark = useCallback(
    (slots: string[], mark: SlotMark) => {
      const touched = new Set(slots);
      const great = slotsGreatRef.current.filter((s) => !touched.has(s));
      const ifNeeded = slotsIfNeededRef.current.filter((s) => !touched.has(s));
      if (mark === "great") great.push(...touched);
      if (mark === "ifNeeded") ifNeeded.push(...touched);
      emitSlots(great, ifNeeded);
    },
    [emitSlots]
  );

  /** What marking `slot` should do: apply the current mark, or erase it if already there. */
  const getToggleMark = useCallback(
    (slot: string): SlotMark => {
      const already =
        (paintAs === "great" && slotsGreatRef.current.includes(slot)) ||
        (paintAs === "ifNeeded" && slotsIfNeededRef.current.includes(slot));
      return already ? "unavailable" : paintAs;
    },
    [paintAs]
  );

  const handleMouseDown = useCallback(
    (slot: string) => {
      if (didTouchPaintRef.current) {
        didTouchPaintRef.current = false;
        return;
      }
      // Starting a drag on a cell that already has this mark toggles it off,
      // and the rest of the drag erases too (like most scheduling grids).
      dragApplyRef.current = getToggleMark(slot);
      dragLastSlotRef.current = slot;
      applyMark([slot], dragApplyRef.current);
    },
    [applyMark, getToggleMark]
  );

  const handleMouseEnter = useCallback(
    (slot: string) => {
      const from = dragLastSlotRef.current;
      if (!from) return;
      dragLastSlotRef.current = slot;
      // Pointer events are sampled, so a fast drag jumps over cells: fill the line between.
      applyMark(slotsOnLine(from, slot, dates, startHour), dragApplyRef.current);
    },
    [applyMark, dates, startHour]
  );

  const handleMouseUp = useCallback(() => {
    dragLastSlotRef.current = null;
  }, []);

  useEffect(() => {
    paintHandlersRef.current = { handleMouseDown, handleMouseEnter, handleMouseUp };
  }, [handleMouseDown, handleMouseEnter, handleMouseUp]);

  const greatSet = useMemo(() => new Set(props.slotsGreat), [props.slotsGreat]);
  const ifNeededSet = useMemo(() => new Set(props.slotsIfNeeded), [props.slotsIfNeeded]);
  const inGreat = (slot: string) => greatSet.has(slot);
  const inIfNeeded = (slot: string) => ifNeededSet.has(slot);
  const othersCount = others.length;

  // Keyboard: the grid is one tab stop, arrows move between cells, Space/Enter
  // marks, and Shift+arrow copies the current cell's mark along the way.
  const [activeSlot, setActiveSlot] = useState<string | null>(null);
  const firstSlot = slotKey(dates[0], startHour, 0);
  const tabStop =
    activeSlot && slotPosition(activeSlot, dates, startHour).col >= 0 ? activeSlot : firstSlot;

  function handleKeyDown(e: React.KeyboardEvent) {
    const slot = (e.target as HTMLElement).closest("[data-slot]")?.getAttribute("data-slot");
    if (!slot || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === " " || e.key === "Enter") {
      e.preventDefault();
      applyMark([slot], getToggleMark(slot));
      return;
    }
    const move = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] }[
      e.key
    ];
    if (!move) return;
    e.preventDefault();
    const { col, row } = slotPosition(slot, dates, startHour);
    const nextCol = col + move[0];
    const nextRow = row + move[1];
    if (nextCol < 0 || nextCol >= dates.length) return;
    if (nextRow < 0 || nextRow >= hours.length * 2) return;
    const next = slotAt(nextCol, nextRow, dates, startHour);
    if (e.shiftKey) {
      applyMark(
        [next],
        inGreat(slot) ? "great" : inIfNeeded(slot) ? "ifNeeded" : "unavailable"
      );
    }
    inputGridRef.current?.querySelector<HTMLElement>(`[data-slot="${next}"]`)?.focus();
  }

  const handleTouchStart = useCallback(
    (e: React.TouchEvent) => {
      if (e.touches.length !== 1) return;
      didTouchPaintRef.current = false; // allow this touch to start a new paint when long-press fires
      if (touchLongPressTimerRef.current) {
        clearTimeout(touchLongPressTimerRef.current);
        touchLongPressTimerRef.current = null;
      }
      const touch = e.touches[0];
      touchIdentifierRef.current = touch.identifier;
      touchStartXRef.current = touch.clientX;
      touchStartYRef.current = touch.clientY;
      lastPaintedSlotRef.current = null;
      touchLongPressTimerRef.current = window.setTimeout(() => {
        touchLongPressTimerRef.current = null;
        touchPaintActiveRef.current = true;
        const slot = getSlotFromPoint(touchStartXRef.current, touchStartYRef.current);
        if (slot) paintHandlersRef.current?.handleMouseDown(slot);
      }, 250) as unknown as number;
    },
    []
  );

  const handleTouchEnd = useCallback(
    (e: React.TouchEvent) => {
      const ended = Array.from(e.changedTouches).find(
        (t) => t.identifier === touchIdentifierRef.current
      );
      if (!ended) return;
      if (touchLongPressTimerRef.current) {
        clearTimeout(touchLongPressTimerRef.current);
        touchLongPressTimerRef.current = null;
      }
      if (touchPaintActiveRef.current) didTouchPaintRef.current = true;
      touchPaintActiveRef.current = false;
      lastPaintedSlotRef.current = null;
      touchIdentifierRef.current = null;
      paintHandlersRef.current?.handleMouseUp();
    },
    []
  );

  return (
    <div className="select-none [-webkit-touch-callout:none]">
      {/* Paint mode toolbar — outside scroll so it stays anchored when grid scrolls horizontally */}
      <div className="flex items-center gap-2 mb-3 flex-wrap">
        <span className="text-sm text-slate-600">Mark as:</span>
        {(
          [
            { value: "great" as const, label: "Great", bg: availabilityColors.great.bg, textUnselected: availabilityColors.great.textUnselected },
            ...(props.disableIfNeeded
              ? []
              : [{ value: "ifNeeded" as const, label: "If needed", bg: availabilityColors.ifNeeded.bg, textUnselected: availabilityColors.ifNeeded.textUnselected }]),
            { value: "unavailable" as const, label: "Unavailable", bg: undefined, textUnselected: availabilityColors.unavailable.textUnselected },
          ] as const
        ).map(({ value, label, bg, textUnselected }) => {
          const selected = paintAs === value;
          const isUnavailable = value === "unavailable";
          const style =
            selected && isUnavailable
              ? { backgroundColor: UNAVAILABLE_HEX }
              : !selected && isUnavailable
                ? { color: getUnavailableTextUnselectedHex() }
                : undefined;
          return (
            <button
              key={value}
              type="button"
              aria-pressed={selected}
              onClick={() => setPaintAs(value)}
              style={style}
              className={`px-3 py-1.5 rounded-lg text-sm font-medium transition-all ${
                selected
                  ? isUnavailable
                    ? `${CHIP_TEXT_SELECTED} ring-2 ring-offset-2 ring-slate-300`
                    : `${bg} ${CHIP_TEXT_SELECTED} ring-2 ring-offset-2 ring-slate-300`
                  : isUnavailable
                    ? "bg-slate-100 hover:bg-slate-200"
                    : `bg-slate-100 ${textUnselected} hover:bg-slate-200`
              }`}
            >
              {label}
            </button>
          );
        })}
        <span
          ref={scoringInfoRef}
          className="relative inline-flex cursor-help group/info ml-1 sm:ml-4"
          onMouseEnter={(e) => {
            const el = e.currentTarget;
            setScoringInfoVisible(true);
            setScoringInfoAnchorRect(el.getBoundingClientRect());
          }}
          onMouseLeave={() => {
            setScoringInfoVisible(false);
            setScoringInfoAnchorRect(null);
          }}
          onClick={(e) => {
            e.preventDefault();
            if (scoringInfoVisible) {
              setScoringInfoVisible(false);
              setScoringInfoAnchorRect(null);
            } else {
              const el = e.currentTarget;
              setScoringInfoVisible(true);
              setScoringInfoAnchorRect(el.getBoundingClientRect());
            }
          }}
        >
          <span
            className="inline-flex h-4 w-4 flex-shrink-0 items-center justify-center rounded-full border border-slate-400 text-slate-500 text-[10px] font-semibold"
            aria-label="How ranking works"
          >
            i
          </span>
        </span>
      </div>

      {scoringInfoVisible &&
        scoringInfoAnchorRect &&
        typeof document !== "undefined" &&
        createPortal(
          (() => {
            const rect = scoringInfoAnchorRect;
            const iconCenter = rect.left + rect.width / 2;
            const top = rect.bottom + 6;

            return (
              <div
                ref={scoringInfoTooltipRef}
                className="fixed z-50 px-2.5 py-1.5 text-xs text-white bg-slate-800 rounded shadow-lg pointer-events-none"
                style={{
                  left: iconCenter,
                  top,
                  transform: "translateX(-50%)",
                  maxWidth: Math.min(280, window.innerWidth - 32),
                }}
              >
                {props.disableIfNeeded
                  ? "Only Great and Unavailable are used for ranking."
                  : `Great = 1; If needed = ${(props.ifNeededWeight ?? DEFAULT_IF_NEEDED_WEIGHT).toFixed(2)} when ranking times.`}
              </div>
            );
          })(),
          document.body
        )}

      <div
        ref={inputGridRef}
        className="overflow-x-auto scroll-pl-20"
        onMouseUp={handleMouseUp}
        onMouseLeave={handleMouseUp}
        onTouchStart={handleTouchStart}
        onTouchEnd={handleTouchEnd}
        onTouchCancel={handleTouchEnd}
        onKeyDown={handleKeyDown}
        role="group"
        aria-label="Your availability. Use the arrow keys to move, Space to mark, and Shift with an arrow key to extend a mark."
      >
        <div
          className="grid gap-0 pt-4"
          style={gridColumns(axis, dates.length)}
      >
        <div className="sticky left-0 z-[5] bg-white" />
        {dates.map((date, idx) => (
          <div
            key={date}
            className="text-center text-xs font-medium text-slate-600 pb-2 px-1"
          >
            <DayHeader header={axis.headers[idx]} />
          </div>
        ))}

        {hours.map((hour, hourIndex) => (
          <Fragment key={hour}>
            <TimeAxisLabels axis={axis} hour={hour} hourIndex={hourIndex} />
            {[0, 1].map((half) =>
              dates.map((date, dateIndex) => {
                const slot = slotKey(date, hour, half);
                const great = inGreat(slot);
                const ifNeeded = inIfNeeded(slot);
                const n = othersCount > 0 ? (othersCountBySlot.get(slot) ?? 0) : 0;
                const header = axis.headers[dateIndex];
                const time = axis.labels.get(`${hour}-${half}`);
                const dayNote = !time?.dayOffset
                  ? ""
                  : time.dayOffset > 0
                    ? " the next day"
                    : " the previous day";
                const mark = great ? "Great" : ifNeeded ? "If needed" : "Unavailable";
                const othersNote =
                  othersCount > 0 ? `, ${n} of ${othersCount} others available` : "";

                return (
                  <div
                    key={slot}
                    data-slot={slot}
                    role="button"
                    tabIndex={slot === tabStop ? 0 : -1}
                    aria-label={`${header.weekday} ${header.day}, ${time?.text}${dayNote}: ${mark}${othersNote}`}
                    className="relative h-8 border border-slate-200 cursor-pointer transition-colors outline-none focus-visible:z-[4] focus-visible:ring-2 focus-visible:ring-violet-600"
                    onFocus={() => setActiveSlot(slot)}
                    onClick={(e) => {
                      // Screen readers activate with a click that has no mouse press.
                      if (e.detail === 0) applyMark([slot], getToggleMark(slot));
                    }}
                    onMouseDown={() => handleMouseDown(slot)}
                    onMouseEnter={() => handleMouseEnter(slot)}
                  >
                    {/* Your selection */}
                    <div
                      className={`absolute inset-0 border border-slate-200 transition-colors ${
                        great
                          ? availabilityColors.great.bg
                          : ifNeeded
                            ? availabilityColors.ifNeeded.bg
                            : ""
                      }`}
                      style={
                        !great && !ifNeeded
                          ? { backgroundColor: getUnavailableGridBg() }
                          : undefined
                      }
                    />
                    {/* Others' availability: a bar as long as the share who can make it */}
                    {n > 0 && (
                      <div
                        className="absolute left-0 bottom-0 h-1 bg-emerald-700 pointer-events-none"
                        style={{ width: `${(n / othersCount) * 100}%` }}
                        aria-hidden
                      />
                    )}
                  </div>
                );
              })
            )}
          </Fragment>
        ))}
        </div>
      </div>
      <DayOffsetNote axis={axis} />
      {othersCount > 0 && (
        <p className="mt-2 text-xs text-slate-500">
          Green bars show how many others are available. A full-width bar means all of them.
        </p>
      )}
    </div>
  );
}

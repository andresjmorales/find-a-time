import { NextRequest, NextResponse } from "next/server";
import {
  NameTakenError,
  TooManyParticipantsError,
  deleteAvailability,
  getEvent,
  saveAvailability,
} from "@/lib/store";
import {
  MAX_OTHER_NOTE_LENGTH,
  MAX_PARTICIPANT_NAME_LENGTH,
  buildValidSlotSet,
  filterValidSlots,
  isEventExpired,
  isValidEventId,
  isValidTimeZone,
  normalizeParticipantName,
  toPublicEvent,
  MAX_PARTICIPANTS,
} from "@/lib/eventTime";

function storageErrorResponse(err: unknown) {
  if (err instanceof Error && err.message === "Could not acquire event lock") {
    return NextResponse.json(
      { error: "Too many simultaneous submissions. Please try again." },
      { status: 503 }
    );
  }
  return NextResponse.json(
    { error: "Storage unavailable. Configure Upstash Redis for production." },
    { status: 503 }
  );
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  if (!isValidEventId(id)) {
    return NextResponse.json({ error: "Event not found" }, { status: 404 });
  }

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const participantName = normalizeParticipantName(
    typeof body.participantName === "string" ? body.participantName : ""
  );
  // Set when someone edits their response and changes their name.
  const previousName = normalizeParticipantName(
    typeof body.previousName === "string" ? body.previousName : ""
  );
  const timezone =
    typeof body.timezone === "string" && body.timezone.trim()
      ? body.timezone.trim()
      : undefined;
  const otherAvailabilityNote =
    typeof body.otherAvailabilityNote === "string"
      ? body.otherAvailabilityNote.trim()
      : undefined;

  if (!participantName || !Array.isArray(body.slots)) {
    return NextResponse.json(
      { error: "Missing required fields" },
      { status: 400 }
    );
  }

  if (participantName.length > MAX_PARTICIPANT_NAME_LENGTH) {
    return NextResponse.json(
      {
        error: `Name must be at most ${MAX_PARTICIPANT_NAME_LENGTH} characters`,
      },
      { status: 400 }
    );
  }

  if (
    otherAvailabilityNote &&
    otherAvailabilityNote.length > MAX_OTHER_NOTE_LENGTH
  ) {
    return NextResponse.json(
      {
        error: `Other availability note must be at most ${MAX_OTHER_NOTE_LENGTH} characters`,
      },
      { status: 400 }
    );
  }

  if (!isValidTimeZone(timezone)) {
    return NextResponse.json({ error: "Invalid time zone" }, { status: 400 });
  }

  try {
    const event = await getEvent(id);
    if (!event) {
      return NextResponse.json({ error: "Event not found" }, { status: 404 });
    }
    if (isEventExpired(event)) {
      return NextResponse.json(
        { error: "This survey has expired." },
        { status: 410 }
      );
    }

    const validSlots = buildValidSlotSet(
      event.dates,
      event.startHour,
      event.endHour
    );
    const slots = filterValidSlots(body.slots, validSlots);
    const ifNeededRaw = Array.isArray(body.slotsIfNeeded)
      ? body.slotsIfNeeded
      : Array.isArray(body.slotsPrefer)
        ? body.slotsPrefer
        : [];
    // "If needed" is ignored when the event disables it; also drop overlaps with Great.
    const ifNeeded = event.disableIfNeeded
      ? []
      : filterValidSlots(ifNeededRaw, validSlots).filter((s) => !slots.includes(s));

    const updated = await saveAvailability(
      id,
      {
        participantName,
        timezone,
        slots,
        slotsIfNeeded: ifNeeded.length ? ifNeeded : undefined,
        otherAvailabilityNote: otherAvailabilityNote || undefined,
      },
      {
        // Older clients didn't send this; they always replaced.
        replaceExisting:
          body.replaceExisting === undefined ? true : body.replaceExisting === true,
        previousName: previousName || undefined,
      }
    );
    if (!updated) {
      return NextResponse.json({ error: "Event not found" }, { status: 404 });
    }
    return NextResponse.json(toPublicEvent(updated));
  } catch (err) {
    if (err instanceof NameTakenError) {
      return NextResponse.json(
        {
          error: `Someone named ${participantName} has already responded. Use a different name, or confirm you want to replace their response.`,
          code: "name_taken",
        },
        { status: 409 }
      );
    }
    if (err instanceof TooManyParticipantsError) {
      return NextResponse.json(
        {
          error: `This poll already has the maximum of ${MAX_PARTICIPANTS} responses.`,
        },
        { status: 409 }
      );
    }
    console.error("Add availability failed:", err);
    return storageErrorResponse(err);
  }
}

/** Remove a response. Like replacing one, this only takes the poll link and the name. */
export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  if (!isValidEventId(id)) {
    return NextResponse.json({ error: "Event not found" }, { status: 404 });
  }

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  const participantName = normalizeParticipantName(
    typeof body.participantName === "string" ? body.participantName : ""
  );
  if (!participantName) {
    return NextResponse.json({ error: "Missing required fields" }, { status: 400 });
  }

  try {
    const event = await getEvent(id);
    if (!event) {
      return NextResponse.json({ error: "Event not found" }, { status: 404 });
    }
    if (isEventExpired(event)) {
      return NextResponse.json({ error: "This survey has expired." }, { status: 410 });
    }
    const updated = await deleteAvailability(id, participantName);
    if (!updated) {
      return NextResponse.json({ error: "Event not found" }, { status: 404 });
    }
    return NextResponse.json(toPublicEvent(updated));
  } catch (err) {
    console.error("Delete availability failed:", err);
    return storageErrorResponse(err);
  }
}

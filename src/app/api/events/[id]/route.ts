import { NextRequest, NextResponse } from "next/server";
import { getEvent } from "@/lib/store";
import { isValidEventId, toPublicEvent } from "@/lib/eventTime";

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  if (!isValidEventId(id)) {
    return NextResponse.json({ error: "Event not found" }, { status: 404 });
  }
  try {
    const event = await getEvent(id);
    if (!event) {
      return NextResponse.json({ error: "Event not found" }, { status: 404 });
    }
    return NextResponse.json(toPublicEvent(event), {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (err) {
    console.error("Get event failed:", err);
    return NextResponse.json(
      { error: "Storage unavailable. Set DATABASE_URL to a Postgres database for production." },
      { status: 503 }
    );
  }
}

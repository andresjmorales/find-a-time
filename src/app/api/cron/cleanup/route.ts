import { NextRequest, NextResponse } from "next/server";
import { deleteExpiredEvents } from "@/lib/store";

export const dynamic = "force-dynamic";

/**
 * Daily cleanup (see vercel.json): deletes polls past their retention date.
 * Reads already skip expired polls, so this only frees space. When CRON_SECRET
 * is set, Vercel Cron sends it as a bearer token and other callers are refused.
 */
export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (secret && request.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    const deleted = await deleteExpiredEvents();
    return NextResponse.json({ deleted });
  } catch (err) {
    console.error("Cleanup failed:", err);
    return NextResponse.json({ error: "Cleanup failed" }, { status: 500 });
  }
}

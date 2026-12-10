import type { Metadata } from "next";
import { getEvent } from "@/lib/store";
import { isValidEventId } from "@/lib/eventTime";
import type { EventWithAvailability } from "@/lib/types";

const BASE_TITLE = "Let’s Find a Time!";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const { id } = await params;
  let event: EventWithAvailability | null = null;
  try {
    // Metadata is best-effort: a storage hiccup shouldn't take down the page.
    event = isValidEventId(id) ? await getEvent(id) : null;
  } catch (err) {
    console.error("Event metadata lookup failed:", err);
  }
  const title = event?.name
    ? `${BASE_TITLE} — ${event.name}`
    : BASE_TITLE;

  return {
    title,
    // Polls are private-by-link; keep them out of search results.
    robots: { index: false, follow: false },
    openGraph: {
      title,
      description: event?.name
        ? `Find a time that works for everyone: ${event.name}`
        : "Find the best time for everyone to meet",
    },
    twitter: {
      card: "summary",
      title,
    },
  };
}

export default function EventLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return <>{children}</>;
}

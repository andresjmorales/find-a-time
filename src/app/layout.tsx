import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import "./globals.css";
import logo from "./icon.png";
import AboutButton from "@/components/AboutButton";

/** Absolute base for link-preview images (Vercel sets the production URL). */
const siteUrl =
  process.env.NEXT_PUBLIC_SITE_URL ||
  (process.env.VERCEL_PROJECT_PRODUCTION_URL
    ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
    : "http://localhost:3000");

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl),
  title: "Let’s Find a Time!",
  description: "Find the best time for everyone to meet",
  openGraph: {
    title: "Let’s Find a Time!",
    description: "Create a link, share it, and see when everyone can meet.",
    siteName: "Let’s Find a Time!",
    type: "website",
  },
  twitter: {
    card: "summary",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body className="bg-slate-50 min-h-screen font-sans antialiased">
        <header className="bg-white/90 backdrop-blur border-b border-slate-200 sticky top-0 z-20">
          <div className="relative max-w-4xl mx-auto px-4 py-3 flex justify-center">
            <Link
              href="/"
              className="flex items-center gap-2 text-lg font-bold text-violet-600 hover:text-violet-700 transition-colors"
            >
              <Image
                src={logo}
                alt=""
                width={logo.width}
                height={logo.height}
                className="h-12 w-12 shrink-0 object-contain"
                aria-hidden
              />
              Let’s Find a Time!
            </Link>
            <div className="absolute right-3 top-1/2 -translate-y-1/2">
              <AboutButton />
            </div>
          </div>
        </header>
        <main className="max-w-4xl mx-auto px-4 py-6 sm:py-8">{children}</main>
      </body>
    </html>
  );
}

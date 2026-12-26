<p align="center">
  <a href="https://find-a-time.app">
    <img src="./src/app/icon.png" alt="Let’s Find a Time logo" width="128" height="128">
  </a>
</p>

<h1 align="center">Let’s Find a Time!</h1>

<p align="center">
  Create a link, share it, and see when everyone can meet.
</p>

<p align="center">
  <a href="./LICENSE"><img src="https://img.shields.io/github/license/andresjmorales/find-a-time?color=blue" alt="License: MIT"></a>
  <a href="https://github.com/andresjmorales/find-a-time/commits/main"><img src="https://img.shields.io/github/last-commit/andresjmorales/find-a-time" alt="Last commit"></a>
  <a href="https://github.com/andresjmorales/find-a-time/stargazers"><img src="https://img.shields.io/github/stars/andresjmorales/find-a-time?style=flat" alt="GitHub stars"></a>
  <a href="https://find-a-time.app"><img src="https://img.shields.io/website?url=https%3A%2F%2Ffind-a-time.app&label=find-a-time.app" alt="find-a-time.app status"></a>
  <br>
  <img src="https://img.shields.io/badge/Next.js-16-000000?logo=nextdotjs&logoColor=white" alt="Next.js 16">
  <img src="https://img.shields.io/badge/React-19-149ECA?logo=react&logoColor=white" alt="React 19">
  <img src="https://img.shields.io/badge/TypeScript-5-3178C6?logo=typescript&logoColor=white" alt="TypeScript">
  <img src="https://img.shields.io/badge/Tailwind%20CSS-4-06B6D4?logo=tailwindcss&logoColor=white" alt="Tailwind CSS 4">
  <img src="https://img.shields.io/badge/PostgreSQL-4169E1?logo=postgresql&logoColor=white" alt="PostgreSQL">
  <a href="#deploy-on-vercel"><img src="https://img.shields.io/badge/Deploy-Vercel-000000?logo=vercel&logoColor=white" alt="Deploy on Vercel"></a>
  <a href="https://buymeacoffee.com/andresjmorales"><img src="https://img.shields.io/badge/Buy%20Me%20a%20Coffee-support-FFDD00?logo=buymeacoffee&logoColor=black" alt="Buy Me a Coffee"></a>
</p>

<p align="center">
  <a href="https://find-a-time.app"><b>Try it</b></a> ·
  <a href="#how-it-works"><b>How it works</b></a> ·
  <a href="#screenshots-on-mobile-browser"><b>Screenshots</b></a> ·
  <a href="#getting-started"><b>Run locally</b></a>
</p>

A lightweight scheduling poll: pick dates and hours, share the event URL, and respondents mark slots as **Great**, **If needed**, or **Unavailable**. The app scores slots and surfaces the best times.

## How it works

1. **Create an event** (home page)  
   - Choose dates (calendar, today + next 2 days by default, or starting tomorrow after 5 PM; up to 7 days), time range (e.g. 9 AM–5 PM, or as late as midnight), and your time zone (dropdown; defaults to browser). Event name is last, right above the create button.  
   - If you pick a time zone here, it’s pre-filled on the next screen so you don’t have to choose it twice. (If someone opens the shared link in a new tab, they see their own browser time zone.)  
   - Optional: expiration date and advanced options (disable “If needed”, weight for “If needed” in scoring, hide results until expiration).

2. **Share the link**  
   - You get a unique event URL (e.g. `/event/abc123`). Share it via WhatsApp, email, etc. The page title and Open Graph metadata include the event name for nice link previews.

3. **Respondents add availability**  
   - Open the link → **Add your availability** tab: your time zone is detected (or pre-filled if you just created the event and chose one). Change it in the dropdown if needed, then click or drag on the grid (or use the arrow keys and Space) to mark slots as **Great** (green), **If needed** (yellow), or **Unavailable** (red). Optional free-text “Other availability” for times that don’t fit the grid. Name field sits just above **Submit availability**.  
   - Coming back to the link later pre-loads your previous answers so you can edit, rename, or delete them. If you type a name someone else already used, you’re warned before replacing their response.

4. **View results**  
   - **Group results** tab: heatmap of who’s available when (darkest = works for everyone), plus **Top 3 suggested times** (scored by “Great” and “If needed” with configurable weight; back-to-back half-hours with the same people are merged into one range). Each suggestion names who can’t make it and can be added to Google Calendar or downloaded as an `.ics` file. Optional notes and “If needed” responses are summarized. Results refresh automatically while the page is open.

## Screenshots on mobile browser

| Home screen | Time picker | Results page |
|---|---|---|
| ![screenshot1](https://github.com/user-attachments/assets/360a636b-fcef-475a-bca4-f29eba39a340) | ![screenshot2](https://github.com/user-attachments/assets/1ab3b568-2342-4ea7-8deb-e8bef2bb9af7) | ![screenshot3](https://github.com/user-attachments/assets/5b80a6a7-3794-4410-938d-e9bcd06c1e9b) |


## Features

- **Event options:** dates (3 days by default), hours, timezone dropdown (pre-filled on availability screen when coming from creation), event name, optional expiration.  
- **Respondent experience:** grid in event timezone; Great / If needed / Unavailable; optional “If needed” and configurable weight in scoring; optional free-text availability.  
- **Results:** group availability grid, top 3 time ranges, optional “hide results until expiration” (enforced server-side: responses aren’t sent to browsers until the poll closes).  
- **Recent polls:** the home page links back to polls you’ve opened, saved only in your browser.  
- **Time zones:** respondents see the grid in their own time zone; dates and “+1 day” markers adjust when times cross midnight.  
- **Storage:** JSON file for local dev; **Postgres** in production. Polls are deleted automatically 90 days after their last date (or expiration date, if later) — see `EVENT_RETENTION_DAYS` in `src/lib/eventTime.ts`. Expired polls stop loading right away, and a daily cron job (`/api/cron/cleanup`, set in `vercel.json`) removes them.

## Tech stack

- **Next.js 16** (App Router), **React 19**, **TypeScript**, **Tailwind CSS**  
- **Storage:** `data/events.json` locally; **Postgres** in production (env: `DATABASE_URL`, or `POSTGRES_URL`). Any Postgres host works; the app uses plain SQL through [postgres.js](https://github.com/porsager/postgres) and creates its one table (`events`) on first use.

## Getting started

These steps work in PowerShell (pwsh), Windows Command Prompt, and common Unix shells.

1. **Install dependencies** (required before running the dev server):

   ```powershell
   npm install
   ```

2. **Start the development server:**

   ```powershell
   npm run dev
   ```

   Or with another package manager: `yarn dev`, `pnpm dev`, or `bun dev`.

Open [http://localhost:3000](http://localhost:3000) in your browser.

**Local dev:** Without `DATABASE_URL`, the app uses a local `data/events.json` file so you can run and test without setting up a database.

## Deploy on Vercel

The app needs **persistent storage** in production. Vercel’s serverless environment has no writable disk, so events are stored in **Postgres**.

1. Deploy the app to [Vercel](https://vercel.com/new).
2. Create a Postgres database with any provider (for example a free [Neon](https://neon.com) project). If the provider offers a pooled connection string, use that one.
3. In the Vercel project, add the connection string as `DATABASE_URL` and redeploy. The `events` table is created on the first request.
4. Optionally set `CRON_SECRET` so only Vercel Cron can call the daily cleanup.

If `DATABASE_URL` is missing, the app will return an error and the UI will show the message from the server.

## Learn more

- [Next.js Documentation](https://nextjs.org/docs)
- [Learn Next.js](https://nextjs.org/learn)

## License

[MIT](LICENSE)

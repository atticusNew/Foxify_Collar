#!/usr/bin/env tsx
/**
 * SPORTS VENUES REPORT: read-only collector and report page.
 *
 * Every cycle: read the game-winner markets on Kalshi (the spine: NFL, NBA, NHL games within
 * three days), look each game up on Polymarket US and on Novig's public catalog, read the best
 * bid, ask and depth on both sides on every venue, write one snapshot to disk, and serve one page:
 * the board side by side after fees, the consensus and who sits off it, the cheapest other side
 * for every position with the saving, the crosses that lock after fees, and the gaps over time.
 *
 * Nothing here is a model. Every number is a venue's price, its published fee, or a difference.
 * Nothing here trades: only public market-data endpoints are read, and no key is loaded but one:
 * when KALSHI_API_KEY_ID and KALSHI_PRIVATE_KEY_PEM are set, the play record listens to Kalshi's
 * public stream channels with them (book and trades; a read-only key is enough, no order route
 * is called anywhere here).
 *
 * ISOLATION: imports only from src/sportsVenues/** and read-only pieces under src/eventCollar/**.
 *
 * The cycle and the routes live in src/sportsVenues/collector.ts. Production does not run this
 * script: the BTC curve service mounts the same collector at /sports. This is the page on its
 * own port, for a laptop.
 *
 * Run:  npx tsx services/api/scripts/sportsVenuesReportService.ts
 * Env:  SPORTS_VENUES_PORT          (default 8870; PORT honoured)
 *       SPORTS_VENUES_DATA_DIR      (default /tmp/sports-venues; a Render disk in production)
 *       SPORTS_VENUES_INTERVAL_SEC  (default 60)
 *       SPORTS_VENUES_TOKEN         (optional; when set the page and JSON need ?k=<token>)
 *       SPORTS_VENUES_RETAIN_DAYS   (default: unset, every day is kept. A whole number of days
 *                                   keeps that window and deletes older day files; 0, all or none
 *                                   keep everything; anything unreadable keeps everything and
 *                                   says so on /healthz. A day that has closed is gzipped.)
 *       SPORTS_VENUES_DISK_BUDGET_MB (optional; /healthz warns past 80% of it. It deletes nothing.)
 *       SPORTS_VENUES_HORIZON_DAYS  (default 3; games starting within this many days)
 *       SPORTS_VENUES_WINDOW_HOURS  (default 72; hours of snapshots the window sections read.
 *                                   Memory, not disk: the day files keep every snapshot.)
 *       PROSPECT_PAGE_KEY           (optional; the key of the page made for one reader at
 *                                   /prospect. Unset, shorter than 16 characters, or equal to
 *                                   SPORTS_VENUES_TOKEN: that page is off.)
 *       LOCK_IN_INTERNAL_KEY        (optional; the company's own Lock in pages at /lockin)
 *       DRAFTKINGS_PAGE_KEY         (optional; the page made for DraftKings at /draftkings)
 *       NOVIG_PAGE_KEY              (optional; the page made for Novig at /novig)
 *       ROBINHOOD_PAGE_KEY          (optional; the page made for Robinhood at /robinhood)
 *       UNDERDOG_PAGE_KEY           (optional; the page made for Underdog at /underdog)
 *       NOVIG_FIRST_KEY, DRAFTKINGS_FIRST_KEY, CRYPTOCOM_FIRST_KEY, ROBINHOOD_FIRST_KEY,
 *       KALSHI_FIRST_KEY, UNDERDOG_FIRST_KEY
 *                                   (optional; the first looks at /first/novig,
 *                                   /first/draftkings, /first/cryptocom, /first/robinhood,
 *                                   /first/kalshi and /first/underdog, and their cards)
 *       SPORTS_PLAY                 (off or 0 switches the play record off; default on. The play
 *                                   record reads every venue's book of each game from ten minutes
 *                                   before its start until three minutes after the scoreboard has
 *                                   it as over, as fast as each venue gives it out, with the
 *                                   score, into <data dir>/play, one file a game. Its page is
 *                                   /lockin/play and its JSON /lockin/api/play, /lockin/api/play/game,
 *                                   /lockin/api/play/summary and /lockin/api/play/file, all under
 *                                   LOCK_IN_INTERNAL_KEY; on this script alone they are also at
 *                                   /api/play... under SPORTS_VENUES_TOKEN.)
 *       SPORTS_PLAY_KALSHI_STREAM   (off or 0 keeps the play record off Kalshi's stream even when
 *                                   a Kalshi key is set, and polls its public books instead)
 *       SPORTS_PLAY_KALSHI_SEC, SPORTS_PLAY_NOVIG_SEC, SPORTS_PLAY_PROPHETX_SEC,
 *       SPORTS_PLAY_SCORES_SEC      (seconds between reads: 1, 1, 1 and 5. A refused read doubles
 *                                   the wait up to 60 s and comes back down by itself.)
 *       SPORTS_PLAY_POLY_FRESH_SEC  (unset: Polymarket US is read from its 30-second public copy
 *                                   and left out of everything timed. A number of seconds reads
 *                                   its live book that often, past its cache; that venue may
 *                                   refuse an address that does it.)
 *       SPORTS_PLAY_MAX_MB_A_DAY    (default 250; writing stops for the day past it)
 *       SPORTS_PLAY_LEAD_MIN        (default 10; minutes before a game's start its reading begins)
 *       SPORTS_PLAY_KEEP_DAYS       (default 14; a game's file older than that is deleted, 0 keeps
 *                                   every file. A game not written to for an hour is gzipped.)
 *       PLAY_ARCHIVE_ENDPOINT, PLAY_ARCHIVE_BUCKET, PLAY_ARCHIVE_ACCESS_KEY_ID,
 *       PLAY_ARCHIVE_SECRET_ACCESS_KEY, PLAY_ARCHIVE_REGION, PLAY_ARCHIVE_PREFIX
 *                                   (optional; a bucket each gzipped game is copied to. With it a
 *                                   file is deleted at its days only once the bucket holds it:
 *                                   src/sportsVenues/playArchive.ts. The record is meant to be
 *                                   kept by scripts/sportsPlayRecorderService.ts, alone on a
 *                                   machine in the east of the United States; with that running,
 *                                   set SPORTS_PLAY=off here.)
 *       NOVIG_PUBLIC_HOST           (default https://api.novig.com)
 *       POLY_US_REST_BASE / KALSHI_REST_BASE (relays)
 */

import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { sportsCollectorFromEnv } from "../src/sportsVenues/collector";

const PORT = Number(process.env.SPORTS_VENUES_PORT || process.env.PORT || 8870);
const TOKEN = process.env.SPORTS_VENUES_TOKEN || "";

export const sports = sportsCollectorFromEnv(process.env);

/** Memory in use, in megabytes, for /healthz: the service runs in 512 MB and this is how close it is. */
function memoryMb(): { rss: number; heapUsed: number; arrayBuffers: number } {
  const m = process.memoryUsage();
  const mb = (n: number) => Math.round(n / 1_048_576);
  return { rss: mb(m.rss), heapUsed: mb(m.heapUsed), arrayBuffers: mb(m.arrayBuffers) };
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

export async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url || "/", "http://localhost");
  if (url.pathname === "/healthz") {
    return sendJson(res, 200, {
      ok: true,
      service: "sports-venues-report",
      commit: process.env.RENDER_GIT_COMMIT || process.env.GIT_COMMIT || null,
      branch: process.env.RENDER_GIT_BRANCH || null,
      ...sports.health(),
      memoryMb: memoryMb(),
    });
  }
  if (sports.audience(req, res, url)) return;
  if ((!TOKEN || url.searchParams.get("k") === TOKEN) && sports.handle(req, res, url.pathname, url)) return;
  res.writeHead(404, { "content-type": "text/plain" });
  res.end("not found");
}

if (process.env.NODE_ENV !== "test") {
  // the service answers first, so the host's health check passes while the history reloads
  createServer((req, res) => {
    handle(req, res).catch((err) => {
      console.error(`[sports-venues] request failed: ${(err as Error).message}`);
      if (!res.headersSent) sendJson(res, 500, { ok: false });
    });
  }).listen(PORT, () => console.log(`[sports-venues] listening on :${PORT}`));
  sports.start();
}

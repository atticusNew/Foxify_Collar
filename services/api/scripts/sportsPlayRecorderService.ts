#!/usr/bin/env tsx
/**
 * PLAY RECORDER SERVICE: every venue's book of the games being played, read as fast as each
 * venue gives it, with the score, kept on a machine of its own in the east of the United
 * States, with a copy of every finished game sent to a bucket.
 *
 * Why a service of its own (src/sportsVenues/playKeeper.ts says it in full):
 *   where   the venues are in the east of the United States; read from Singapore, every read
 *           crosses the Pacific and back before it is stamped, and the order two venues
 *           moved in is the first thing that hides.
 *   alone   beside the board, a restart or a busy second of anything else is a hole or a late
 *           stamp in every game being played. Here nothing else runs.
 *   a copy  each finished game is gzipped and sent to a bucket (PLAY_ARCHIVE_*); a file leaves
 *           this disk only once the bucket holds it.
 *
 * What it answers:
 *   /healthz             open, never a key: whether the record is being kept (state: starting,
 *                        keeping, idle, blind or failing), the board's last read and the thread
 *                        it was made on, the replay's thread, every feed, the archive and the
 *                        test of its bucket made at the start, stalls (pauses of 300 ms or
 *                        more), memory, the event loop's lag and the disk.
 *                        Always 200 once it is listening: a restart does not bring back a
 *                        venue that is not answering.
 *   /play                the page, and /api/play, /api/play/game, /api/play/summary,
 *                        /api/play/file: under PLAY_RECORDER_KEY as ?k= (or the x-play-key
 *                        header). Without it, a plain 404. The page's figures are worked on a
 *                        thread of their own, so opening it during a game does not pause the
 *                        record.
 *   /api/play/stream     each gap and each stale price pushed as it is found, and
 *   /api/play/live       the same state to ask for (src/sportsVenues/playLive.ts, playStream.ts):
 *                        under PLAY_RECORDER_KEY, or under PLAY_SIGNALS_KEY, which opens these two
 *                        and nothing else. Answered from memory on the recorder's own thread, in
 *                        microseconds a reading. What is sent is written into each game's file and
 *                        graded on the page afterwards. Sent only for the venues an order can be
 *                        placed on (PLAY_TRADABLE_VENUES: Kalshi and Polymarket US unless set) and
 *                        only when what is on offer under the middle is worth PLAY_SIGNAL_MIN_USD
 *                        ($10 unless set); every venue read still goes into the middle.
 *
 * A stop (a deploy, SIGTERM) writes every line still waiting before the process ends. Past
 * PLAY_RECORDER_MAX_RSS_MB it does the same and ends with code 3, for the host to start it
 * again; the games on the board are taken up again within a minute.
 *
 * Read-only: public market data, and Kalshi's stream under KALSHI_API_KEY_ID with
 * KALSHI_PRIVATE_KEY_PEM when they are set (the stream needs a key and no trading
 * permission; without one Kalshi is polled once a second), and Polymarket US's market stream
 * under POLYMARKET_US_KEY_ID with POLYMARKET_US_SECRET_KEY (without them its book is a copy up
 * to 30 seconds old). That venue has no read-only key; the one thing signed with it here is the
 * stream's handshake (src/sportsVenues/polyUsStream.ts). Under OPTIC_ODDS_KEY, what the
 * sportsbooks price each game at, from OpticOdds: a reference kept in the record, in no signal
 * (src/sportsVenues/opticOdds.ts). Nothing here can place an order.
 *
 * Env: PORT, and what playKeeperConfig reads (src/sportsVenues/playKeeper.ts): PLAY_RECORDER_*,
 * SPORTS_PLAY_*, PLAY_ARCHIVE_*, KALSHI_*, POLYMARKET_US_*, OPTIC_ODDS_KEY.
 */

import { createServer } from "node:http";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { PlayKeeper, playKeeperConfig, playKeeperRoute } from "../src/sportsVenues/playKeeper";

const PORT = Number(process.env.PLAY_RECORDER_PORT || process.env.PORT || 8797);
const CONFIG = playKeeperConfig(process.env);
// eslint-disable-next-line no-console
const log = (line: string): void => console.log(line);
const KEEPER = new PlayKeeper({ dataDir: CONFIG.dataDir, play: CONFIG.play, cryptocomFee: CONFIG.cryptocomFee, boardEveryMs: CONFIG.boardEveryMs, maxRssMb: CONFIG.maxRssMb, cryptocom: { everyMs: CONFIG.cryptocomEveryMs }, log });

const LAG = monitorEventLoopDelay({ resolution: 20 });
const mb = (bytes: number): number => Math.round(bytes / 1_048_576);
const ms = (ns: number): number => Math.round(ns / 1e5) / 10;
let lagSince = Date.now();
let lagWas: Record<string, unknown> | null = null;

/** Memory and the event loop's lag over the minute so far and the minute before. Never the key. */
function vitals(): Record<string, unknown> {
  const m = process.memoryUsage();
  const lagNow = { sinceSec: Math.round((Date.now() - lagSince) / 1000), p99Ms: ms(LAG.percentile(99)), maxMs: ms(LAG.max) };
  return { memoryMb: { rss: mb(m.rss), heapUsed: mb(m.heapUsed), external: mb(m.external), stopsAt: CONFIG.maxRssMb }, eventLoopLag: { now: lagNow, ...(lagWas ? { minuteBefore: lagWas } : {}) }, uptimeSec: Math.round(process.uptime()) };
}

const server = createServer((req, res) => playKeeperRoute(KEEPER, CONFIG, req, res, vitals));

if (process.env.NODE_ENV !== "test") {
  LAG.enable();
  server.listen(PORT, () => {
    const archive = CONFIG.play.archive;
    if (CONFIG.signalsKeyNote) log(`[play-recorder] ${CONFIG.signalsKeyNote}`);
    if (CONFIG.liveNote) log(`[play-recorder] ${CONFIG.liveNote}`);
    const sends = KEEPER.recorder.live?.sends;
    log(`[play-recorder] listening on :${PORT}, keeping ${CONFIG.dataDir}/play; Kalshi ${CONFIG.play.kalshiKey ? "by stream" : "polled (no key)"}; Polymarket US ${CONFIG.play.polyUs?.signer ? "by stream" : `every 30s (${CONFIG.play.polyUs?.problem ?? "no key"})`}; the sportsbooks ${CONFIG.play.optic?.key ? `by stream, a reference only (${CONFIG.play.optic.books.join(", ")})${CONFIG.play.optic.problem ? `; ${CONFIG.play.optic.problem}` : ""}` : `off (${CONFIG.play.optic?.problem ?? "no OPTIC_ODDS_KEY"})`}; live signals ${sends ? `on for ${sends.tradable.join(" and ") || "no venue"} from $${sends.minUsd}, open to the recorder's key${CONFIG.signalsKey ? " and the signals key" : ""}` : "off (PLAY_RECORDER_LIVE)"}; archive ${archive ? `to ${new URL(archive.endpoint).host}/${archive.bucket}` : `off${CONFIG.play.archiveProblem ? ` (${CONFIG.play.archiveProblem})` : ": this disk holds the only copy"}`}; routes ${CONFIG.key ? "open to the key" : `shut (${CONFIG.keyNote})`}`);
    KEEPER.start();
  });
  const minute = setInterval(() => {
    lagWas = { p99Ms: ms(LAG.percentile(99)), maxMs: ms(LAG.max) };
    LAG.reset();
    lagSince = Date.now();
    const rss = mb(process.memoryUsage().rss);
    if (rss > CONFIG.maxRssMb) {
      log(`[play-recorder] holding ${rss} MB, past ${CONFIG.maxRssMb}: writing what is held and stopping, to be started again`);
      KEEPER.stop();
      process.exit(3);
    }
  }, 60_000);
  minute.unref();
  for (const sig of ["SIGTERM", "SIGINT"] as const) {
    process.once(sig, () => {
      log(`[play-recorder] ${sig}: writing what is held and stopping`);
      KEEPER.stop();
      server.close();
      process.exit(0);
    });
  }
}

export { server, KEEPER, CONFIG };

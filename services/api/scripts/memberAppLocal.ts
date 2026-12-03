/**
 * THE MEMBER APP ON A LAPTOP, against a stand-in venue: for looking at the page and for trying a
 * rule end to end without the venue's demo. Nothing here reaches a real venue or real money.
 *
 *   npx tsx scripts/memberAppLocal.ts            the page on http://127.0.0.1:8930/app
 *
 * The stand-in (tests/eventCollarMemberVenueStandIn.ts) holds an account with a few game-winner
 * positions and a book for each. Connect on the page (the stand-in approves at once), then move a
 * price from another terminal and watch the page and the rules follow it:
 *
 *   curl "http://127.0.0.1:8931/book?id=m-bos&bid=0.64&ask=0.66"     the Celtics' book: best bid, best offer (&size=300)
 *   curl "http://127.0.0.1:8931/fill?mode=none"                      orders fill: full, partial or none
 *   curl "http://127.0.0.1:8931/state"                               positions, balance, the orders received
 *
 * MEMBER_LOCAL_PORT moves the page's port (the control port is one above it, the venue two);
 * MEMBER_LOCAL_HOLD_S is how long a stop must stay met before its order goes (5 here, 30 in service).
 */

import { mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemberSessions, memberAppConfigFromEnv } from "../src/eventCollar/crossVenue/memberApp";
import type { GameMarketRow, OneQuoteResult } from "./eventProtectXDemoService";
import { standInMarket, venueStandIn } from "../tests/eventCollarMemberVenueStandIn";

const PORT = Number(process.env.MEMBER_LOCAL_PORT) || 8930;
const HOLD_S = process.env.MEMBER_LOCAL_HOLD_S !== undefined && Number.isFinite(Number(process.env.MEMBER_LOCAL_HOLD_S)) ? Number(process.env.MEMBER_LOCAL_HOLD_S) : 5;
const TICK_MS = 1500;

async function run(): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "member-local-"));
  process.env.NODE_ENV = "test"; // the worker's own timers and scans stay off; only the member routes are wired
  process.env.EVENT_SHADOW_LEDGER_PATH = join(dir, "ledger.jsonl");
  process.env.EVENT_SHADOW_LOCK_LEDGER_PATH = join(dir, "lock-ledger.jsonl");
  process.env.EVENT_LASTLEG_LEDGER_PATH = join(dir, "lastleg.jsonl");
  process.env.EVENT_HEDGE_RECEIPTS_PATH = join(dir, "hedge-receipts.jsonl");
  process.env.EVENT_X_ADMIN_TOKEN = "local-operator";
  process.env.EVENT_SHADOW_LOCK_KEY = "local-lock-key-0123";
  for (const k of ["MEMBER_APP_HOST", "MEMBER_APP_HOSTNAME", "MEMBER_APP_ACCESS_CODES", "EVENT_SHADOW_TERMS_VERSION", "EVENT_SHADOW_TERMS_URL"]) delete process.env[k];
  const worker = await import("./eventShadowWorker");
  const venue = await venueStandIn(PORT + 2);

  const hours = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();
  const day = (iso: string) => iso.slice(2, 10).replace(/-/g, "");
  const games: Array<{ id: string; code: string; club: string; other: string; start: string; bid: string; ask: string; held: [string, string] | null; live?: boolean }> = [
    { id: "m-bos", code: "BOS", club: "Boston Celtics", other: "Los Angeles Lakers", start: hours(3), bid: "0.52", ask: "0.54", held: ["100.00", "-0.50"] },
    { id: "m-mia", code: "MIA", club: "Miami Heat", other: "New York Knicks", start: hours(4), bid: "0.56", ask: "0.58", held: ["40.00", "-0.55"] },
    { id: "m-den", code: "DEN", club: "Denver Nuggets", other: "Utah Jazz", start: hours(-1), bid: "0.41", ask: "0.43", held: ["60.00", "-0.35"], live: true },
    { id: "m-sac", code: "SAC", club: "Sacramento Kings", other: "Golden State Warriors", start: hours(26), bid: "0.45", ask: "0.47", held: null },
  ];
  const rows: GameMarketRow[] = [];
  for (const g of games) {
    venue.markets[g.id] = standInMarket(g.id, g.club, g.other, g.start, [[g.bid, "400"], [(Number(g.bid) - 0.01).toFixed(2), "600"]], [[g.ask, "400"]], g.live ? { event_status: "in_progress" } : {});
    if (g.held) venue.positions.push({ market_id: g.id, position: g.held[0], average_open_premium: g.held[1] });
    rows.push({ ticker: `KXNBAGAME-${day(g.start)}X${g.code}-${g.code}`, league: "nba", sideName: g.club, title: "Winner?", dateIso: g.start.slice(0, 10), closeTimeIso: g.start, markCents: Math.round(Number(g.bid) * 100), startIso: g.start, protectable: true, protectableUntilIso: g.start });
  }
  venue.balance = "500.00";

  const { config } = memberAppConfigFromEnv(
    { MEMBER_APP_HOST: venue.base, MEMBER_APP_CLIENT_ID: "local", MEMBER_APP_CLIENT_SECRET: "local", MEMBER_APP_TOKEN_KEY: "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff", MEMBER_APP_TOKENS_PATH: join(dir, "member-tokens.json"), REFERENCE_BOOK_OUTCOME_COMPETITIONS: "nba=NBA" },
    { redirectUri: `http://127.0.0.1:${PORT}/api/shadow/member/callback`, storePath: join(dir, "unused.json") },
  );
  if (!config) throw new Error("the stand-in's member app settings did not parse");
  worker.wireLockEngine({
    listGameMarkets: async () => rows,
    quoteOne: async () => ({ ok: false, code: "unavailable", detail: "nothing is compared on the laptop" }) as unknown as OneQuoteResult,
    venueClient: null,
    memberSessions: new MemberSessions(config),
    memberOrder: { waitMs: 800, pollMs: 100 },
    memberInPlay: true,
    memberComboRfq: false,
    memberDemo: true,
    memberBuy: { on: true, maxOrderCents: 50_000, notes: [] },
    memberRules: { on: true, holdMs: HOLD_S * 1000, tickMs: TICK_MS, path: join(dir, "member-rules.jsonl") },
  });
  await new Promise<void>((r) => worker.server.listen(PORT, "127.0.0.1", () => r()));
  setInterval(() => void worker.memberRulesTick().catch((err: unknown) => console.warn(`[rules] ${String(err)}`)), TICK_MS);

  // the control port: move a book, set how orders fill, read the stand-in's state
  createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://ctl");
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body, null, 2));
    };
    if (url.pathname === "/book") {
      const m = venue.markets[url.searchParams.get("id") ?? ""];
      const bid = Number(url.searchParams.get("bid"));
      const ask = Number(url.searchParams.get("ask"));
      const size = url.searchParams.get("size") ?? "400";
      if (!m || !(bid > 0 && bid < 1)) return send(400, { ok: false, message: "id names a market (m-bos, m-mia, m-den, m-sac); bid is dollars under 1; ask is optional" });
      m.bids = [{ price: bid.toFixed(2), quantity: size }, ...(bid > 0.02 ? [{ price: (bid - 0.01).toFixed(2), quantity: size }] : [])];
      m.offers = ask > 0 && ask < 1 ? [{ price: ask.toFixed(2), quantity: size }] : [];
      return send(200, { ok: true, id: m.market_id, bids: m.bids, offers: m.offers });
    }
    if (url.pathname === "/fill") {
      const mode = url.searchParams.get("mode");
      if (mode !== "full" && mode !== "partial" && mode !== "none") return send(400, { ok: false, message: "mode is full, partial or none" });
      venue.fillMode = mode;
      return send(200, { ok: true, fillMode: mode });
    }
    if (url.pathname === "/state") return send(200, { ok: true, balance: venue.balance, positions: venue.positions, orders: venue.orders, fillMode: venue.fillMode });
    return send(404, { ok: false, message: "/book, /fill or /state" });
  }).listen(PORT + 1, "127.0.0.1");

  console.log(`[member app, local] page http://127.0.0.1:${PORT}/app · control http://127.0.0.1:${PORT + 1} · stand-in venue ${venue.base} · stop hold ${HOLD_S}s · files in ${dir}`);
}

void run();

/**
 * THE MEMBER APP ON A LAPTOP, against a stand-in venue: for looking at the page and for trying a
 * rule end to end without the venue's demo. Nothing here reaches a real venue or real money.
 *
 *   npx tsx scripts/memberAppLocal.ts            the page on http://127.0.0.1:8930/app
 *
 * The stand-in (tests/eventCollarMemberVenueStandIn.ts) holds an account with a few game-winner
 * positions and a book for each, and two combo tickets priced by one scripted firm. Connect on the
 * page (the stand-in approves at once), then move a price from another terminal and watch the
 * page and the rules follow it:
 *
 *   curl "http://127.0.0.1:8931/book?id=m-bos&bid=0.64&ask=0.66"     the Celtics' book: best bid, best offer (&size=300)
 *   curl "http://127.0.0.1:8931/fill?mode=none"                      orders fill: full, partial or none
 *   curl "http://127.0.0.1:8931/cash?id=m-c1&amount=4.80"            the firm's cash out for a whole ticket, in dollars (no amount: follow the books)
 *   curl "http://127.0.0.1:8931/leg?id=m-c1&leg=m-bos&result=won"    a ticket's pick: won, lost or open
 *   curl "http://127.0.0.1:8931/firm?answers=0"                      the firm goes quiet (1: it answers again; &after=<ms>: how soon)
 *   curl "http://127.0.0.1:8931/shut?id=m-c1&on=1"                   the venue stops pricing a ticket's cash out (0: it prices it again)
 *   curl "http://127.0.0.1:8931/state"                               positions, balance, the orders received
 *
 * The tickets: m-c1 is Celtics + Heat + Kings (100 contracts, $10.00), m-c2 is Celtics + Heat with
 * the Celtics already in (50 contracts, $15.00), so its row is on its last pick. m-w1 is Red Wings
 * + Maple Leafs (917 contracts, $91.70), listed the way the real venue lists every combo: no leg
 * list, the picks as words only, hockey being a league the competition map here does not name. A
 * combo built on the Games tab is listed that way too, as m-built-1, m-built-2 and so on (/state
 * lists them). A pick of one of those reads its result from its game's own market, so /leg on one
 * settles that game for every ticket on it.
 *
 * A stop on a ticket is checked against the firm only while the picks' own prices put the ticket
 * near its level (memberRules.ts). To see one run, move a pick's book down with the cash out
 * (/book and /cash together): a /cash alone, with the picks' prices left high, is not looked at.
 *
 * DURING A GAME. Two games are on: the Nuggets' (m-den, held) and the Thunder's (m-okc, not held, so
 * it can be bought), and the Heat's starts in twenty minutes. The stand-in holds an order on a game
 * that is on for MEMBER_LOCAL_IN_PLAY_S seconds (3 here) before it can match, as the venue's in-play
 * delay does, and matches it against the book as it stands then: move the book inside those seconds
 * (/book) and the order fills less, or nothing.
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
import { standInCombo, standInMarket, standInOther, standInWordCombo, venueStandIn } from "../tests/eventCollarMemberVenueStandIn";

const PORT = Number(process.env.MEMBER_LOCAL_PORT) || 8930;
const HOLD_S = process.env.MEMBER_LOCAL_HOLD_S !== undefined && Number.isFinite(Number(process.env.MEMBER_LOCAL_HOLD_S)) ? Number(process.env.MEMBER_LOCAL_HOLD_S) : 5;
const TICK_MS = 1500;
const IN_PLAY_S = process.env.MEMBER_LOCAL_IN_PLAY_S !== undefined && Number(process.env.MEMBER_LOCAL_IN_PLAY_S) >= 0 ? Number(process.env.MEMBER_LOCAL_IN_PLAY_S) : 3;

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
  const venue = await venueStandIn(PORT + 2, { combos: true });
  venue.inPlayHold = true;

  const hours = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();
  const day = (iso: string) => iso.slice(2, 10).replace(/-/g, "");
  const games: Array<{ id: string; away: string; code: string; club: string; other: string; start: string; bid: string; ask: string; held: [string, string] | null; live?: boolean; league?: "nhl" }> = [
    { id: "m-bos", away: "m-lal", code: "BOS", club: "Boston Celtics", other: "Los Angeles Lakers", start: hours(3), bid: "0.52", ask: "0.54", held: ["100.00", "-0.50"] },
    { id: "m-mia", away: "m-nyk", code: "MIA", club: "Miami Heat", other: "New York Knicks", start: hours(1 / 3), bid: "0.56", ask: "0.58", held: ["40.00", "-0.55"] },
    { id: "m-den", away: "m-uta", code: "DEN", club: "Denver Nuggets", other: "Utah Jazz", start: hours(-1), bid: "0.41", ask: "0.43", held: ["60.00", "-0.35"], live: true },
    { id: "m-okc", away: "m-mem", code: "OKC", club: "Oklahoma City Thunder", other: "Memphis Grizzlies", start: hours(-0.5), bid: "0.61", ask: "0.63", held: null, live: true },
    { id: "m-sac", away: "m-gsw", code: "SAC", club: "Sacramento Kings", other: "Golden State Warriors", start: hours(26), bid: "0.45", ask: "0.47", held: null },
    // hockey: clubs whose nicknames are two words, in a league the competition map below does not name
    { id: "m-det", away: "m-ott", code: "DET", club: "Detroit Red Wings", other: "Ottawa Senators", start: hours(20), bid: "0.47", ask: "0.49", held: null, league: "nhl" },
    { id: "m-tor", away: "m-bru", code: "TOR", club: "Toronto Maple Leafs", other: "Boston Bruins", start: hours(21), bid: "0.55", ask: "0.57", held: null, league: "nhl" },
    { id: "m-njd", away: "m-nyr", code: "NJ", club: "New Jersey Devils", other: "New York Rangers", start: hours(22), bid: "0.50", ask: "0.52", held: null, league: "nhl" },
  ];
  const rows: GameMarketRow[] = [];
  for (const g of games) {
    venue.markets[g.id] = standInMarket(g.id, g.club, g.other, g.start, [[g.bid, "400"], [(Number(g.bid) - 0.01).toFixed(2), "600"]], [[g.ask, "400"]], { ...(g.live ? { event_status: "in_progress", in_play_delay_sec: IN_PLAY_S } : {}), ...(g.league ? { competition: "NHL", sport: "hockey" } : {}) });
    // the other club in the same game, a cent either side of what is left of the dollar: what a last pick is covered with
    venue.markets[g.away] = standInOther(venue.markets[g.id], g.away, [[(1 - Number(g.ask)).toFixed(2), "400"]], [[(1.01 - Number(g.bid)).toFixed(2), "400"]]);
    if (g.held) venue.positions.push({ market_id: g.id, position: g.held[0], average_open_premium: g.held[1] });
    rows.push({ ticker: `${g.league ? "KXNHLGAME" : "KXNBAGAME"}-${day(g.start)}X${g.code}-${g.code}`, league: g.league ?? "nba", sideName: g.club, title: "Winner?", dateIso: g.start.slice(0, 10), closeTimeIso: g.start, markCents: Math.round(Number(g.bid) * 100), startIso: g.start, protectable: true, protectableUntilIso: g.start, ...(g.live ? { inPlay: true as const } : {}) });
  }
  venue.balance = "500.00";
  venue.markets["m-c1"] = standInCombo("m-c1", hours(26), [{ market_id: "m-bos" }, { market_id: "m-mia" }, { market_id: "m-sac" }]);
  venue.markets["m-c2"] = standInCombo("m-c2", hours(1 / 3), [{ market_id: "m-bos", result: "won" }, { market_id: "m-mia" }]);
  // a combo as the real venue lists one, built there and not here: the picks as words, no leg list (the stand-in keeps the games)
  venue.comboWords = true;
  venue.markets["m-w1"] = standInWordCombo("m-w1", hours(21), ["Detroit Red Wings", "Toronto Maple Leafs"], hours(-2));
  venue.built["m-w1"] = ["m-det", "m-tor"];
  // a ticket's picks as the stand-in holds them: a leg list where the ticket carries one (the two above), else the games it was
  // built on, each pick's result read off its game's own market, as the venue's words-only tickets are read
  const wordResult = (id: string): string | undefined => {
    const r = String(venue.markets[id]?.result ?? "");
    return r === "won" || r === "lost" ? r : undefined;
  };
  const picksOf = (id: string): Array<{ market_id: string; result?: string }> | null => {
    const m = venue.markets[id] as { rules?: unknown; legs?: Array<{ market_id: string; result?: string }> } | undefined;
    if (m && String(m.rules) === "combo" && Array.isArray(m.legs)) return m.legs;
    const built = m && /combo/.test(String(m.rules)) ? venue.built[id] : undefined;
    return built ? built.map((market_id) => ({ market_id, ...(wordResult(market_id) ? { result: wordResult(market_id) } : {}) })) : null;
  };
  venue.positions.push({ market_id: "m-c1", position: "100.00", average_open_premium: "-0.10" }, { market_id: "m-c2", position: "50.00", average_open_premium: "-0.30" }, { market_id: "m-w1", position: "917.00", average_open_premium: "-0.10" });
  // the scripted firm cashes a ticket out at 88c on the dollar of its picks' best bids multiplied (a pick that is in counts
  // in full, one that missed ends it), so moving a book moves the ticket; /cash names an amount for one ticket instead
  const firm = venue.combo!;
  firm.quoteLifeMs = 240_000;
  const named = new Map<string, number>();
  const cashFor = (id: string, quantity: number): string | null => {
    const picks = picksOf(id);
    if (!picks) return null;
    if (named.has(id)) return named.get(id)!.toFixed(2);
    let per = 0.88;
    for (const l of picks) per *= l.result === "won" ? 1 : l.result === "lost" ? 0 : Number(venue.markets[l.market_id]?.bids?.[0]?.price ?? 0);
    return (per * quantity).toFixed(2);
  };
  firm.cashOutFor = cashFor;
  // a request open on a ticket follows the books, as a firm's price does
  const said = new Map<string, string>();
  setInterval(() => {
    if (!firm.answers) return;
    for (const p of venue.positions) {
      const open = firm.openOn(p.market_id);
      const amount = open ? cashFor(p.market_id, Number(p.position)) : null;
      if (!open || amount === null || said.get(open) === amount) continue;
      said.set(open, amount);
      firm.quote(open, amount, firm.quoteLifeMs);
    }
  }, 1000);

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
    memberComboRfq: true,
    memberLastLeg: true,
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
      if (!m || !(bid > 0 && bid < 1)) return send(400, { ok: false, message: "id names a market (m-bos, m-mia, m-den, m-okc, m-sac); bid is dollars under 1; ask is optional" });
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
    if (url.pathname === "/cash") {
      const id = url.searchParams.get("id") ?? "";
      const amount = Number(url.searchParams.get("amount"));
      const held = Number(venue.positions.find((p) => p.market_id === id)?.position ?? 0);
      if (!picksOf(id) || !(held > 0)) return send(400, { ok: false, message: "id names a ticket held (m-c1, m-c2, or one built here: m-built-1); amount is dollars for the whole ticket, or leave it out to follow the books again" });
      if (url.searchParams.get("amount") === null || !(amount >= 0)) named.delete(id);
      else named.set(id, amount);
      return send(200, { ok: true, id, amount: cashFor(id, held), requestOpen: Boolean(firm.openOn(id)) });
    }
    if (url.pathname === "/leg") {
      const id = url.searchParams.get("id") ?? "";
      const leg = picksOf(id)?.find((l) => l.market_id === url.searchParams.get("leg"));
      const result = url.searchParams.get("result");
      if (!leg || (result !== "won" && result !== "lost" && result !== "open")) return send(400, { ok: false, message: "id names a ticket (m-c1, m-c2, m-w1, or one built here: m-built-1); leg one of its picks (m-bos, m-mia, m-sac, m-det, m-tor); result is won, lost or open" });
      const wordsOnly = !Array.isArray((venue.markets[id] as { legs?: unknown }).legs);
      if (wordsOnly) {
        // the ticket has no leg list: its pick is read off the game's own market, so the game itself is settled or opened again
        const g = venue.markets[leg.market_id];
        venue.markets[leg.market_id] = result === "open" ? { ...g, status: "open", event_status: "scheduled", result: null, trading: true } : { ...g, status: "settled", event_status: "completed", result, trading: false };
      } else if (result === "open") delete leg.result;
      else leg.result = result;
      return send(200, { ok: true, id, legs: picksOf(id) });
    }
    if (url.pathname === "/firm") {
      const answers = url.searchParams.get("answers");
      const after = Number(url.searchParams.get("after"));
      if (answers === "0" || answers === "1") firm.answers = answers === "1";
      if (url.searchParams.get("after") !== null && after >= 0) firm.answerAfterMs = Math.round(after);
      return send(200, { ok: true, answers: firm.answers, answerAfterMs: firm.answerAfterMs });
    }
    if (url.pathname === "/shut") {
      const id = url.searchParams.get("id") ?? "";
      if (!picksOf(id)) return send(400, { ok: false, message: "id names a ticket (m-c1, m-c2, m-w1, or one built here: m-built-1); on=1 stops the venue pricing its cash out, on=0 starts it again" });
      if (url.searchParams.get("on") === "0") venue.comboShut.delete(id);
      else {
        venue.comboShut.add(id);
        // the request open on it ends with the venue's pricing
        const open = firm.openOn(id);
        if (open) firm.end(open, "cancelled");
      }
      return send(200, { ok: true, id, shut: venue.comboShut.has(id) });
    }
    if (url.pathname === "/state") return send(200, { ok: true, balance: venue.balance, positions: venue.positions, orders: venue.orders, fillMode: venue.fillMode, tickets: venue.positions.filter((p) => picksOf(p.market_id)).map((p) => ({ id: p.market_id, picks: picksOf(p.market_id), cashOut: cashFor(p.market_id, Number(p.position)) })) });
    return send(404, { ok: false, message: "/book, /fill, /cash, /leg, /firm, /shut or /state" });
  }).listen(PORT + 1, "127.0.0.1");

  console.log(`[member app, local] page http://127.0.0.1:${PORT}/app · control http://127.0.0.1:${PORT + 1} · stand-in venue ${venue.base} · stop hold ${HOLD_S}s · in-play hold ${IN_PLAY_S}s · files in ${dir}`);
}

void run();

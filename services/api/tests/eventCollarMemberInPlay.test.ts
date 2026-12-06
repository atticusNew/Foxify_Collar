/**
 * THE MEMBER APP WHILE A GAME IS ON: what the Games tab lists and what a buy, a combo and a rule
 * do once a game has started (eventShadowWorker.ts, memberRules.ts). The venue keeps an in-play
 * market open and holds each order placed on it for its in-play delay before the order can match,
 * so the stand-in venue here does the same (`inPlayHold`): an order on a started game comes back
 * `delayed` and is matched when the hold is up, against the book as it stands then.
 *
 * The settings first (how many orders that fill nothing end a rule, how long a ticket's stop
 * waits before it asks a venue that would not price it), then the page's words, then the whole
 * path against the stand-in.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemberSessions, comboTickerOf, memberAppConfigFromEnv } from "../src/eventCollar/crossVenue/memberApp";
import { COMBO_STOP_RETRY_MS, COMBO_STOP_WAITING_AFTER, MemberRuleStore, RULE_MAX_TRIES, RULE_MAX_TRIES_LIVE, comboStopRetryMs, ruleMaxTries } from "../src/eventCollar/crossVenue/memberRules";
import type { GameMarketRow, OneQuoteResult } from "../scripts/eventProtectXDemoService";
import { standInCombo, standInMarket, venueStandIn } from "./eventCollarMemberVenueStandIn";
import { memberAppHtml } from "../scripts/memberAppHtml";

const KEY_HEX = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const hours = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();
const tickerOf = (code: string, start: string) => `KXNBAGAME-${start.slice(2, 10).replace(/-/g, "")}X${code}-${code}`;
/** the venue's hold on an in-play order here, seconds */
const HOLD_S = 0.3;

test("the settings a game in play changes: six orders that fill nothing end a rule (three before the game); a ticket's stop the venue will not price waits 5 s, then doubles to a minute", () => {
  assert.deepEqual([RULE_MAX_TRIES, RULE_MAX_TRIES_LIVE, ruleMaxTries(false), ruleMaxTries(true)], [3, 6, 3, 6]);
  assert.deepEqual(COMBO_STOP_RETRY_MS, { first: 5_000, most: 60_000 });
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 8, 40, 5000].map((n) => comboStopRetryMs(n)), [5_000, 10_000, 20_000, 40_000, 60_000, 60_000, 60_000, 60_000, 60_000, 60_000]);
  // nothing under the first wait, whatever is passed
  assert.deepEqual([comboStopRetryMs(0), comboStopRetryMs(-3), comboStopRetryMs(1.9)], [5_000, 5_000, 5_000]);
  // a first wait of the caller's own (the service's wiring), the same ceiling
  assert.deepEqual([comboStopRetryMs(1, 30), comboStopRetryMs(3, 30), comboStopRetryMs(30, 30)], [30, 120, 60_000]);
  assert.equal(COMBO_STOP_WAITING_AFTER, 3);
});

test("the member page in play: a game that is on is tagged Live and listed first, the buy ticket and the combo slip say the venue's hold, How it works says what changes during a game and that a stop is final, and the script still parses", () => {
  const on = memberAppHtml({ venueName: "STX", configured: true, recordUrl: "https://record.example", buy: true, lastLeg: true, rules: true, inPlay: true });
  const off = memberAppHtml({ venueName: "STX", configured: true, recordUrl: "https://record.example", buy: true, lastLeg: true, rules: true });
  for (const html of [on, off]) for (const m of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) assert.doesNotThrow(() => new Function(m[1]), "the page's script parses");
  const has = (needle: string, times = 1, html = on) => assert.equal(html.split(needle).length - 1, times, needle);
  // How it works: the passage is there only where the page works in play
  has("<h3>During the game</h3>\n      <p>Everything here works while a game is on: buying a side, building a combo, locking in and leaving early. A rule you set keeps watching.");
  has("STX can hold an order placed during a game for a few seconds before it fills. The price you tap is the worst you can get: if it moves away in those seconds, less fills or nothing does, and the page says so. A combo is priced by STX's firms, who may not answer while one of its games is on.");
  has("Everything here works while a game is on", 0, off);
  // with no buy ticket and no rules the passage names only what the page does
  has("Everything here works while a game is on: locking in and leaving early. Prices move fast then", 1, memberAppHtml({ venueName: "STX", configured: true, recordUrl: "https://record.example", inPlay: true }));
  has("a rule runs on its own, with this page closed, before the game and during it.");
  has("a rule runs on its own, with this page closed.", 1, off);
  // what a stop costs is said where the rule is explained and where it is picked
  for (const html of [on, off]) has("A stop is final: a pick that comes back after it runs wins without you.", 1, html);
  has("A combo's price swings more than a single game's, so a stop on one can run on a ticket that would have gone on to win. A stop needs STX's firms to be pricing the ticket; while they are not, it waits, and the row says so.");
  has(`(picked ? '<div class="ael-fine">A stop is final. ' + (combo ? "A combo's price swings, so it can run on a ticket that would have won." : "If the pick comes back after it runs, it wins without you.") + "</div>" : "")`);
  // a stop the venue is not pricing: on the closed row and in the open one
  has(`(r.stopWaiting ? " · no " + esc(VN) + " price" : "")`);
  has(`(o.waiting ? '<div class="ael-fine ael-warn">' + esc(VN) + " is not pricing this ticket right now, so the stop cannot run. It asks again on its own.</div>" : "")`);
  has(`waiting: !!(r && r.stopWaiting)`);
  // a combo's cash out: the venue decides when it prices one; the page does not promise a price after a pick is decided
  has("You can ask while the ticket is live; STX decides when it prices one, and may stop once a leg has been decided. A ticket with a missed leg is over.");
  has("a leg that has already won included", 0);
  // Games: live games under their own heading, ahead of every date, tagged in place of the clock, and the list read again while one is on
  has(`const LIVE_DAY = "0-live";`);
  has(`d.day === LIVE_DAY ? ["Live now", ""] : dayLabel(d.day)`);
  has(`(g.live ? '<span class="live-tag"><i></i>Live</span>' : CLOCK + esc(fmtAt(first.startIso)))`);
  has(`days.filter((d) => d === LIVE_DAY).concat(dated.slice(0, 2))`);
  has(`if ((S.games.games || []).some((g) => g.live || Date.parse(g.startIso) <= soon)) void loadGames(); }, POLL_GAMES_LIVE_MS);`);
  // the buy ticket and the slip: the price is a ceiling, the venue's hold is said, and the button says where the order is
  has(`(q.live ? '<div class="ael-fine ael-live">Live price · never more than shown' + (Number(q.inPlayDelaySec) > 0 ? " · " + esc(VN) + " hold " + Number(q.inPlayDelaySec) + "s" : "") + "</div>" : "")`);
  has(`(q.live ? '<div class="ael-fine ael-live">A pick is live · the price moves' + (Number(q.inPlayDelaySec) > 0 ? " · " + esc(VN) + " hold " + Number(q.inPlayDelaySec) + "s" : "") + "</div>" : "")`);
  // after a buy the ticket folds to its receipt and the game can move up its day: the receipt is kept in view
  has(`if (receipt && receipt.scrollIntoView) { const box = receipt.getBoundingClientRect(); if (box.top < 160 || box.bottom > window.innerHeight) receipt.scrollIntoView({ block: "center" }); }`);
  has(`(q && q.live && Number(q.inPlayDelaySec) > 0 ? "In " + esc(VN) + "'s " + Number(q.inPlayDelaySec) + "s in-play hold…" : "Buying on " + esc(VN) + "…")`, 2);
});

test("shadow worker in play: the Games tab lists a game that is on and one inside the old pre-game cutoff; a buy and a rule asked for with it go through the venue's hold; a combo takes a live pick; a rule gets six orders in play; the watch does not wait on a held order; a stop the venue will not price backs off and says so", async () => {
  const dir = mkdtempSync(join(tmpdir(), "shadow-in-play-"));
  process.env.NODE_ENV = "test";
  process.env.EVENT_SHADOW_LEDGER_PATH = join(dir, "ledger.jsonl");
  process.env.EVENT_SHADOW_LOCK_LEDGER_PATH = join(dir, "lock-ledger.jsonl");
  process.env.EVENT_LASTLEG_LEDGER_PATH = join(dir, "lastleg.jsonl");
  process.env.EVENT_HEDGE_RECEIPTS_PATH = join(dir, "hedge-receipts.jsonl");
  process.env.EVENT_X_ADMIN_TOKEN = "op-secret";
  process.env.EVENT_SHADOW_LOCK_KEY = "lock-key-0123456789";
  for (const k of ["MEMBER_APP_HOST", "MEMBER_APP_HOSTNAME", "MEMBER_APP_BUY", "MEMBER_APP_BUYS_PATH", "MEMBER_APP_RULES", "MEMBER_APP_RULES_PATH", "MEMBER_APP_ACCESS_CODES", "EVENT_SHADOW_TERMS_VERSION", "EVENT_SHADOW_TERMS_URL", "EVENT_X_IN_PLAY_HOURS"]) delete process.env[k];
  const worker = await import("../scripts/eventShadowWorker");
  const venue = await venueStandIn(0, { combos: true });
  venue.inPlayHold = true;
  const firm = venue.combo!;
  firm.answerAfterMs = 5;

  // the slate: one game hours away, one twenty minutes away (inside the 45 minutes a lock used to need), two that are on (one the
  // venue says is in progress, one it says nothing about), one the venue says is over, one long past, and one too lopsided to list
  type Game = { id: string; code: string; club: string; other: string; start: string; over?: Record<string, unknown>; row?: Partial<GameMarketRow> };
  const games: Game[] = [
    { id: "m-bos", code: "BOS", club: "Boston Celtics", other: "Los Angeles Lakers", start: hours(3) },
    { id: "m-mia", code: "MIA", club: "Miami Heat", other: "New York Knicks", start: hours(1 / 3), row: { protectable: false, notProtectable: "too_close" } },
    { id: "m-den", code: "DEN", club: "Denver Nuggets", other: "Utah Jazz", start: hours(-1), over: { event_status: "in_progress", in_play_delay_sec: HOLD_S }, row: { inPlay: true } },
    { id: "m-okc", code: "OKC", club: "Oklahoma City Thunder", other: "Memphis Grizzlies", start: hours(-0.5), over: { in_play_delay_sec: HOLD_S }, row: { protectable: false, notProtectable: "in_progress", inPlay: true } },
    { id: "m-sac", code: "SAC", club: "Sacramento Kings", other: "Golden State Warriors", start: hours(-2), over: { event_status: "completed" }, row: { inPlay: true } },
    { id: "m-phx", code: "PHX", club: "Phoenix Suns", other: "Dallas Mavericks", start: hours(-5), row: { protectable: false, notProtectable: "in_progress", inPlay: true } },
    { id: "m-por", code: "POR", club: "Portland Trail Blazers", other: "Houston Rockets", start: hours(-1), row: { protectable: false, notProtectable: "mark_out_of_range", inPlay: true } },
  ];
  const rows: GameMarketRow[] = [];
  const T: Record<string, string> = {};
  for (const g of games) {
    venue.markets[g.id] = standInMarket(g.id, g.club, g.other, g.start, [["0.50", "400"]], [["0.52", "400"]], g.over ?? {});
    T[g.code] = tickerOf(g.code, g.start);
    rows.push({ ticker: T[g.code], league: "nba", sideName: g.club, title: "Winner?", dateIso: g.start.slice(0, 10), closeTimeIso: g.start, markCents: 50, startIso: g.start, protectable: true, protectableUntilIso: g.start, ...(g.row ?? {}) } as GameMarketRow);
  }
  const book = (id: string, bid: string, ask: string) => {
    venue.markets[id] = { ...venue.markets[id], bids: [{ price: bid, quantity: "400" }], offers: [{ price: ask, quantity: "400" }] };
  };
  // a ticket held from before: the Celtics and the Heat, 100 contracts for $10
  venue.markets["m-c1"] = standInCombo("m-c1", hours(3), [{ market_id: "m-bos" }, { market_id: "m-mia" }]);
  venue.positions = [{ market_id: "m-c1", position: "100.00", average_open_premium: "-0.10" }];
  const C1 = comboTickerOf("m-c1");

  const { config } = memberAppConfigFromEnv(
    { MEMBER_APP_HOST: venue.base, MEMBER_APP_CLIENT_ID: "cid", MEMBER_APP_CLIENT_SECRET: "sec", MEMBER_APP_TOKEN_KEY: KEY_HEX, MEMBER_APP_TOKENS_PATH: join(dir, "member-tokens.json"), REFERENCE_BOOK_OUTCOME_COMPETITIONS: "nba=NBA" },
    { redirectUri: "http://127.0.0.1/cb", storePath: join(dir, "unused.json") },
  );
  assert.ok(config);
  const rulesPath = join(dir, "member-rules.jsonl");
  const wire = (memberInPlay: boolean) =>
    worker.wireLockEngine({
      listGameMarkets: async (): Promise<GameMarketRow[]> => rows,
      quoteOne: async (): Promise<OneQuoteResult> => ({ ok: false, code: "unavailable", detail: "not compared here" }) as unknown as OneQuoteResult,
      venueClient: null,
      memberSessions: new MemberSessions(config),
      memberOrder: { waitMs: 60, pollMs: 5 },
      memberInPlay,
      memberComboRfq: true,
      memberComboWaits: { quoteMs: 200, tapMs: 300, buyMs: 200, ruleMs: 150 },
      memberBuy: { on: true, maxOrderCents: 10_000, notes: [] },
      memberLastLeg: true,
      memberRules: { on: true, holdMs: 0, path: rulesPath, stopRetryMs: 150 },
    });
  wire(true);
  await new Promise<void>((r) => worker.server.listen(0, "127.0.0.1", () => r()));
  const base = `http://127.0.0.1:${(worker.server.address() as AddressInfo).port}`;
  type Any = Record<string, any>;
  try {
    const connect = async () => {
      const page = await fetch(`${base}/app`);
      const ck = { cookie: (page.headers.get("set-cookie") ?? "").split(";")[0] };
      const get = async (path: string) => {
        const r = await fetch(`${base}${path}`, { headers: ck });
        return { status: r.status, body: (await r.json()) as Any };
      };
      const post = async (path: string, body: unknown) => {
        const r = await fetch(`${base}${path}`, { method: "POST", headers: { ...ck, "x-member-app": "1", "content-type": "application/json" }, body: JSON.stringify(body) });
        return { status: r.status, body: (await r.json()) as Any };
      };
      const connectUrl = (await get("/api/shadow/member/connect")).body.url as string;
      const { code, state } = venue.issueCode(connectUrl);
      assert.equal((await fetch(`${base}/api/shadow/member/callback?code=${code}&state=${state}`, { redirect: "manual" })).status, 302);
      return { get, post };
    };
    let { get, post } = await connect();
    const alias = (await get("/api/shadow/member")).body.holder as string;
    const lines = (path: string): Any[] => {
      try {
        return readFileSync(path, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as Any);
      } catch {
        return [];
      }
    };
    const ruleLines = () => lines(rulesPath);
    const rowOf = (body: Any, ticker: string): Any => (body.positions as Any[]).find((p) => p.ticker === ticker) ?? {};
    const frames = (event: string) => firm.received.filter(([e]) => e === event).map(([, p]) => p);
    const sent = (id: string) => venue.orders.filter((o) => o.market_id === id);
    const quoteUrl = (ticker: string, spend: number) => `/api/shadow/member/buy/quote?ticker=${encodeURIComponent(ticker)}&spend=${spend}`;

    // THE GAMES TAB: the game hours away, the one twenty minutes away, and the two that are on. The one the venue says is over,
    // the one past the hours a lock stays open, and the one priced out of range are not listed
    let listed = (await get("/api/shadow/member/games")).body;
    assert.equal(listed.ok, true, JSON.stringify(listed));
    assert.deepEqual(
      (listed.games as Any[]).map((g) => [g.ticker, g.live ?? false, g.inPlayDelaySec ?? null]).sort(),
      [
        [T.BOS, false, null],
        [T.MIA, false, null],
        [T.DEN, true, HOLD_S],
        [T.OKC, true, HOLD_S],
      ].sort(),
    );

    // A BUY WHILE THE GAME IS ON: the ticket says the game is live and how long the venue holds the order
    let q = await get(quoteUrl(T.DEN, 2000));
    assert.equal(q.body.ok, true, JSON.stringify(q.body));
    assert.deepEqual([q.body.buy.live, q.body.buy.inPlayDelaySec, q.body.buy.venueContracts, q.body.buy.limitPriceCents, q.body.buy.rulePlan.stops.map((s: Any) => s.percent)], [true, HOLD_S, 38, 52, [67, 50, 33]]);
    // the order is held by the venue first (it comes back `delayed`), and the buy waits the hold out; the rule asked for with it is set from the fill
    let t0 = Date.now();
    let bought = await post("/api/shadow/member/buy", { ticker: T.DEN, spendCents: 2000, shown: { venueContracts: 38, limitPriceCents: 52 }, rule: { stakeBack: true, stop: 50 } });
    assert.equal(bought.body.ok, true, JSON.stringify(bought.body));
    assert.ok(Date.now() - t0 >= HOLD_S * 1000 - 20, `the buy came back after the hold (${Date.now() - t0} ms)`);
    assert.deepEqual([bought.body.buy.boughtContracts, bought.body.buy.costCents, bought.body.rule.state, bought.body.rule.stop.percent, bought.body.ruleError], [38, 1976, "watching", 50, undefined]);
    assert.deepEqual(sent("m-den").map((o) => [o.action, o.quantity, o.price]), [["buy", "38", "0.52"]]);
    assert.equal(venue.positions.find((p) => p.market_id === "m-den")?.position, "38.00");

    // THE PRICE MOVES AWAY INSIDE THE HOLD: nothing is bought, the order is cancelled, and the words say why
    q = await get(quoteUrl(T.OKC, 1000));
    assert.deepEqual([q.body.buy.live, q.body.buy.venueContracts, q.body.buy.limitPriceCents], [true, 19, 52]);
    setTimeout(() => book("m-okc", "0.58", "0.60"), 100);
    bought = await post("/api/shadow/member/buy", { ticker: T.OKC, spendCents: 1000, shown: { venueContracts: 19, limitPriceCents: 52 } });
    assert.deepEqual([bought.body.ok, bought.body.code], [false, "not_filled"], JSON.stringify(bought.body));
    assert.equal(bought.body.message, `STX held the order for its ${HOLD_S}s in-play delay and the offers moved away before it could match; nothing was bought.`);
    assert.equal(venue.positions.some((p) => p.market_id === "m-okc"), false);
    book("m-okc", "0.50", "0.52");

    // A GAME INSIDE THE OLD CUTOFF, twenty minutes from its start, is bought like any other: nothing is held, nothing says live
    q = await get(quoteUrl(T.MIA, 1000));
    assert.deepEqual([q.body.ok, q.body.buy.live, q.body.buy.inPlayDelaySec], [true, undefined, undefined], JSON.stringify(q.body));

    // A COMBO WITH A PICK THAT IS ON: the slip says so, and the buy outlives the longest hold among its picks
    const built = await post("/api/shadow/member/combo/quote", { legs: [T.BOS, T.OKC], stakeCents: 500 });
    assert.equal(built.body.ok, true, JSON.stringify(built.body));
    assert.deepEqual([built.body.combo.live, built.body.combo.inPlayDelaySec, built.body.combo.picks.length], [true, HOLD_S, 2]);
    const comboBought = await post("/api/shadow/member/combo/buy", { rfqId: built.body.combo.rfqId, amount: built.body.combo.best.amount, rule: { stakeBack: false, stop: 50 } });
    assert.equal(comboBought.body.ok, true, JSON.stringify(comboBought.body));
    assert.deepEqual([comboBought.body.rule.state, comboBought.body.rule.combo, comboBought.body.rule.stop.percent], ["watching", true, 50]);
    // and one made of games that have not started says nothing of the kind
    const early = await post("/api/shadow/member/combo/quote", { legs: [T.BOS, T.MIA], stakeCents: 500 });
    assert.deepEqual([early.body.ok, early.body.combo.live, early.body.combo.inPlayDelaySec], [true, undefined, undefined], JSON.stringify(early.body));

    // THE WATCH DOES NOT WAIT ON A HELD ORDER. The Celtics are bought before their game with a stop, and the venue is made to
    // hold an order on the Nuggets' game for longer. The Nuggets fall to their stop (26c): the rule's order goes and rests in
    // the hold. While it rests the Celtics fall to theirs, and the next beat reads the books and sends that order: one member's
    // held order does not stop the watch. Nothing more goes on the Nuggets while their order is out.
    bought = await post("/api/shadow/member/buy", { ticker: T.BOS, spendCents: 1000, shown: { venueContracts: 19, limitPriceCents: 52 }, rule: { stakeBack: false, stop: 50 } });
    assert.deepEqual([bought.body.ok, bought.body.buy?.live, bought.body.rule?.state], [true, undefined, "watching"], JSON.stringify(bought.body));
    venue.markets["m-den"] = { ...venue.markets["m-den"], in_play_delay_sec: 0.9 };
    book("m-den", "0.22", "0.24");
    // the venue fills half of what it is sent: the Nuggets' holding changes while the rule's own order is still open there
    venue.fillMode = "partial";
    let done = false;
    const first = worker.memberRulesTick().then(() => (done = true));
    await sleep(150);
    assert.deepEqual(sent("m-den").map((o) => [o.action, o.quantity]), [["buy", "38"], ["sell", "38"]], "the stop's order is at the venue, held");
    book("m-bos", "0.22", "0.24");
    await worker.memberRulesTick();
    assert.equal(done, false, "the Nuggets' order is still in the venue's hold");
    assert.deepEqual(sent("m-bos").map((o) => [o.action, o.quantity]), [["buy", "19"], ["sell", "19"]], "the Celtics' stop went while the Nuggets' order was held");
    // A RULE IS NOT ENDED BY ITS OWN FILL: the positions are read again and again while the Nuggets' order fills in part and
    // rests. The holding is no longer what the rule was set on, and the rule still finishes as run, not as a changed position
    while (!done) {
      await get("/api/shadow/positions?fresh=1");
      await sleep(10);
    }
    await first;
    assert.deepEqual(sent("m-den").map((o) => o.action), ["buy", "sell"], "one order, however many beats and reads ran while it was held");
    const ruleOn = (ticker: string) => new MemberRuleStore(rulesPath).all().find((r) => r.ticker === ticker) as Any;
    assert.deepEqual([ruleOn(T.DEN).state, ruleOn(T.DEN).ran?.kind, ruleOn(T.DEN).ran?.filledContracts, ruleOn(T.DEN).why ?? null], ["done", "stop", 19, null], JSON.stringify(ruleOn(T.DEN)));
    assert.deepEqual([ruleOn(T.BOS).state, ruleOn(T.BOS).ran?.kind, ruleOn(T.BOS).why ?? null], ["done", "stop", null], JSON.stringify(ruleOn(T.BOS)));
    assert.equal(venue.positions.find((p) => p.market_id === "m-den")?.position, "19.00");
    venue.fillMode = "full";
    venue.markets["m-den"] = { ...venue.markets["m-den"], in_play_delay_sec: HOLD_S };
    book("m-bos", "0.50", "0.52");

    // SIX ORDERS IN PLAY, NOT THREE: the Thunder are bought (the game is on) with a stop, the bid falls to it, and the venue fills
    // nothing. After three such orders the rule is still watching; the sixth ends it
    bought = await post("/api/shadow/member/buy", { ticker: T.OKC, spendCents: 1000, shown: { venueContracts: 19, limitPriceCents: 52 }, rule: { stakeBack: false, stop: 50 } });
    assert.deepEqual([bought.body.ok, bought.body.rule?.state], [true, "watching"], JSON.stringify(bought.body));
    book("m-okc", "0.24", "0.26");
    venue.fillMode = "none";
    for (let i = 1; i <= RULE_MAX_TRIES_LIVE; i++) {
      await worker.memberRulesTick();
      const r = new MemberRuleStore(rulesPath).all().find((x) => x.ticker === T.OKC) as Any;
      assert.equal(sent("m-okc").filter((o) => o.action === "sell").length, i, `order ${i}`);
      assert.deepEqual([r.state, r.why ?? null], i < RULE_MAX_TRIES_LIVE ? ["watching", null] : ["ended", "not_filled"], `after order ${i}: ${JSON.stringify(r)}`);
    }
    venue.fillMode = "full";
    assert.equal(venue.positions.find((p) => p.market_id === "m-okc")?.position, "19.00", "nothing left the account");

    // A STOP THE VENUE WILL NOT PRICE: set on the ticket held from before, armed by the firms' amount ($30.00, over $5.00). Then
    // the venue stops taking a cash out request on it. The stop asks, is refused, and does not ask again on every beat: it waits,
    // twice as long each time, and after three refusals the row says the stop is waiting on a price
    const set = await post("/api/shadow/member/rule", { ticker: C1, stakeBack: false, stop: 50 });
    assert.deepEqual([set.status, set.body.rule?.state, set.body.rule?.stop], [200, "watching", { percent: 50, cashCents: 500 }], JSON.stringify(set.body));
    venue.comboShut.add("m-c1");
    firm.end(firm.openOn("m-c1") as string, "cancelled");
    // the Celtics fall, so the picks' prices put the ticket near its level and the firms' amount is wanted
    book("m-bos", "0.08", "0.10");
    const asksOn = () => frames("cash_out").filter((f) => f.market_id === "m-c1").length;
    const beat = async () => {
      const pos = await get("/api/shadow/positions?fresh=1");
      await worker.memberRulesTick();
      return (await get("/api/shadow/positions")).body ?? pos.body;
    };
    const asked0 = asksOn();
    let pos = await beat();
    assert.equal(asksOn(), asked0 + 1, "asked once");
    assert.equal(rowOf(pos, C1).rule.stopWaiting, undefined, "one refusal is not yet worth a word");
    for (let i = 0; i < 4; i++) await beat();
    assert.equal(asksOn(), asked0 + 1, "not asked again inside the wait, whatever the beats");
    await sleep(170);
    pos = await beat();
    assert.equal(asksOn(), asked0 + 2, "asked again when the wait is up");
    await beat();
    assert.equal(asksOn(), asked0 + 2);
    await sleep(320);
    pos = await beat();
    assert.equal(asksOn(), asked0 + 3);
    assert.deepEqual([rowOf(pos, C1).rule.state, rowOf(pos, C1).rule.stopWaiting], ["watching", true], "three in a row: the row says the stop is waiting on a price");
    // the venue prices the ticket again: the next ask is taken, the note goes, and the stop runs on the amount it reads ($4.00)
    venue.comboShut.delete("m-c1");
    firm.cashOutFor = () => "4.00";
    await sleep(620);
    pos = await beat();
    assert.equal(asksOn(), asked0 + 4);
    await beat();
    const c1Rule = new MemberRuleStore(rulesPath).all().find((r) => r.ticker === C1) as Any;
    assert.deepEqual([c1Rule.state, c1Rule.ran?.kind, c1Rule.ran?.cashCents], ["done", "stop", 400], JSON.stringify(c1Rule));
    assert.equal(venue.positions.some((p) => p.market_id === "m-c1"), false, "the ticket left the account");

    // THE RECORD: a rule's events only, never a token
    assert.ok(!/stxapp_|Bearer|refresh/i.test(readFileSync(rulesPath, "utf8")), "never a token");
    assert.ok(ruleLines().some((l) => l.type === "rule_ended" && l.why === "not_filled"));

    // WITH IN PLAY SWITCHED OFF the list and the buy are as they were: before the game only, outside the cutoff
    wire(false);
    ({ get, post } = await connect());
    listed = (await get("/api/shadow/member/games")).body;
    assert.deepEqual((listed.games as Any[]).map((g) => [g.ticker, g.live ?? false]), [[T.BOS, false]]);
    q = await get(quoteUrl(T.OKC, 1000));
    assert.equal(q.body.ok, false, JSON.stringify(q.body));
    void alias;
  } finally {
    worker.server.close();
    venue.close();
  }
});

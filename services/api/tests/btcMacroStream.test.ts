/**
 * Kalshi's order book by stream (src/btcCurve/macro/stream.ts), against a stand-in server that
 * speaks the messages Kalshi documents and checks the handshake's signature the way Kalshi
 * would. No test here reaches Kalshi.
 */

import assert from "node:assert/strict";
import { constants, generateKeyPairSync, verify } from "node:crypto";
import test from "node:test";
// @ts-ignore the repo carries no type declarations for `ws`
import { WebSocketServer } from "ws";
import { STREAM_AHEAD_MS, streamWatchList } from "../src/btcCurve/macro/collector";
import type { MacroReport } from "../src/btcCurve/macro/report";
import { KalshiStream, OrderBook, SIZE_ONLY_EVERY_MS, StreamWriter, streamHeaders, streamKeyFromEnv, streamPublicKey, type StreamEvent, type StreamKey, type StreamLine } from "../src/btcCurve/macro/stream";

const ed = generateKeyPairSync("ed25519");
const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
const pemOf = (k: { export(o: object): string | Buffer }, type: "pkcs8" | "pkcs1"): string => String(k.export({ type, format: "pem" }));
const edKey = streamKeyFromEnv({ KALSHI_API_KEY_ID: "key-1", KALSHI_PRIVATE_KEY_PEM: pemOf(ed.privateKey, "pkcs8") }).key as StreamKey;

const signedBy = (key: StreamKey, headers: Record<string, string | string[] | undefined>): boolean => {
  const text = Buffer.from(`${headers["kalshi-access-timestamp"] ?? headers["KALSHI-ACCESS-TIMESTAMP"]}GET/trade-api/ws/v2`);
  const sig = Buffer.from(String(headers["kalshi-access-signature"] ?? headers["KALSHI-ACCESS-SIGNATURE"]), "base64");
  const pub = streamPublicKey(key);
  return key.kind === "ed25519" ? verify(null, text, pub, sig) : verify("sha256", text, { key: pub, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: constants.RSA_PSS_SALTLEN_DIGEST }, sig);
};

test("the key: Ed25519 or RSA by what the key is, line breaks written as \\n taken, and a key that cannot be used named without being shown", () => {
  assert.deepEqual(streamKeyFromEnv({}), { key: null, problem: null });
  assert.equal(edKey.kind, "ed25519");
  // RSA, as Kalshi hands it out (PKCS#1), pasted into a setting on one line
  const oneLine = pemOf(rsa.privateKey, "pkcs1").trim().replace(/\n/g, "\\n");
  const rsaKey = streamKeyFromEnv({ KALSHI_API_KEY_ID: " key-2 ", KALSHI_PRIVATE_KEY_PEM: oneLine }).key as StreamKey;
  assert.deepEqual([rsaKey.kind, rsaKey.keyId], ["rsa", "key-2"]);
  for (const key of [edKey, rsaKey]) {
    const headers = streamHeaders(key, 1_796_800_000_123);
    assert.deepEqual([headers["KALSHI-ACCESS-KEY"], headers["KALSHI-ACCESS-TIMESTAMP"]], [key.keyId, "1796800000123"]);
    assert.equal(signedBy(key, headers), true, key.kind);
    assert.equal(signedBy(key, { ...headers, "KALSHI-ACCESS-TIMESTAMP": "1796800000124" }), false);
  }
  const half = streamKeyFromEnv({ KALSHI_API_KEY_ID: "key-1" });
  assert.deepEqual([half.key, half.problem], [null, "KALSHI_PRIVATE_KEY_PEM is not set: the stream needs both and stays off"]);
  const bad = streamKeyFromEnv({ KALSHI_API_KEY_ID: "key-1", KALSHI_PRIVATE_KEY_PEM: "-----BEGIN PRIVATE KEY-----\nc2VjcmV0\n-----END PRIVATE KEY-----" });
  assert.equal(bad.key, null);
  assert.ok(bad.problem && !bad.problem.includes("c2VjcmV0"));
  const ec = streamKeyFromEnv({ KALSHI_API_KEY_ID: "key-1", KALSHI_PRIVATE_KEY_PEM: pemOf(generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey, "pkcs8") });
  assert.match(ec.problem ?? "", /Kalshi takes Ed25519 or RSA/);
});

test("a book: bids for Yes and bids for No, and the offer for Yes is a dollar less the best bid for No", () => {
  const book = new OrderBook();
  assert.deepEqual(book.top(), { bidCents: 0, bidQty: 0, askCents: 100, askQty: 0 });
  book.snapshot(
    [
      ["0.4000", "300.00"],
      ["0.4100", "120.50"],
    ],
    [
      ["0.5500", "80.00"],
      ["0.5700", "40.00"],
    ],
  );
  assert.deepEqual(book.top(), { bidCents: 41, bidQty: 120.5, askCents: 43, askQty: 40 });
  // every offer for Yes, best first: each bid for No is one, a dollar less its price
  assert.deepEqual([book.asks(), book.asks(1), book.asks(0)], [[{ askCents: 43, qty: 40 }, { askCents: 45, qty: 80 }], [{ askCents: 43, qty: 40 }], []]);
  book.delta("no", 57, -40);
  assert.deepEqual(book.top(), { bidCents: 41, bidQty: 120.5, askCents: 45, askQty: 80 });
  book.delta("yes", 42.5, 10);
  assert.deepEqual(book.top(), { bidCents: 42.5, bidQty: 10, askCents: 45, askQty: 80 });
  book.snapshot(undefined, undefined);
  assert.deepEqual(book.top(), { bidCents: 0, bidQty: 0, askCents: 100, askQty: 0 });
  assert.deepEqual(book.asks(), []);
});

interface Stand {
  url: string;
  /** every command the client sent, in order */
  got: Array<Record<string, any>>;
  sockets: any[];
  refuse: number | null;
  handshakes: Array<Record<string, string>>;
  close(): Promise<void>;
}

/** A server that answers subscribe with the next subscription id and remembers what it was sent. */
async function standIn(): Promise<Stand> {
  const stand: Stand = { url: "", got: [], sockets: [], refuse: null, handshakes: [], close: async () => undefined };
  const wss = new WebSocketServer({
    port: 0,
    host: "127.0.0.1",
    verifyClient: (info: { req: { headers: Record<string, string> } }, done: (ok: boolean, code?: number) => void) => {
      stand.handshakes.push(info.req.headers);
      if (stand.refuse) return done(false, stand.refuse);
      done(signedBy(edKey, info.req.headers) && info.req.headers["kalshi-access-key"] === "key-1", 401);
    },
  });
  await new Promise<void>((r) => wss.on("listening", () => r()));
  stand.url = `ws://127.0.0.1:${(wss.address() as { port: number }).port}/trade-api/ws/v2`;
  let sid = 0;
  wss.on("connection", (ws: any) => {
    stand.sockets.push(ws);
    ws.on("message", (raw: Buffer) => {
      const m = JSON.parse(String(raw));
      stand.got.push(m);
      if (m.cmd === "subscribe") {
        sid += 1;
        ws.send(JSON.stringify({ id: m.id, type: "subscribed", msg: { channel: m.params.channels[0], sid } }));
      }
    });
  });
  stand.close = () =>
    new Promise<void>((r) => {
      for (const ws of stand.sockets) ws.terminate();
      wss.close(() => r());
    });
  return stand;
}

const until = async (what: string, ok: () => boolean, ms = 3000): Promise<void> => {
  const t0 = Date.now();
  while (!ok()) {
    if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
};

test("the stream: signs in, subscribes each channel once, keeps the books, adds and drops contracts, and opens again when a message is missed", async () => {
  const stand = await standIn();
  const events: StreamEvent[] = [];
  const logs: string[] = [];
  const stream = new KalshiStream({ key: edKey, url: stand.url, onEvent: (e) => events.push(e), log: (l) => logs.push(l), backoffMs: [20] });
  try {
    const A = "KXINXU-26DEC09H1600-T7249.99";
    const B = "KXINXU-26DEC09H1600-T7254.99";
    const C = "KXNASDAQ100U-26DEC09H1600-T26699.99";
    stream.watch([A, B]);
    await until("both subscriptions", () => stand.got.length === 2 && stream.connected);
    assert.equal(stand.handshakes[0]["kalshi-access-key"], "key-1");
    assert.deepEqual(
      stand.got.map((m) => [m.cmd, m.params.channels, m.params.market_tickers]),
      [
        ["subscribe", ["orderbook_delta"], [A, B]],
        ["subscribe", ["trade"], [A, B]],
      ],
    );
    assert.equal(events[0].type, "open");
    const ws = stand.sockets[0];
    const say = (m: object): void => ws.send(JSON.stringify(m));
    say({ type: "orderbook_snapshot", sid: 1, seq: 1, msg: { market_ticker: A, yes_dollars_fp: [["0.4100", "120.00"]], no_dollars_fp: [["0.5700", "40.00"]] } });
    say({ type: "orderbook_delta", sid: 1, seq: 2, sending_ts_ms: 1_796_800_000_512, msg: { market_ticker: A, price_dollars: "0.4200", delta_fp: "25.00", side: "yes", ts_ms: 1_796_800_000_500 } });
    // a change behind the best prices is not a change of the best bid and offer
    say({ type: "orderbook_delta", sid: 1, seq: 3, msg: { market_ticker: A, price_dollars: "0.3000", delta_fp: "500.00", side: "yes", ts_ms: 1_796_800_000_600 } });
    say({ type: "trade", sid: 2, seq: 1, msg: { market_ticker: A, yes_price_dollars: "0.4300", no_price_dollars: "0.5700", count_fp: "12.00", taker_side: "yes", ts_ms: 1_796_800_000_700 } });
    await until("the trade", () => events.some((e) => e.type === "trade"));
    assert.deepEqual(events.slice(1), [
      // a snapshot with no time of Kalshi's: this machine's clock, and no venue time beside it
      { type: "top", atMs: events[1].atMs, venueMs: 0, ticker: A, top: { bidCents: 41, bidQty: 120, askCents: 43, askQty: 40 } },
      // the change's own time, not the later time the message was sent
      { type: "top", atMs: 1_796_800_000_500, venueMs: 1_796_800_000_500, ticker: A, top: { bidCents: 42, bidQty: 25, askCents: 43, askQty: 40 } },
      { type: "trade", atMs: 1_796_800_000_700, ticker: A, yesCents: 43, qty: 12, taker: "yes" },
    ]);

    // the watch list moves on: one contract added and one dropped, on the subscriptions already held
    stream.watch([A, C]);
    await until("the four updates", () => stand.got.length === 6);
    assert.deepEqual(
      stand.got.slice(2).map((m) => [m.cmd, m.params.sids, m.params.action, m.params.market_tickers]),
      [
        ["update_subscription", [1], "add_markets", [C]],
        ["update_subscription", [1], "delete_markets", [B]],
        ["update_subscription", [2], "add_markets", [C]],
        ["update_subscription", [2], "delete_markets", [B]],
      ],
    );
    // nothing it sends is anything but a subscription to public data
    assert.ok(stand.got.every((m) => ["subscribe", "update_subscription"].includes(m.cmd) && m.params.channels?.every((c: string) => ["orderbook_delta", "trade"].includes(c)) !== false));

    // message 5 arrives where 4 was due: the book is not trusted, the hole is said, and the connection is opened again
    say({ type: "orderbook_delta", sid: 1, seq: 5, msg: { market_ticker: A, price_dollars: "0.4200", delta_fp: "-25.00", side: "yes" } });
    await until("a second connection", () => stand.sockets.length === 2 && stand.got.length === 8 && stream.connected);
    assert.deepEqual([stream.counts.holes, stream.counts.connects], [1, 2]);
    assert.ok(events.some((e) => e.type === "hole" && e.why === "a message was missed"));
    assert.match(logs.join("\n"), /message 4 of a subscription was missed \(5 came\)/);
    assert.deepEqual(stand.got.slice(6).map((m) => [m.cmd, m.params.market_tickers]), [
      ["subscribe", [A, C]],
      ["subscribe", [A, C]],
    ]);
    // the new connection numbers its messages from the start, and the old book is gone
    stand.sockets[1].send(JSON.stringify({ type: "orderbook_snapshot", sid: 3, seq: 1, msg: { market_ticker: A, yes_dollars_fp: [["0.4000", "10.00"]] } }));
    await until("the fresh book", () => events.filter((e) => e.type === "top").length === 3);
    assert.deepEqual((events[events.length - 1] as Extract<StreamEvent, { type: "top" }>).top, { bidCents: 40, bidQty: 10, askCents: 100, askQty: 0 });

    // nothing left to watch: the connection is closed, not left open
    stream.watch([]);
    await until("the close", () => !stream.connected);
    assert.equal(stream.watching, 0);
  } finally {
    stream.stop();
    await stand.close();
  }
});

test("the stream: a refused key is said in words and not retried in a loop, and silence is taken for a dead connection", async () => {
  const stand = await standIn();
  const logs: string[] = [];
  stand.refuse = 401;
  const refused = new KalshiStream({ key: edKey, url: stand.url, onEvent: () => undefined, log: (l) => logs.push(l), backoffMs: [10] });
  refused.watch(["KXINXU-26DEC09H1600-T7249.99"]);
  await until("the refusal", () => refused.counts.refused === 1);
  await new Promise((r) => setTimeout(r, 120));
  assert.deepEqual([refused.counts.refused, refused.connected, stand.handshakes.length], [1, false, 1], "one try, then a long wait");
  assert.equal(refused.lastError, "Kalshi refused the key (401): check the key id, the private key, and this machine's clock");
  refused.stop();

  stand.refuse = null;
  const events: StreamEvent[] = [];
  const quiet = new KalshiStream({ key: edKey, url: stand.url, onEvent: (e) => events.push(e), log: () => undefined, backoffMs: [10], silenceMs: 150 });
  try {
    quiet.watch(["KXINXU-26DEC09H1600-T7249.99"]);
    await until("a reconnect after silence", () => quiet.counts.connects >= 2);
    assert.ok(events.some((e) => e.type === "hole" && /nothing heard from Kalshi/.test(e.why)));
  } finally {
    quiet.stop();
    await stand.close();
  }
});

test("what is written: a price change at once, sizes alone once a second for each contract, holes and trades as they come", () => {
  const lines: StreamLine[] = [];
  const w = new StreamWriter((_at, line) => lines.push(line));
  const T = "KXINXU-26DEC09H1600-T7249.99";
  const top = (bidQty: number, bid = 41): StreamEvent => ({ type: "top", atMs: 0, ticker: T, top: { bidCents: bid, bidQty, askCents: 43, askQty: 40 } });
  const at = (e: StreamEvent, atMs: number): StreamEvent => ({ ...e, atMs });
  w.take({ type: "open", atMs: 1000 });
  w.take(at(top(100), 1000));
  w.take(at(top(100), 1100)); // nothing changed
  w.take(at(top(90), 1200)); // size alone, inside the second: held
  w.take(at(top(80), 1300)); // and again: the newer one is the one held
  w.take(at(top(80, 42), 1400)); // the price moved: written at once, and what was held is dropped
  w.take(at(top(70, 42), 1500));
  w.flush(1900); // not a second yet
  assert.equal(lines.length, 3);
  w.flush(1400 + SIZE_ONLY_EVERY_MS);
  w.take({ type: "trade", atMs: 2500, ticker: T, yesCents: 43, qty: 5, taker: "no" });
  w.take({ type: "hole", atMs: 2600, why: "Kalshi closed the connection" });
  w.take(at(top(70, 42), 2700)); // after a hole nothing is known: the same book is written again
  w.price(2800, "sp500", 7251.25, 2795);
  assert.deepEqual(lines, [
    ["o", 1000],
    ["b", 1000, T, 41, 100, 43, 40],
    ["b", 1400, T, 42, 80, 43, 40],
    ["b", 1500, T, 42, 70, 43, 40],
    ["t", 2500, T, 43, 5, "no"],
    ["h", 2600, "Kalshi closed the connection"],
    ["b", 2700, T, 42, 70, 43, 40],
    ["p", 2800, "sp500", 7251.25, 2795],
  ]);
  assert.equal(w.lines, 8);
});

test("what is watched: the rows around the money of the S&P and Nasdaq ladders settling in 15 minutes or on the hour, from 75 minutes out", () => {
  const now = Date.parse("2026-12-09T20:00:00Z");
  const rows = (event: string, n: number) => Array.from({ length: n }, (_, i) => ({ ticker: `${event}-T${7200 + 5 * i}`, kind: "above", lower: 7200 + 5 * i, bidCents: 40, askCents: 42, bidQty: 1, askQty: 1, buy: null, sell: null }));
  const ladder = (event: string, tenor: string, leftMs: number, n = 30) => ({ event, tenor, settlesAt: new Date(now + leftMs).toISOString(), forward: 7275, rows: rows(event, n) });
  const report = {
    assets: [
      { id: "sp500", ladders: [ladder("KXINXU-26DEC09H1600", "hourly", 3_600_000), ladder("KXINX15M-26DEC091515", "fifteen", 900_000, 1), ladder("KXINX-26DEC09H1600", "daily", 3_600_000), ladder("KXINXU-26DEC10H1000", "hourly", 18 * 3_600_000)] },
      { id: "nasdaq100", ladders: [ladder("KXNASDAQ100U-26DEC09H1600", "hourly", STREAM_AHEAD_MS), ladder("KXNASDAQ100U-26DEC09H1700", "hourly", STREAM_AHEAD_MS + 1)] },
      { id: "gold", ladders: [ladder("KXGOLDH-26DEC09H1600", "hourly", 3_600_000)] },
    ],
  } as unknown as MacroReport;
  const list = streamWatchList(report, now, 2);
  assert.deepEqual(
    [...new Set(list.map((t) => t.slice(0, t.lastIndexOf("-"))))],
    ["KXINXU-26DEC09H1600", "KXINX15M-26DEC091515", "KXNASDAQ100U-26DEC09H1600"],
  );
  // two rows either side of the row nearest the money, and the one contract of a 15 minute ladder
  assert.deepEqual(list.filter((t) => t.startsWith("KXINXU-")), [7265, 7270, 7275, 7280, 7285].map((k) => `KXINXU-26DEC09H1600-T${k}`));
  assert.equal(list.length, 5 + 1 + 5);
});

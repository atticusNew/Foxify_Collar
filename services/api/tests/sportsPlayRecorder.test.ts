/**
 * The play record kept alone: the copy of each finished game sent to a bucket (the signature,
 * the settings, what "held" means, and the rule that a file leaves the disk only once the
 * bucket holds it), the keeper that runs the recorder with nothing beside it, what its
 * service answers and to whom, and a late game read on after the board has stopped listing it.
 *
 * No test here reaches a venue or a storage provider. The bucket is a stand-in server on this
 * machine that checks each request's signature the way a store does: against the headers that
 * were really sent.
 */

import assert from "node:assert/strict";
import test, { after } from "node:test";
import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, utimesSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { gzipSync } from "node:zlib";
import type { BookTick, PriceSource } from "../src/sportsVenues/bookWatch";
import { ARCHIVE_CHECK_OBJECT, ARCHIVE_MANIFEST, ARCHIVE_RETRY_MIN_MS, PlayArchive, archiveFromEnv, archiveObjectOf, s3Encode, signV4, type ArchiveTarget } from "../src/sportsVenues/playArchive";
import { BoardThread, type BoardAnswer } from "../src/sportsVenues/boardThread";
import { KEEPER_AHEAD_MARGIN_MS, KEEPER_HORIZON_MS, KEEPER_KEY_MIN, KEEPER_STALL_MS, PlayKeeper, keeperHorizonsOf, playKeeperConfig, playKeeperRoute, type BoardReader, type ReplayReader } from "../src/sportsVenues/playKeeper";
import { PlayThread } from "../src/sportsVenues/playThread";
import { PlayWork } from "../src/sportsVenues/playWork";
import { PLAY_CLOSED_AFTER_MS, listPlayFiles, parsePlay } from "../src/sportsVenues/playRecord";
import { PLAY_AFTER_FINAL_MS, PLAY_AFTER_MS, PLAY_LEAD_MS, PLAY_STALL_POLLED_MS, PlayRecorder } from "../src/sportsVenues/playRecorder";
import { playContractsOf } from "../src/sportsVenues/playService";
import type { PlaySink, PlaySource } from "../src/sportsVenues/playSources";
import { POLY_US_MARKET_TTL_MS, POLY_US_MISSING_TTL_MS, etDate, readKalshiGames, readPolyUsListings, type PolyUsMarkets } from "../src/sportsVenues/readers";
import type { Game, SideQuote, Venue, VenueListing } from "../src/sportsVenues/types";

const T0 = Date.parse("2026-12-11T03:00:00Z");
const KEY = "nba:DEN:GSW:2026-12-10";
const EVENT = "NBA-00002-261210-M";
const PAIR = { away: "NBAWIN-DEN", home: "NBAWIN-GSW" };
const KEEPER_KEY = "a-recorder-key-0123456789";
const tmp = (name: string): string => mkdtempSync(join(tmpdir(), `sv-keeper-${name}-`));
const none: SideQuote = { bidCents: 0, askCents: 0, bidQty: 0, askQty: 0 };
const listing = (venue: Venue, id: string): VenueListing => ({ venue, id, away: none, home: none, feeTheta: 0.07, awayName: "Nuggets", homeName: "Warriors" });
const gameAt = (startMs: number, key = KEY, venues: Venue[] = ["kalshi", "novig", "cryptocom"]): Game => ({
  key,
  league: "nba",
  awayCode: key.split(":")[1],
  homeCode: key.split(":")[2],
  awayName: "Denver Nuggets",
  homeName: "Golden State Warriors",
  startsAt: new Date(startMs).toISOString(),
  startSource: "venue",
  listings: venues.map((v) => listing(v, v === "cryptocom" ? EVENT : `${v}-1`)),
});
const sha256 = (data: Buffer | string): string => createHash("sha256").update(data).digest("hex");

function handSource(what: Venue | "scores" = "novig"): PlaySource & { games: string[]; sink: PlaySink | null; stopped: boolean } {
  const self = {
    what,
    games: [] as string[],
    sink: null as PlaySink | null,
    stopped: false,
    watch(games: Game[]) {
      self.games = games.map((g) => g.key);
    },
    start(sink: PlaySink) {
      self.sink = sink;
    },
    stop() {
      self.stopped = true;
    },
    health: () => ({ feed: "by hand" }),
  };
  return self;
}

function handFeed(): PriceSource & { watched: string[]; tick: (t: BookTick) => void; started: boolean } {
  const self = {
    name: "by hand",
    watched: [] as string[],
    started: false,
    tick: (_t: BookTick) => {},
    start(onTick: (t: BookTick) => void) {
      self.tick = onTick;
      self.started = true;
    },
    stop() {
      self.started = false;
    },
    watch(symbols: Iterable<string>) {
      self.watched = [...symbols].sort();
    },
    health: () => ({ feed: "by hand", contracts: self.watched.length }),
  };
  return self;
}

// ── the bucket's stand-in ─────────────────────────────────────────────────────

const CRED = { accessKeyId: "AKIDSTANDIN", secretAccessKey: "stand-in-secret-not-a-real-one", region: "auto" };

interface Bucket {
  target: ArchiveTarget;
  objects: Map<string, { body: Buffer; meta: string }>;
  calls: string[];
  /** the next PUTs answered with this status */
  failPuts: { left: number; status: number };
  /** keep one byte less than was sent, as a store that lost the end of a body would */
  truncate: boolean;
  /** what each request asked to be answered in (accept-encoding), in order */
  encodings: string[];
  /** say no size even to a request that asked for the object as it is stored */
  noLength: boolean;
  close: () => Promise<void>;
}

/** A bucket on this machine. Every request must carry a signature that is right for the headers it really came with. */
async function bucket(): Promise<Bucket> {
  const b = { objects: new Map(), calls: [], failPuts: { left: 0, status: 500 }, truncate: false, encodings: [], noLength: false } as unknown as Bucket;
  const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks);
      const path = (req.url ?? "").split("?")[0];
      b.calls.push(`${req.method} ${path}`);
      const auth = String(req.headers.authorization ?? "");
      const signed = /SignedHeaders=([^,]+)/.exec(auth)?.[1].split(";") ?? [];
      const encoding = String(req.headers["accept-encoding"] ?? "");
      b.encodings.push(encoding);
      // a proxy on the way may rewrite how the answer is to be encoded: a signature over it would then be refused
      if (signed.includes("accept-encoding")) return void (res.writeHead(403, { "content-type": "text/plain" }), res.end("SignatureDoesNotMatch"));
      const amzDate = String(req.headers["x-amz-date"] ?? "");
      const payloadHash = String(req.headers["x-amz-content-sha256"] ?? "");
      const headers = Object.fromEntries(signed.map((h) => [h, String(req.headers[h] ?? "")]));
      const want = signV4({ method: req.method ?? "", path, headers, payloadHash }, CRED, amzDate);
      const refuse = (status: number, why: string): void => {
        res.writeHead(status, { "content-type": "text/plain" });
        res.end(why);
      };
      if (!signed.includes("host") || !signed.includes("x-amz-content-sha256") || !signed.includes("x-amz-date") || auth !== want) return refuse(403, "SignatureDoesNotMatch");
      if (payloadHash !== sha256(body)) return refuse(400, "XAmzContentSHA256Mismatch");
      if (!path.startsWith("/games-bucket/")) return refuse(404, "NoSuchBucket");
      const name = decodeURIComponent(path.slice("/games-bucket/".length));
      if (req.method === "PUT") {
        if (b.failPuts.left > 0) {
          b.failPuts.left -= 1;
          return refuse(b.failPuts.status, "no");
        }
        b.objects.set(name, { body: b.truncate ? body.subarray(0, body.length - 1) : body, meta: String(req.headers["x-amz-meta-sha256"] ?? "") });
        res.writeHead(200);
        return res.end();
      }
      if (req.method === "HEAD") {
        const o = b.objects.get(name);
        if (!o) {
          res.writeHead(404);
          return res.end();
        }
        // as Cloudflare's edge answers for R2: to a client that takes gzip, as if compressed on the way, and a
        // HEAD so answered says no size. Only one that asks for the object as it is stored is told it
        if (b.noLength || encoding !== "identity") res.writeHead(200, { "content-encoding": "gzip", "x-amz-meta-sha256": o.meta });
        else res.writeHead(200, { "content-length": String(o.body.length), "x-amz-meta-sha256": o.meta });
        return res.end();
      }
      refuse(405, "no");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  // one object, so a test that sets failPuts or truncate sets what the server reads
  return Object.assign(b, {
    target: { endpoint: `http://127.0.0.1:${port}`, bucket: "games-bucket", prefix: "play", ...CRED },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  });
}

const LINES = `${JSON.stringify({ k: "g", v: 1, key: KEY })}\n${JSON.stringify(["q", "k", "a", T0, 0, 4900, 100, 5100, 100])}\n`;
/** A finished game's file as the hourly pass leaves it, last written `ageMs` ago. */
function gzGame(dir: string, name: string, nowMs: number, ageMs: number, text = LINES): string {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${name}.play.jsonl.gz`);
  writeFileSync(path, gzipSync(text));
  utimesSync(path, (nowMs - ageMs) / 1000, (nowMs - ageMs) / 1000);
  return path;
}

// ── the signature ─────────────────────────────────────────────────────────────

test("the archive's signature is AWS Signature Version 4: Amazon's own published examples come out to the letter", () => {
  // "Signature Calculations for the Authorization Header: Transferring Payload in a Single Chunk", Amazon S3 API Reference
  const cred = { accessKeyId: "AKIAIOSFODNN7EXAMPLE", secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY", region: "us-east-1" };
  const at = "20130524T000000Z";
  const scope = "Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request";
  const empty = sha256("");
  assert.equal(empty, "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  // GET Object, with a Range header
  assert.equal(
    signV4({ method: "GET", path: "/test.txt", headers: { Host: "examplebucket.s3.amazonaws.com", Range: "bytes=0-9", "x-amz-content-sha256": empty, "x-amz-date": at }, payloadHash: empty }, cred, at),
    `AWS4-HMAC-SHA256 ${scope},SignedHeaders=host;range;x-amz-content-sha256;x-amz-date,Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41`,
  );
  // PUT Object: a body, a name that needs encoding, headers given in another order and case
  const body = sha256("Welcome to Amazon S3.");
  assert.equal(body, "44ce7dd67c959e0d3524ffac1771dfbba87d2b6b4b4e99e42034a8b803f8b072");
  assert.equal(s3Encode("test$file.text"), "test%24file.text");
  assert.equal(
    signV4({ method: "PUT", path: `/${s3Encode("test$file.text")}`, headers: { "x-amz-storage-class": "REDUCED_REDUNDANCY", Host: "examplebucket.s3.amazonaws.com", Date: "Fri, 24 May 2013 00:00:00 GMT", "X-Amz-Date": at, "x-amz-content-sha256": body }, payloadHash: body }, cred, at),
    `AWS4-HMAC-SHA256 ${scope},SignedHeaders=date;host;x-amz-content-sha256;x-amz-date;x-amz-storage-class,Signature=98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd`,
  );
  // GET Bucket Lifecycle: a query
  assert.equal(
    signV4({ method: "GET", path: "/", query: "lifecycle=", headers: { Host: "examplebucket.s3.amazonaws.com", "x-amz-content-sha256": empty, "x-amz-date": at }, payloadHash: empty }, cred, at),
    `AWS4-HMAC-SHA256 ${scope},SignedHeaders=host;x-amz-content-sha256;x-amz-date,Signature=fea454ca298b7da1c68078a5d1bdbfbbe0d65c699e0f91ac7a200a0136783543`,
  );
  // what a name may hold, as the signature wants it
  assert.equal(s3Encode("a b(1)!*'~-_.x"), "a%20b%281%29%21%2A%27~-_.x");
});

test("the archive's settings: off with nothing set, off with the reason when half set, and never to an address that is not https", () => {
  assert.deepEqual(archiveFromEnv({}), { target: null, problem: null });
  const full = { PLAY_ARCHIVE_ENDPOINT: "https://abc123.r2.cloudflarestorage.com/", PLAY_ARCHIVE_BUCKET: "atticus-play", PLAY_ARCHIVE_ACCESS_KEY_ID: " id ", PLAY_ARCHIVE_SECRET_ACCESS_KEY: "secret" };
  assert.deepEqual(archiveFromEnv(full), { target: { endpoint: "https://abc123.r2.cloudflarestorage.com", bucket: "atticus-play", region: "auto", accessKeyId: "id", secretAccessKey: "secret", prefix: "play" }, problem: null });
  const s3 = archiveFromEnv({ ...full, PLAY_ARCHIVE_ENDPOINT: "https://s3.us-east-1.amazonaws.com", PLAY_ARCHIVE_REGION: "us-east-1", PLAY_ARCHIVE_PREFIX: "/games/in-play/" }).target!;
  assert.deepEqual([s3.region, s3.prefix], ["us-east-1", "games/in-play"]);
  const off = (env: NodeJS.ProcessEnv, why: RegExp): void => {
    const r = archiveFromEnv(env);
    assert.equal(r.target, null);
    assert.match(String(r.problem), why);
    // the reason never carries a secret
    assert.doesNotMatch(String(r.problem), /secret/);
  };
  off({ ...full, PLAY_ARCHIVE_SECRET_ACCESS_KEY: "" }, /PLAY_ARCHIVE_SECRET_ACCESS_KEY is not set/);
  off({ PLAY_ARCHIVE_BUCKET: "atticus-play" }, /PLAY_ARCHIVE_ENDPOINT and PLAY_ARCHIVE_ACCESS_KEY_ID and PLAY_ARCHIVE_SECRET_ACCESS_KEY are not set/);
  off({ ...full, PLAY_ARCHIVE_ENDPOINT: "http://abc123.r2.cloudflarestorage.com" }, /must start with https/);
  off({ ...full, PLAY_ARCHIVE_ENDPOINT: "https://abc123.r2.cloudflarestorage.com/atticus-play" }, /address alone/);
  off({ ...full, PLAY_ARCHIVE_ENDPOINT: "not an address" }, /not an address/);
  off({ ...full, PLAY_ARCHIVE_BUCKET: "Has Spaces" }, /not a bucket name/);
  off({ ...full, PLAY_ARCHIVE_PREFIX: "a b" }, /PLAY_ARCHIVE_PREFIX/);
  // a store on this machine may be plain http
  assert.equal(archiveFromEnv({ ...full, PLAY_ARCHIVE_ENDPOINT: "http://127.0.0.1:9000" }).target?.endpoint, "http://127.0.0.1:9000");
  assert.equal(archiveObjectOf("play", { name: "nba_DEN_GSW_2026-12-10", path: "/var/data/play/nba_DEN_GSW_2026-12-10.play.jsonl.gz" }), "play/2026-12-10/nba_DEN_GSW_2026-12-10.play.jsonl.gz");
});

// ── the archive ───────────────────────────────────────────────────────────────

test("the archive: a finished game is sent once and counted as held only when the bucket says it holds those bytes; a game still being written is left; a refusal waits and tries again", async (t) => {
  const b = await bucket();
  t.after(() => b.close());
  const dir = tmp("archive");
  let now = T0;
  const logs: string[] = [];
  const archive = new PlayArchive(b.target, dir, { now: () => now, log: (l) => logs.push(l) });
  const path = gzGame(dir, "nba_DEN_GSW_2026-12-10", now, 60_000);
  writeFileSync(join(dir, "nba_HOU_LAC_2026-12-10.play.jsonl"), LINES);
  const files = (): ReturnType<typeof listPlayFiles> => listPlayFiles(dir);
  const done = files().find((f) => f.gz)!;
  assert.equal(archive.holds(done), false);
  assert.deepEqual(archive.health(files()), { to: `${new URL(b.target.endpoint).host}/games-bucket/play`, check: "not made yet", held: 0, waiting: 1, sentThisRun: 0, failedThisRun: 0, lastLandedAt: null });

  // asked first (it is not there), sent, asked again
  assert.deepEqual(await archive.pass(files()), { sent: 1, found: 0, failed: 0 });
  const object = "play/2026-12-10/nba_DEN_GSW_2026-12-10.play.jsonl.gz";
  assert.deepEqual(b.calls, [`HEAD /games-bucket/${object}`, `PUT /games-bucket/${object}`, `HEAD /games-bucket/${object}`]);
  const bytes = readFileSync(path);
  assert.deepEqual([b.objects.size, b.objects.get(object)!.body.equals(bytes), b.objects.get(object)!.meta], [1, true, sha256(bytes)]);
  assert.equal(archive.holds(done), true);
  const manifest = JSON.parse(readFileSync(join(dir, ARCHIVE_MANIFEST), "utf8")) as { files: Record<string, unknown> };
  assert.deepEqual(manifest.files, { "nba_DEN_GSW_2026-12-10": { object, bytes: bytes.length, sha256: sha256(bytes), at: new Date(T0).toISOString() } });
  // the manifest is not a game
  assert.deepEqual(files().map((f) => f.name).sort(), ["nba_DEN_GSW_2026-12-10", "nba_HOU_LAC_2026-12-10"]);
  // nothing more to send: not a request
  assert.deepEqual(await archive.pass(files()), { sent: 0, found: 0, failed: 0 });
  assert.equal(b.calls.length, 3);
  assert.deepEqual([archive.health(files()).held, archive.health(files()).waiting, archive.health(files()).lastLandedAt], [1, 0, new Date(T0).toISOString()]);

  // the store refuses: the game is not held, the next try waits a minute, then two
  const second = gzGame(dir, "nhl_WSH_SEA_2026-12-10", now, 30_000);
  b.failPuts = { left: 2, status: 503 };
  assert.deepEqual(await archive.pass(files()), { sent: 0, found: 0, failed: 1 });
  const waiting = files().find((f) => f.name === "nhl_WSH_SEA_2026-12-10")!;
  assert.equal(archive.holds(waiting), false);
  const h = archive.health(files()) as { lastError: string; nextTryAt: string; waiting: number; failedThisRun: number };
  assert.match(h.lastError, /nhl_WSH_SEA_2026-12-10: PUT answered 503/);
  assert.deepEqual([h.waiting, h.failedThisRun, h.nextTryAt], [1, 1, new Date(T0 + ARCHIVE_RETRY_MIN_MS).toISOString()]);
  const before = b.calls.length;
  now += ARCHIVE_RETRY_MIN_MS - 1;
  assert.deepEqual(await archive.pass(files()), { sent: 0, found: 0, failed: 0 });
  assert.equal(b.calls.length, before, "not asked before its time");
  now += 1;
  assert.deepEqual(await archive.pass(files()), { sent: 0, found: 0, failed: 1 });
  assert.equal(archive.health(files()).nextTryAt, new Date(now + 2 * ARCHIVE_RETRY_MIN_MS).toISOString());
  now += 2 * ARCHIVE_RETRY_MIN_MS;
  assert.deepEqual(await archive.pass(files()), { sent: 1, found: 0, failed: 0 });
  assert.equal(archive.holds(waiting), true);
  assert.equal(archive.health(files()).lastError, undefined);
  assert.equal(b.objects.get("play/2026-12-10/nhl_WSH_SEA_2026-12-10.play.jsonl.gz")!.body.equals(readFileSync(second)), true);

  // a store that kept less than was sent: the PUT was a 200 and the game is still not held
  gzGame(dir, "nhl_STL_UTA_2026-12-10", now, 10_000);
  b.truncate = true;
  assert.deepEqual(await archive.pass(files()), { sent: 0, found: 0, failed: 1 });
  assert.match(String(archive.health(files()).lastError), /after the PUT the bucket holds \d+ bytes, not the \d+ sent/);
  assert.equal(archive.holds(files().find((f) => f.name === "nhl_STL_UTA_2026-12-10")!), false);
  b.truncate = false;
  now += ARCHIVE_RETRY_MIN_MS;
  assert.deepEqual(await archive.pass(files()), { sent: 1, found: 0, failed: 0 });

  // a wrong secret is a 403, said in words, and never the secret itself
  const wrong = new PlayArchive({ ...b.target, secretAccessKey: "another-secret-entirely" }, tmp("archive-wrong"), { now: () => now, log: (l) => logs.push(l) });
  const elsewhere = tmp("archive-elsewhere");
  gzGame(elsewhere, "nba_UTA_LAL_2026-12-10", now, 10_000);
  assert.deepEqual(await wrong.pass(listPlayFiles(elsewhere)), { sent: 0, found: 0, failed: 1 });
  assert.match(String(wrong.health().lastError), /HEAD answered 403/);
  assert.doesNotMatch(JSON.stringify([wrong.health(), archive.health(files()), logs]), /another-secret-entirely|stand-in-secret/);
});

test("the archive after a lost disk: a game the bucket already holds is found there and not sent again, and one that changed is sent in its place", async (t) => {
  const b = await bucket();
  t.after(() => b.close());
  const first = tmp("archive-first");
  const now = T0;
  gzGame(first, "nba_DEN_GSW_2026-12-10", now, 60_000);
  assert.deepEqual(await new PlayArchive(b.target, first, { now: () => now, log: () => {} }).pass(listPlayFiles(first)), { sent: 1, found: 0, failed: 0 });
  // the same files on a new disk, with no manifest
  const again = tmp("archive-again");
  gzGame(again, "nba_DEN_GSW_2026-12-10", now, 60_000);
  const fresh = new PlayArchive(b.target, again, { now: () => now, log: () => {} });
  b.calls.length = 0;
  assert.deepEqual(await fresh.pass(listPlayFiles(again)), { sent: 0, found: 1, failed: 0 });
  assert.deepEqual(b.calls.map((c) => c.split(" ")[0]), ["HEAD"]);
  assert.equal(fresh.holds(listPlayFiles(again)[0]), true);
  // the file is written again with more in it: what the bucket holds is no longer this file
  gzGame(again, "nba_DEN_GSW_2026-12-10", now, 1_000, `${LINES}${JSON.stringify(["q", "k", "a", T0 + 1000, 0, 5000, 100, 5200, 100])}\n`);
  assert.equal(fresh.holds(listPlayFiles(again)[0]), false);
  assert.deepEqual(await fresh.pass(listPlayFiles(again)), { sent: 1, found: 0, failed: 0 });
  assert.equal(b.objects.get("play/2026-12-10/nba_DEN_GSW_2026-12-10.play.jsonl.gz")!.body.equals(readFileSync(join(again, "nba_DEN_GSW_2026-12-10.play.jsonl.gz"))), true);
  // a manifest that cannot be read holds nothing, and says so once
  writeFileSync(join(again, ARCHIVE_MANIFEST), "{not json");
  const logs: string[] = [];
  const broken = new PlayArchive(b.target, again, { now: () => now, log: (l) => logs.push(l) });
  assert.equal(broken.holds(listPlayFiles(again)[0]), false);
  assert.match(logs.join("\n"), /manifest could not be read/);
  assert.deepEqual(await broken.pass(listPlayFiles(again)), { sent: 0, found: 1, failed: 0 });
});

test("the hourly pass with an archive: a finished game is gzipped and sent, and a file past its days leaves the disk only once the bucket holds it", async (t) => {
  const b = await bucket();
  t.after(() => b.close());
  const dir = tmp("pass");
  // the gzip step stamps its file with this machine's clock, so this test runs on it
  const now = Date.now();
  const logs: string[] = [];
  const rec = new PlayRecorder({ dir, log: (l) => logs.push(l), now: () => now, sources: [handSource()], archive: b.target });
  // an old game, gzipped, never sent; and a game that ended two hours ago, still plain
  gzGame(dir, "nba_OLD_OLD_2026-12-01", now, 15 * 86_400_000);
  const plain = join(dir, "nba_DEN_GSW_2026-12-29.play.jsonl");
  writeFileSync(plain, LINES);
  utimesSync(plain, (now - 2 * PLAY_CLOSED_AFTER_MS) / 1000, (now - 2 * PLAY_CLOSED_AFTER_MS) / 1000);

  // the store is down: the test of the bucket fails, the old game stays, past its days, and the pass says so
  b.failPuts = { left: 2, status: 500 };
  await rec.maintain(now);
  assert.deepEqual((rec.health() as { archive: { check: unknown } }).archive.check, { ok: false, at: new Date(now).toISOString(), problem: "PUT answered 500", again: "at the next pass" });
  assert.match(logs.join("\n"), /the test of the bucket failed \(PUT answered 500\): a game cannot be sent while the bucket answers so/);
  assert.deepEqual(readdirSync(dir).filter((f) => f.endsWith(".gz")).sort(), ["nba_DEN_GSW_2026-12-29.play.jsonl.gz", "nba_OLD_OLD_2026-12-01.play.jsonl.gz"]);
  assert.match(logs.join("\n"), /1 file past 14 days kept, because the archive does not hold it yet/);
  const h = rec.health() as { keptPastTheirDays: number; archive: { held: number; waiting: number; lastError: string } };
  assert.deepEqual([h.keptPastTheirDays, h.archive.held, h.archive.waiting], [1, 0, 2]);
  assert.match(h.archive.lastError, /PUT answered 500/);

  // the store is back: both are sent (the pass after the wait), and only then does the old one go
  const later = now + ARCHIVE_RETRY_MIN_MS;
  const rec2 = new PlayRecorder({ dir, log: (l) => logs.push(l), now: () => later, sources: [handSource()], archive: b.target });
  await rec2.maintain(later);
  // the test object, and the two games
  assert.deepEqual([...b.objects.keys()].sort(), ["play/2026-12-01/nba_OLD_OLD_2026-12-01.play.jsonl.gz", "play/2026-12-29/nba_DEN_GSW_2026-12-29.play.jsonl.gz", `play/${ARCHIVE_CHECK_OBJECT}`]);
  assert.deepEqual((rec2.health() as { archive: { check: unknown } }).archive.check, { ok: true, at: new Date(later).toISOString(), what: "a test object was written and read back" });
  assert.equal(existsSync(join(dir, "nba_OLD_OLD_2026-12-01.play.jsonl.gz")), true, "sent in this pass, removed in the next");
  await rec2.maintain(later + 3_600_000);
  assert.deepEqual(readdirSync(dir).sort(), [ARCHIVE_MANIFEST, "nba_DEN_GSW_2026-12-29.play.jsonl.gz"]);
  assert.deepEqual((rec2.health() as { archive: { held: number; waiting: number } }).archive.held, 2);
  // what was sent reads back as the game
  const sent = b.objects.get("play/2026-12-29/nba_DEN_GSW_2026-12-29.play.jsonl.gz")!;
  assert.equal(sent.body.equals(readFileSync(join(dir, "nba_DEN_GSW_2026-12-29.play.jsonl.gz"))), true);

  // with no archive a file goes at its days, as it always did, and the health line says the disk is the only copy
  const alone = tmp("pass-alone");
  gzGame(alone, "nba_OLD_OLD_2026-12-01", now, 15 * 86_400_000);
  const rec3 = new PlayRecorder({ dir: alone, log: () => {}, now: () => now, sources: [handSource()] });
  await rec3.maintain(now);
  assert.deepEqual(readdirSync(alone), []);
  assert.match(String(rec3.health().archive), /^off: .*only copy/);
  const half = new PlayRecorder({ dir: alone, log: () => {}, sources: [handSource()], archiveProblem: "PLAY_ARCHIVE_BUCKET is not set" });
  assert.equal(half.health().archive, "off: PLAY_ARCHIVE_BUCKET is not set");
});

// ── a late game ───────────────────────────────────────────────────────────────

test("a late game: the board stops listing it at midnight Eastern and it is read on, with its Crypto.com contracts, until the scoreboard has had it as over for three minutes", () => {
  const dir = tmp("late");
  const src = handSource();
  const rec = new PlayRecorder({ dir, log: () => {}, sources: [src] });
  // a 10 pm Eastern start: 03:00 UTC
  const game = gameAt(T0);
  const next = gameAt(T0 + 20 * 3_600_000, "nba:SAS:BOS:2026-12-11");
  rec.watch([game, next], T0 - PLAY_LEAD_MS);
  assert.deepEqual(src.games, [KEY]);
  let contracts = playContractsOf(rec.games(), (event) => (event === EVENT ? PAIR : undefined));
  assert.deepEqual([...contracts], [["NBAWIN-DEN", { key: KEY, side: "away" }], ["NBAWIN-GSW", { key: KEY, side: "home" }]]);

  // 05:00 UTC is midnight Eastern: the board now lists only the next day's games
  const midnight = Date.parse("2026-12-11T05:00:00Z");
  rec.watch([next], midnight + 1000);
  assert.deepEqual(src.games, [KEY]);
  assert.equal(rec.watching(KEY), true);
  // the venue's symbols for it are no longer on the board either: the ones it had are kept
  contracts = playContractsOf(rec.games(), () => undefined, contracts);
  assert.deepEqual([...contracts.keys()], ["NBAWIN-DEN", "NBAWIN-GSW"]);

  // over at 05:40: three minutes more, then let go, and its contracts with it
  const over = midnight + 40 * 60_000;
  rec.final(KEY, over);
  rec.watch([next], over + PLAY_AFTER_FINAL_MS);
  assert.deepEqual(src.games, [KEY]);
  rec.watch([next], over + PLAY_AFTER_FINAL_MS + 1);
  assert.deepEqual([src.games, rec.watching(KEY), rec.games()], [[], false, []]);
  assert.equal(playContractsOf(rec.games(), () => undefined, contracts).size, 0);

  // one the scoreboard never calls over, off the board: let go six hours after its start
  const rec2 = new PlayRecorder({ dir, log: () => {}, sources: [handSource()] });
  rec2.watch([game], T0);
  rec2.watch([], T0 + PLAY_AFTER_MS);
  assert.equal(rec2.watching(KEY), true);
  rec2.watch([], T0 + PLAY_AFTER_MS + 1);
  assert.equal(rec2.watching(KEY), false);
  // a game that was never being read is not taken up from nowhere
  rec2.watch([], T0 + 1);
  assert.deepEqual(rec2.games(), []);
});

// ── the keeper ────────────────────────────────────────────────────────────────

interface Out {
  status: number;
  headers: Record<string, string>;
  body: string;
}
function ask(keeper: PlayKeeper, key: string, path: string, headers: Record<string, string> = {}, method = "GET"): Promise<Out> {
  return new Promise((resolve, reject) => {
    const late = setTimeout(() => reject(new Error(`${path}: no answer`)), 5000);
    const out: Out = { status: 0, headers: {}, body: "" };
    const res = new PassThrough() as PassThrough & { writeHead: (status: number, headers?: Record<string, string>) => unknown };
    res.writeHead = (status, h = {}) => ((out.status = status), (out.headers = h), res);
    const chunks: Buffer[] = [];
    res.on("data", (c: Buffer) => chunks.push(c));
    res.on("end", () => {
      clearTimeout(late);
      out.body = Buffer.concat(chunks).toString("utf8");
      resolve(out);
    });
    playKeeperRoute(keeper, { key, keyNote: key ? null : "PLAY_RECORDER_KEY is not set" }, { url: path, method, headers }, res as unknown as ServerResponse, () => ({ memoryMb: { rss: 1 } }));
  });
}

test("the keeper: the board's games are given to the recorder and their Crypto.com contracts to the book watch, a board that cannot be read leaves the games being read, and a stall is a hole on every venue", async () => {
  const dataDir = tmp("keeper");
  const src = handSource();
  const feed = handFeed();
  let now = T0 - PLAY_LEAD_MS;
  let board: Game[] = [gameAt(T0), gameAt(T0 + 5 * 3_600_000, "nba:SAS:BOS:2026-12-11", ["kalshi", "novig"])];
  let kalshiOk = true;
  let throws = false;
  const keeper = new PlayKeeper({
    dataDir,
    play: { sources: [src] },
    cryptocomFee: { theta: 0, flatCents: 2 },
    cryptocom: { source: feed },
    now: () => now,
    log: () => {},
    board: async (_nowMs, health, cache) => {
      if (throws) throw new Error("the board broke");
      health.kalshi = kalshiOk ? { ok: true, ms: 12 } : { ok: false, ms: 45_000, detail: "no answer within 45s" };
      if (kalshiOk) cache.pairs.set(EVENT, PAIR);
      return kalshiOk ? board : [];
    },
  });
  assert.equal(keeper.state(now).state, "starting");
  await keeper.cycle(now);
  assert.deepEqual([src.games, feed.watched, keeper.state(now)], [[KEY], ["NBAWIN-DEN", "NBAWIN-GSW"], { state: "keeping", why: "1 game being read" }]);

  // Crypto.com's ticks land in the game's file, a symbol of no game being read does not
  keeper.recorder.start();
  feed.started = true;
  const tick = (symbol: string, t: number, bid: number): BookTick => ({ symbol, t, bid, bidQty: 10_000, ask: bid + 200, askQty: 10_000 });
  (keeper as unknown as { onTick: (t: BookTick) => void }).onTick(tick("NBAWIN-DEN", T0, 4700));
  (keeper as unknown as { onTick: (t: BookTick) => void }).onTick(tick("NBAWIN-XXX", T0, 100));
  src.sink!.quote("novig", KEY, "away", T0 + 10, 0, { bidCents: 48, bidQty: 5, askCents: 50, askQty: 5 });

  // Kalshi does not answer: no list, and the game being read is read on; five minutes of that is "blind"
  now = T0;
  await keeper.cycle(now);
  kalshiOk = false;
  now = T0 + 60_000;
  await keeper.cycle(now);
  assert.deepEqual([src.games, feed.watched], [[KEY], ["NBAWIN-DEN", "NBAWIN-GSW"]]);
  assert.equal(keeper.state(now).state, "keeping");
  now = T0 + 6 * 60_000;
  await keeper.cycle(now);
  const blind = keeper.state(now);
  assert.equal(blind.state, "blind");
  assert.match(blind.why, /last read 6 minutes ago \(Kalshi: no answer within 45s\); 1 game is still being read/);
  // a read that throws is the same, and is said
  throws = true;
  await keeper.cycle(now);
  assert.equal((keeper.health(now).board as { lastError: string }).lastError, "board: the board broke");
  assert.deepEqual(src.games, [KEY]);
  throws = false;
  kalshiOk = true;

  // the process did nothing for 2.4 seconds: every venue that lists the game has a hole from where it began
  keeper.stalled(T0 + 100_000, 2400);
  keeper.recorder.record.flush(T0 + 100_001);
  const file = join(dataDir, "play", "nba_DEN_GSW_2026-12-10.play.jsonl");
  const lines = readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l) as unknown[]);
  assert.deepEqual(lines.slice(1), [
    ["q", "c", "a", T0, 0, 4700, 10_000, 4900, 10_000],
    ["q", "n", "a", T0 + 10, 0, 4800, 500, 5000, 500],
    ["h", "k", T0 + 97_600, "this recorder did nothing for 2.4s"],
    ["h", "n", T0 + 97_600, "this recorder did nothing for 2.4s"],
    ["h", "c", T0 + 97_600, "this recorder did nothing for 2.4s"],
  ]);
  assert.deepEqual(keeper.health(now).stalls, { countedFromMs: 300, count: 1, longestMs: 2400, lastAt: new Date(T0 + 100_000).toISOString() });

  // the board again, the game over: nothing in its window is "idle"
  now = T0 + 3 * 3_600_000;
  keeper.recorder.final(KEY, now - PLAY_AFTER_FINAL_MS - 1);
  await keeper.cycle(now);
  assert.deepEqual([src.games, feed.watched, keeper.state(now)], [[], [], { state: "idle", why: "no game is within its window" }]);
  const health = keeper.health(now) as { state: string; board: { games: number; reads: number; sources: Record<string, unknown> }; play: { files: number; archive: string; feeds: Record<string, unknown> }; disk: { totalGb: number; freeGb: number } };
  assert.deepEqual([health.state, health.board.games, health.board.reads, Object.keys(health.play.feeds), health.play.files], ["idle", 2, 6, ["novig", "reference", "cryptocom"], 1]);
  assert.ok(health.disk.totalGb > 0);
  assert.match(health.play.archive, /^off: /);

  // a stop writes what is still waiting
  await keeper.cycle((now = T0 + 5 * 3_600_000 - PLAY_LEAD_MS));
  assert.deepEqual(src.games, ["nba:SAS:BOS:2026-12-11"]);
  src.sink!.quote("novig", "nba:SAS:BOS:2026-12-11", "home", now, 0, { bidCents: 30, bidQty: 1, askCents: 32, askQty: 1 });
  keeper.stop();
  assert.deepEqual([src.stopped, feed.started], [true, false]);
  const parsed = parsePlay(readFileSync(join(dataDir, "play", "nba_SAS_BOS_2026-12-11.play.jsonl"), "utf8"));
  assert.equal(parsed.quotes.novig?.home.length, 1);
});

test("the keeper says when it is failing: the disk refusing a write, and the board never read", async () => {
  const dataDir = tmp("keeper-failing");
  let now = T0;
  const refuse = Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
  const keeper = new PlayKeeper({
    dataDir,
    play: { sources: [handSource()], record: { appendImpl: () => { throw refuse; } } },
    cryptocomFee: { theta: 0, flatCents: 2 },
    cryptocom: { source: null },
    now: () => now,
    log: () => {},
    board: async (_n, health) => ((health.kalshi = { ok: true, ms: 5 }), [gameAt(T0)]),
  });
  await keeper.cycle(now);
  const src = (keeper.recorder as unknown as { sources: Array<ReturnType<typeof handSource>> }).sources[0];
  keeper.recorder.start();
  src.sink!.quote("novig", KEY, "away", T0, 0, { bidCents: 48, bidQty: 5, askCents: 50, askQty: 5 });
  keeper.recorder.record.flush(T0 + 1000);
  const state = keeper.state(now);
  assert.equal(state.state, "failing");
  assert.match(state.why, /the disk refused a write .*ENOSPC/);
  assert.equal((keeper.health(now).diskFailure as { count: number }).count >= 1, true);
  // five minutes with no further refusal: back to what it is doing
  now += 5 * 60_000;
  assert.equal(keeper.state(now).state, "keeping");
  keeper.stop();

  const never = new PlayKeeper({ dataDir: tmp("keeper-never"), play: { sources: [handSource()] }, cryptocomFee: { theta: 0, flatCents: 2 }, cryptocom: { source: null }, now: () => now, log: () => {}, board: async (_n, health) => ((health.kalshi = { ok: false, ms: 45_000, detail: "HTTP 503" }), []) });
  await never.cycle(now);
  assert.equal(never.state(now).state, "starting");
  now += 3 * 60_000;
  assert.deepEqual(never.state(now), { state: "blind", why: "the board has not been read since the start (Kalshi: HTTP 503)" });
});

test("the keeper's service: /healthz is open and carries no key; the page, the data and the files open to the key alone, and to nothing when no key is set", async () => {
  const dataDir = tmp("service");
  const now = T0;
  const keeper = new PlayKeeper({ dataDir, play: { sources: [handSource()] }, cryptocomFee: { theta: 0, flatCents: 2 }, cryptocom: { source: handFeed() }, now: () => now, log: () => {}, board: async (_n, health) => ((health.kalshi = { ok: true, ms: 5 }), [gameAt(T0)]) });
  await keeper.cycle(now);
  const src = (keeper.recorder as unknown as { sources: Array<ReturnType<typeof handSource>> }).sources[0];
  keeper.recorder.start();
  for (let i = 0; i < 30; i += 1) {
    src.sink!.quote("novig", KEY, "away", T0 + i * 1000, 0, { bidCents: 48 + (i % 3), bidQty: 5, askCents: 50 + (i % 3), askQty: 5 });
    src.sink!.read("novig", KEY, T0 + i * 1000, 40, "p");
  }
  keeper.recorder.record.flush(T0 + 31_000);

  const health = await ask(keeper, KEEPER_KEY, "/healthz");
  assert.equal(health.status, 200);
  const body = JSON.parse(health.body) as { ok: boolean; service: string; state: string; routes: string; memoryMb: unknown; play: { gamesBeingRead: number } };
  assert.deepEqual([body.ok, body.service, body.state, body.routes, body.memoryMb, body.play.gamesBeingRead], [true, "play-recorder", "keeping", "open to the key", { rss: 1 }, 1]);
  assert.doesNotMatch(health.body, new RegExp(KEEPER_KEY));
  assert.equal(health.headers["cache-control"], "no-store");

  // without the key, with a wrong one, with one of the same length: a plain 404, the same for every path
  for (const path of ["/play", "/", "/api/play", "/api/play/summary", `/api/play/file?key=${KEY}`, "/nothing"]) {
    for (const k of ["", "?k=wrong", `?k=${"x".repeat(KEEPER_KEY.length)}`]) {
      const sep = path.includes("?") && k ? "&" : "";
      const r = await ask(keeper, KEEPER_KEY, `${path}${sep}${sep ? k.slice(1) : k}`);
      assert.deepEqual([r.status, r.body], [404, "not found"], `${path}${k}`);
    }
  }
  // with it: the list, a game, the summary, the file, the page
  const q = `k=${KEEPER_KEY}`;
  const list = JSON.parse((await ask(keeper, KEEPER_KEY, `/api/play?${q}`)).body) as { ok: boolean; games: Array<{ key: string; beingRead: boolean }> };
  assert.deepEqual([list.ok, list.games.map((g) => [g.key, g.beingRead])], [true, [["nba_DEN_GSW_2026-12-10", true]]]);
  assert.equal((await ask(keeper, KEEPER_KEY, `/api/play/game?${q}&key=${KEY}`)).status, 200);
  assert.equal((await ask(keeper, KEEPER_KEY, `/api/play/summary?${q}`)).status, 200);
  const file = await ask(keeper, KEEPER_KEY, `/api/play/file?${q}&key=${KEY}`);
  assert.deepEqual([file.status, file.headers["content-type"], file.body.split("\n")[0].startsWith('{"k":"g"')], [200, "application/x-ndjson", true]);
  // the key in a header opens it too
  assert.equal((await ask(keeper, KEEPER_KEY, "/api/play", { "x-play-key": KEEPER_KEY })).status, 200);
  const page = await ask(keeper, KEEPER_KEY, `/play?${q}`);
  assert.equal(page.status, 200);
  assert.match(page.body, /<h1>In play<\/h1>/);
  assert.match(page.body, /Copy elsewhere <b class="warm">none<\/b>/);
  assert.match(page.body, new RegExp(`href="/play\\?k=${KEEPER_KEY}&amp;days=1"`));
  assert.doesNotMatch(page.body, /[\u2013\u2014]|undefined|NaN/);
  assert.equal((await ask(keeper, KEEPER_KEY, `/?${q}`)).status, 200);
  assert.equal((await ask(keeper, KEEPER_KEY, `/play?${q}&days=99`)).status, 400);
  // a key with the characters Render's generated values hold opens it typed as it is, and encoded
  const made = "aB3+dE5/gH7+jK9/mN1+pQ3/sT5+vW7=";
  assert.equal((await ask(keeper, made, `/api/play?k=${made}`)).status, 200);
  assert.equal((await ask(keeper, made, `/api/play?k=${encodeURIComponent(made)}`)).status, 200);
  assert.equal((await ask(keeper, made, `/api/play?k=${made.replace(/\+/g, "-")}`)).status, 404);
  assert.equal((await ask(keeper, made, "/api/play?k=%E0%A4%A")).status, 404);
  // only reads
  assert.equal((await ask(keeper, KEEPER_KEY, `/api/play?${q}`, {}, "POST")).status, 405);
  assert.equal((await ask(keeper, KEEPER_KEY, "//elsewhere.example/play")).status, 400);

  // no key set: everything but /healthz is shut, even to an empty k
  assert.equal((await ask(keeper, "", "/play?k=")).status, 404);
  assert.equal((await ask(keeper, "", "/api/play")).status, 404);
  assert.match((JSON.parse((await ask(keeper, "", "/healthz")).body) as { routes: string }).routes, /^shut: PLAY_RECORDER_KEY is not set/);
  keeper.stop();
});

test("the keeper's settings: the recorder is always on here, the key must be 24 characters, and the archive and Kalshi's key come from the same names as everywhere", () => {
  const plain = playKeeperConfig({ SPORTS_PLAY: "off" });
  assert.deepEqual([plain.dataDir, plain.key, plain.boardEveryMs, plain.cryptocomEveryMs, plain.maxRssMb, plain.play.kalshiKey, plain.play.archive, plain.play.archiveProblem], ["/var/data", "", 60_000, 1000, 440, null, null, null]);
  assert.match(String(plain.keyNote), /PLAY_RECORDER_KEY is not set/);
  assert.equal(KEEPER_KEY_MIN, 24);
  const short = playKeeperConfig({ PLAY_RECORDER_KEY: "x".repeat(23) });
  assert.equal(short.key, "");
  assert.match(String(short.keyNote), /under 24 characters/);
  assert.doesNotMatch(String(short.keyNote), /xxxx/);
  const set = playKeeperConfig({
    PLAY_RECORDER_KEY: ` ${KEEPER_KEY} `,
    PLAY_RECORDER_DIR: "/tmp/somewhere",
    PLAY_RECORDER_BOARD_SEC: "30",
    PLAY_RECORDER_CRYPTOCOM_SEC: "2",
    PLAY_RECORDER_MAX_RSS_MB: "400",
    SPORTS_PLAY_KEEP_DAYS: "60",
    SPORTS_PLAY_MAX_MB_A_DAY: "500",
    SPORTS_PLAY_LEAD_MIN: "30",
    PLAY_ARCHIVE_ENDPOINT: "https://abc123.r2.cloudflarestorage.com",
    PLAY_ARCHIVE_BUCKET: "atticus-play",
    PLAY_ARCHIVE_ACCESS_KEY_ID: "id",
    PLAY_ARCHIVE_SECRET_ACCESS_KEY: "secret",
  });
  assert.deepEqual([set.key, set.keyNote, set.dataDir, set.boardEveryMs, set.cryptocomEveryMs, set.maxRssMb], [KEEPER_KEY, null, "/tmp/somewhere", 30_000, 2000, 400]);
  assert.deepEqual([set.play.record, set.play.leadMs, set.play.archive?.bucket, set.play.archive?.region], [{ maxMbADay: 500, keepDays: 60 }, 30 * 60_000, "atticus-play", "auto"]);
  assert.match(String(playKeeperConfig({ PLAY_ARCHIVE_BUCKET: "atticus-play" }).play.archiveProblem), /stays off/);
});

// ---------------------------------------------------------------------------
// the pause the board's read was, and what is left of one
// ---------------------------------------------------------------------------

test("a short pause of the recorder is a hole only in a book heard on a stream, which is written again once the recorder is steady; a second or more is a hole in every book", () => {
  const dataDir = tmp("stall");
  const now = T0;
  const kalshi = Object.assign(handSource("kalshi"), {
    streaming: true,
    resent: 0,
    resend() {
      kalshi.resent += 1;
      kalshi.sink!.quote("kalshi", KEY, "away", T0 + 5_460, 0, { bidCents: 41, bidQty: 9, askCents: 43, askQty: 9 });
    },
  });
  const novig = handSource("novig");
  const recorder = new PlayRecorder({ dir: join(dataDir, "play"), sources: [kalshi, novig], now: () => now, log: () => {} });
  mkdirSync(join(dataDir, "play"), { recursive: true });
  recorder.watch([gameAt(T0, KEY, ["kalshi", "novig"])], now);
  recorder.start();
  const q = { bidCents: 41, bidQty: 9, askCents: 43, askQty: 9 };
  kalshi.sink!.quote("kalshi", KEY, "away", T0 + 1_000, T0 + 990, q);
  novig.sink!.quote("novig", KEY, "away", T0 + 1_000, 0, q);

  // nothing to write again while there has been no pause
  recorder.steady();
  assert.equal(kalshi.resent, 0);

  // 400 ms of nothing, seen at T0+5.4s: the stream's book is unknown from T0+5.0s. The polled book is left: its next read carries the longer gap
  recorder.stalled(T0 + 5_400, 400);
  assert.equal(kalshi.resent, 0);
  novig.sink!.quote("novig", KEY, "away", T0 + 5_450, 0, q);
  recorder.steady();
  recorder.steady();
  assert.equal(kalshi.resent, 1);

  // the stream down, its books asked for like the others: a short pause writes nothing
  kalshi.streaming = false;
  recorder.stalled(T0 + 9_000, PLAY_STALL_POLLED_MS - 1);
  recorder.steady();
  assert.equal(kalshi.resent, 1);

  // a pause of a second: every book, heard or asked
  recorder.stalled(T0 + 12_000, PLAY_STALL_POLLED_MS);
  recorder.record.flush(T0 + 12_001);
  recorder.stop();
  const lines = readFileSync(join(dataDir, "play", "nba_DEN_GSW_2026-12-10.play.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as unknown[]);
  assert.deepEqual(lines.slice(1), [
    ["q", "k", "a", T0 + 1_000, T0 + 990, 4100, 900, 4300, 900],
    ["q", "n", "a", T0 + 1_000, 0, 4100, 900, 4300, 900],
    ["h", "k", T0 + 5_000, "this recorder did nothing for 0.4s"],
    // the same price as before the pause, written because the hole left it unknown; Novig's same price is not written twice
    ["q", "k", "a", T0 + 5_460, 0, 4100, 900, 4300, 900],
    ["h", "k", T0 + 11_000, "this recorder did nothing for 1.0s"],
    ["h", "n", T0 + 11_000, "this recorder did nothing for 1.0s"],
  ]);
  assert.equal(KEEPER_STALL_MS, 300);
});

const answerOf = (games: Game[] | null, more: Partial<BoardAnswer> = {}): BoardAnswer => ({ id: 1, games, health: { kalshi: { ok: true, ms: 9 } }, pairs: [[EVENT, PAIR]], polyUsMarkets: [], tookMs: 20, cpuMs: 15, ...more });

test("the keeper reads the board on a thread of its own, takes what the thread learnt, and reads it itself the once the thread fails", async () => {
  const src = handSource();
  const feed = handFeed();
  const logged: string[] = [];
  let now = T0 - PLAY_LEAD_MS;
  let fails = "";
  let stopped = 0;
  let readHere = 0;
  const market = { slug: "nba-den-gsw", marketSides: [{ long: true, team: { abbreviation: "den" } }] };
  const thread: BoardReader = {
    read: async () => {
      if (fails) throw new Error(fails);
      return answerOf([gameAt(T0)], { polyUsMarkets: [[KEY, { atMs: now, found: { market } }]] });
    },
    stop: async () => void (stopped += 1),
    health: () => ({ running: true, starts: 1 }),
  };
  const keeper = new PlayKeeper({
    dataDir: tmp("keeper-thread"),
    play: { sources: [src] },
    cryptocomFee: { theta: 0, flatCents: 2 },
    cryptocom: { source: feed },
    now: () => now,
    log: (line) => logged.push(line),
    thread,
    board: async (_n, health, cache) => {
      readHere += 1;
      health.kalshi = { ok: true, ms: 30 };
      cache.pairs.set(EVENT, PAIR);
      return [gameAt(T0)];
    },
  });
  await keeper.cycle(now);
  // the games, Crypto.com's two contracts and Polymarket US's market all came from the thread
  assert.deepEqual([src.games, feed.watched, readHere], [[KEY], ["NBAWIN-DEN", "NBAWIN-GSW"], 0]);
  assert.deepEqual((keeper as unknown as { polyUsMarkets: PolyUsMarkets }).polyUsMarkets.get(KEY)?.found?.market, market);
  let board = keeper.health(now).board as { readOn: string; thread: unknown; sources: { kalshi: { ms: number } } };
  assert.deepEqual([board.readOn, board.thread, board.sources.kalshi.ms], ["a thread of its own", { running: true, starts: 1 }, 9]);

  // the thread fails: the board is read here that once, the games are still found, and /healthz says so
  fails = "the board's thread ended (code 1)";
  now += 60_000;
  await keeper.cycle(now);
  assert.deepEqual([src.games, readHere, (keeper.health(now).board as { sources: { kalshi: { ms: number } } }).sources.kalshi.ms], [[KEY], 1, 30]);
  board = keeper.health(now).board as typeof board;
  assert.equal(board.readOn, "the recorder's own thread, the last time (the board's thread ended (code 1))");
  assert.equal(keeper.state(now).state, "keeping");
  assert.match(logged.join("\n"), /the board's thread ended \(code 1\); the board is read on the recorder's own thread this once/);

  // and the thread is used again the next time
  fails = "";
  now += 60_000;
  await keeper.cycle(now);
  assert.deepEqual([src.games, readHere, (keeper.health(now).board as typeof board).readOn], [[KEY], 1, "a thread of its own"]);

  // a read the thread made and could not finish is a failed read, not one to make again here
  thread.read = async () => answerOf(null, { error: "the board broke" });
  await keeper.cycle(now);
  assert.deepEqual([readHere, (keeper.health(now).board as unknown as { lastError: string }).lastError], [1, "board: the board broke"]);
  keeper.stop();
  assert.equal(stopped, 1);
});

test("the board's thread: a TypeScript worker answers, one that hangs or dies is ended and the next read starts another, and a stop ends it", async () => {
  const settings = { horizonMs: 1, backMs: 2, deadlineMs: 3, cryptocomFee: { theta: 0, flatCents: 2 } };
  const logged: string[] = [];
  const thread = new BoardThread({ settings, timeoutMs: 400, file: new URL("./fixtures/boardWorkerStub.ts", import.meta.url), log: (line) => logged.push(line) });
  after(() => thread.stop());
  // the stub answers with the settings it was started with, so the worker is known to have been given them
  const first = await thread.read(1);
  assert.deepEqual([first.games?.length, first.health.kalshi, first.pairs, first.error], [1, { ok: true, ms: 3 }, [["E", { away: "A", home: "H" }]], undefined]);
  const second = await thread.read(1);
  assert.deepEqual([second.id > first.id, thread.health().starts, thread.health().reads], [true, 1, 2]);

  // no answer in time: the read fails, the thread is ended, and the next read is made on a new one
  await assert.rejects(thread.read(2), /gave no answer in 0s/);
  assert.match(logged.join("\n"), /gave no answer/);
  assert.equal(thread.health().running, false);
  assert.equal((await thread.read(1)).games?.length, 1);
  assert.equal(thread.health().starts, 2);

  // the worker dies in the middle of a read
  await assert.rejects(thread.read(3), /the board's thread (stopped|ended)/);
  assert.equal((await thread.read(1)).games?.length, 1);
  assert.deepEqual([thread.health().starts, thread.health().failed], [3, 2]);

  await thread.stop();
  await assert.rejects(thread.read(1), /stopped/);

  // a worker that cannot be loaded fails the read and does not take the process with it
  const missing = new BoardThread({ settings, timeoutMs: 5_000, file: new URL("./fixtures/noSuchWorker.ts", import.meta.url), log: () => {} });
  await assert.rejects(missing.read(1), /the board's thread (stopped|ended)/);
  await missing.stop();
});

test("Polymarket US's market of a game is looked up once in fifteen minutes when kept between reads, no book is read when only the listings are wanted, and a lookup that fails does not unlist the game", async () => {
  const asked: string[] = [];
  let listed = true;
  const event = {
    slug: "nba-den-gsw-2026-12-10",
    startTime: new Date(T0).toISOString(),
    // the venue sends every market of the game; only the winner's is kept, and of it only what a listing is built from
    markets: [
      { slug: "aec-nba-den-gsw-2026-12-10", sportsMarketType: "basketball_full_game_winner", active: true, closed: false, feeCoefficient: 0.05, outcomes: "x".repeat(2000), marketSides: [{ long: true, description: "Nuggets", team: { abbreviation: "den", name: "Denver", ordering: "away" } }, { long: false, description: "Warriors", team: { abbreviation: "gsw", name: "Golden State" } }] },
    ],
  };
  const fetchImpl = (async (url: string) => {
    asked.push(String(url).includes("/v1/events") ? "events" : "book");
    if (String(url).includes("/v1/events")) return new Response(JSON.stringify({ events: listed ? [event] : [] }), { status: 200, headers: { "content-type": "application/json" } });
    return new Response(JSON.stringify({ marketData: { bids: [{ px: { value: "0.41" }, qty: "10" }], offers: [{ px: { value: "0.43" }, qty: "12" }] } }), { status: 200, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
  const games = [gameAt(T0, KEY, ["kalshi"])];
  const markets: PolyUsMarkets = new Map();

  const first = await readPolyUsListings(games, fetchImpl, 6, { markets, books: false, nowMs: T0 });
  assert.deepEqual(asked, ["events"]);
  const l = first.get(KEY)!;
  assert.deepEqual([l.venue, l.id, l.feeTheta, l.awayName, l.homeName, l.away.askCents, l.startsAt], ["polymarket_us", "aec-nba-den-gsw-2026-12-10", 0.05, "Nuggets", "Warriors", 0, new Date(T0).toISOString()]);
  assert.deepEqual(markets.get(KEY)?.found?.market, { slug: "aec-nba-den-gsw-2026-12-10", feeCoefficient: 0.05, marketSides: [{ long: true, description: "Nuggets", team: { abbreviation: "den" } }, { long: false, description: "Warriors", team: { abbreviation: "gsw" } }] });

  // a minute on: nothing is asked, and the listing is the same
  const again = await readPolyUsListings(games, fetchImpl, 6, { markets, books: false, nowMs: T0 + 60_000 });
  assert.deepEqual([asked.length, again.get(KEY)?.id], [1, "aec-nba-den-gsw-2026-12-10"]);

  // with the books wanted the kept market still spares the lookup
  const priced = await readPolyUsListings(games, fetchImpl, 6, { markets, nowMs: T0 + 120_000 });
  assert.deepEqual([asked.slice(1), priced.get(KEY)?.away.askCents], [["book"], 43]);

  // fifteen minutes: looked up again. The venue has nothing to say this time: the market found before stands
  listed = false;
  const later = await readPolyUsListings(games, fetchImpl, 6, { markets, books: false, nowMs: T0 + POLY_US_MARKET_TTL_MS });
  assert.equal(asked.filter((a) => a === "events").length > 1, true);
  assert.equal(later.get(KEY)?.id, "aec-nba-den-gsw-2026-12-10");

  // a game never found is looked for again after two minutes, not every read
  const other = [gameAt(T0, "nba:SAS:BOS:2026-12-11", ["kalshi"])];
  const fresh: PolyUsMarkets = new Map();
  await readPolyUsListings(other, fetchImpl, 6, { markets: fresh, books: false, nowMs: T0 });
  const n = asked.length;
  await readPolyUsListings(other, fetchImpl, 6, { markets: fresh, books: false, nowMs: T0 + 60_000 });
  assert.equal(asked.length, n);
  await readPolyUsListings(other, fetchImpl, 6, { markets: fresh, books: false, nowMs: T0 + POLY_US_MISSING_TTL_MS });
  assert.equal(asked.length > n, true);
  // and a game off the board is dropped from what is kept
  assert.deepEqual([...fresh.keys()], ["nba:SAS:BOS:2026-12-11"]);
  await readPolyUsListings(games, fetchImpl, 6, { markets: fresh, books: false, nowMs: T0 });
  assert.deepEqual([...fresh.keys()], [KEY]);

  // with nothing kept every read looks the game up, as the board's own page does
  listed = true;
  const before = asked.length;
  await readPolyUsListings(games, fetchImpl);
  await readPolyUsListings(games, fetchImpl);
  assert.deepEqual(asked.slice(before), ["events", "book", "events", "book"]);
});

test("the Eastern date of an instant is the same however often it is asked", () => {
  // 03:00 UTC is 22:00 the evening before in New York in winter, 23:00 in summer; 05:00 UTC in winter is midnight
  assert.deepEqual([etDate(Date.parse("2026-12-11T03:00:00Z")), etDate(Date.parse("2026-12-11T05:00:00Z")), etDate(Date.parse("2026-07-04T03:59:59Z")), etDate(Date.parse("2026-07-04T04:00:00Z"))], ["2026-12-10", "2026-12-11", "2026-07-03", "2026-07-04"]);
});

// ---------------------------------------------------------------------------
// the replay off the recorder's thread, and the bucket proved at the start
// ---------------------------------------------------------------------------

/** A short game on file: enough lines for the replay to have something to say. */
function shortGame(dir: string, name = "nba_DEN_GSW_2026-12-10"): void {
  mkdirSync(dir, { recursive: true });
  const lines: unknown[] = [{ k: "g", v: 2, key: KEY, league: "nba", awayCode: "DEN", homeCode: "GSW", awayName: "Denver Nuggets", homeName: "Golden State Warriors", startMs: T0, venues: { novig: { id: "n", fee: { theta: 0.06 } }, prophetx: { id: "x", fee: { theta: 0 } } } }];
  for (let i = 0; i < 40; i += 1) {
    for (const v of ["n", "x"]) lines.push(["q", v, "a", T0 + i * 1000, 0, 4800 + (i % 3) * 100, 500, 5000 + (i % 3) * 100, 500]);
    if (i % 10 === 9) for (const v of ["n", "x"]) lines.push(["k", v, T0 + i * 1000, 10, 1000, 40, "p"]);
  }
  writeFileSync(join(dir, `${name}.play.jsonl`), `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`);
}

test("the replay's thread: the real worker works a request from the files as the pages would, a bad request is refused in words, and a thread asked nothing is ended and started again by the next request", async () => {
  const dir = join(tmp("replay-thread"), "play");
  shortGame(dir);
  const now = Date.now();
  const thread = new PlayThread({ dir, idleMs: 150, log: () => {} });
  after(() => thread.stop());
  const here = new PlayWork(dir);
  const days = new URLSearchParams({ days: "3" });
  const summary = await thread.answer("/api/play/summary", days, now);
  assert.equal(summary.status, 200);
  assert.deepEqual(summary, JSON.parse(JSON.stringify(await here.answer("/api/play/summary", days, now))));
  assert.equal((summary.body.games as unknown[]).length, 1);
  const game = await thread.answer("/api/play/game", new URLSearchParams({ key: KEY }), now);
  assert.deepEqual([game.status, game.body.game], [200, "Denver Nuggets at Golden State Warriors"]);
  assert.deepEqual(await thread.answer("/api/play/summary", new URLSearchParams({ jump: "900" }), now), { status: 400, body: { ok: false, error: 'jump must be a number from 0.5 to 50; it was "900".' } });
  assert.deepEqual((await thread.answer("/api/play/game", new URLSearchParams({ key: "nba:AAA:BBB:2026-01-01" }), now)).status, 404);
  const h = thread.health() as { running: boolean; starts: number; requests: number; failed: number; lastCpuMs: number };
  assert.deepEqual([h.running, h.starts, h.requests, h.failed, typeof h.lastCpuMs], [true, 1, 4, 0, "number"]);

  // nothing asked for a while: the thread is ended and its memory given back; the next request starts another
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(thread.health().running, false);
  assert.equal((await thread.answer("/api/play/summary", days, now)).status, 200);
  assert.deepEqual([thread.health().starts, thread.health().failed], [2, 0]);

  // the process is close to the memory at which the service is started again: the thread is not begun, and says why
  let held = 250;
  const tight = new PlayThread({ dir, maxRssMb: 440, rssMb: () => held, log: () => {} });
  after(() => tight.stop());
  await assert.rejects(tight.answer("/api/play/summary", days, now), /^Error: memory is short: the service holds 250 MB and is started again past 440, and a replay can take 220 more$/);
  assert.deepEqual([tight.health().running, tight.health().starts, tight.health().refusedForMemory], [false, 0, 1]);
  held = 180;
  assert.equal((await tight.answer("/api/play/summary", days, now)).status, 200);
  // once it is running it holds what it holds: a further request is not turned away
  held = 400;
  assert.equal((await tight.answer("/api/play/summary", days, now)).status, 200);
});

test("a request works new games for a set time, answers with what it has and says how many are left; the next goes on from there", async () => {
  const dir = join(tmp("replay-budget"), "play");
  for (const name of ["nba_DEN_GSW_2026-12-10", "nba_HOU_LAC_2026-12-10", "nba_MIN_SAC_2026-12-10"]) shortGame(dir, name);
  // each look at the clock is ten seconds on: the first game of a request is always worked, the next finds its 5 seconds spent
  let at = 0;
  const work = new PlayWork(dir, { budgetMs: 5_000, clock: () => (at += 10_000) });
  const ask = async (): Promise<[number, string | undefined]> => {
    const r = await work.answer("/api/play/summary", new URLSearchParams({ days: "3" }), Date.now());
    return [(r.body.games as unknown[]).length, r.body.leftOut as string | undefined];
  };
  assert.deepEqual(await ask(), [1, "2 games are not worked yet and not in these figures: a request works for 5 seconds and keeps what it worked, so ask again and the rest are added"]);
  assert.deepEqual(await ask(), [2, "1 game is not worked yet and not in these figures: a request works for 5 seconds and keeps what it worked, so ask again and the rest are added"]);
  assert.deepEqual(await ask(), [3, undefined]);
  // all held now: no time is needed
  assert.deepEqual(await ask(), [3, undefined]);
});

test("the keeper works the page and the record's data on the replay's thread; should it fail while a game is being read the request is refused and not worked here, and with no game being read it is worked here", async () => {
  const dataDir = tmp("keeper-replay");
  shortGame(join(dataDir, "play"));
  let now = T0 - PLAY_LEAD_MS;
  let fails = "";
  let stopped = 0;
  const asked: string[] = [];
  const replay: ReplayReader = {
    answer: async (path, params) => {
      asked.push(`${path}?${params}`);
      if (fails) throw new Error(fails);
      return { status: 200, body: { ok: true, from: "the thread" } };
    },
    stop: async () => void (stopped += 1),
    health: () => ({ running: true, starts: 1, requests: asked.length, failed: 0 }),
  };
  let board: Game[] = [gameAt(T0)];
  const keeper = new PlayKeeper({ dataDir, play: { sources: [handSource()] }, cryptocomFee: { theta: 0, flatCents: 2 }, cryptocom: { source: null }, now: () => now, log: () => {}, replay, board: async (_n, health) => ((health.kalshi = { ok: true, ms: 5 }), board) });
  await keeper.cycle(now);
  assert.equal(keeper.state(now).state, "keeping");

  // worked on the thread, and what is being read now is answered here without it
  const summary = await ask(keeper, KEEPER_KEY, `/api/play/summary?k=${KEEPER_KEY}&days=2`);
  assert.deepEqual([summary.status, JSON.parse(summary.body), asked], [200, { ok: true, from: "the thread" }, ["/api/play/summary?k=a-recorder-key-0123456789&days=2"]]);
  const list = await ask(keeper, KEEPER_KEY, `/api/play?k=${KEEPER_KEY}`);
  assert.deepEqual([list.status, asked.length, (JSON.parse(list.body) as { games: unknown[] }).games.length], [200, 1, 1]);
  assert.deepEqual((keeper.health(now) as { replay: unknown }).replay, { workedOn: "a thread of its own", running: true, starts: 1, requests: 1, failed: 0 });

  // the thread fails while a game is being read: refused in words, never worked on the recorder's own thread
  fails = "the replay's thread stopped: Worker terminated due to reaching memory limit: JS heap out of memory";
  const refused = await ask(keeper, KEEPER_KEY, `/api/play/summary?k=${KEEPER_KEY}`);
  assert.equal(refused.status, 503);
  assert.match((JSON.parse(refused.body) as { error: string }).error, /^The replay could not be worked \(the replay's thread stopped: .*memory.*\)\. It is not worked on the recorder's own thread while a game is being read; ask again\.$/);
  const page = await ask(keeper, KEEPER_KEY, `/play?k=${KEEPER_KEY}`);
  assert.match(page.body, /The replay could not be worked/);

  // no game being read: nothing to hold up, so it is worked here
  board = [];
  now = T0 + 7 * 3_600_000;
  await keeper.cycle(now);
  assert.equal(keeper.state(now).state, "idle");
  const here = await ask(keeper, KEEPER_KEY, `/api/play/summary?k=${KEEPER_KEY}&days=14`);
  assert.equal(here.status, 200);
  assert.equal((JSON.parse(here.body) as { summary: { games: number } }).summary.games, 1);

  keeper.stop();
  assert.equal(stopped, 1);
  // a keeper given no thread says where the replay is worked
  const plain = new PlayKeeper({ dataDir: tmp("keeper-plain"), play: { sources: [handSource()] }, cryptocomFee: { theta: 0, flatCents: 2 }, cryptocom: { source: null }, now: () => now, log: () => {}, board: async () => [] });
  assert.deepEqual((plain.health(now) as { replay: unknown }).replay, { workedOn: "the recorder's own thread" });
});

test("the archive is proved at the start: a few bytes written and read back; a key the bucket refuses is said at once, once, and tested again at each pass", async (t) => {
  const b = await bucket();
  t.after(() => b.close());
  let now = T0;
  const logs: string[] = [];
  const good = new PlayArchive(b.target, tmp("prove"), { now: () => now, log: (l) => logs.push(l) });
  assert.equal(good.unproven(), true);
  assert.equal(await good.prove(), true);
  const object = `play/${ARCHIVE_CHECK_OBJECT}`;
  assert.deepEqual(b.calls, [`PUT /games-bucket/${object}`, `HEAD /games-bucket/${object}`]);
  assert.equal(b.objects.get(object)!.body.toString(), `the play recorder's test of this bucket, ${new Date(T0).toISOString()}\n`);
  assert.deepEqual([good.unproven(), good.health().check], [false, { ok: true, at: new Date(T0).toISOString(), what: "a test object was written and read back" }]);
  assert.match(logs.join("\n"), /the bucket took a test object and gave it back: 127\.0\.0\.1:\d+\/games-bucket\/play\/_check\/recorder\.txt/);
  // the test object is not a game: nothing is held
  assert.equal(good.health().held, 0);

  // the wrong secret: refused, with what that most often means, and never the secret itself
  const bad = new PlayArchive({ ...b.target, secretAccessKey: "not-the-secret" }, tmp("prove-bad"), { now: () => now, log: (l) => logs.push(l) });
  assert.equal(await bad.prove(), false);
  assert.deepEqual(bad.health().check, { ok: false, at: new Date(T0).toISOString(), problem: "PUT answered 403 (the key is refused for this bucket, or this machine's clock is off)", again: "at the next pass" });
  assert.doesNotMatch(JSON.stringify(bad.health()) + logs.join("\n"), /not-the-secret|stand-in-secret/);
  // still to be proved: the next pass tests it again, and the same answer is not logged a second time
  assert.equal(bad.unproven(), true);
  now += 600_000;
  assert.equal(await bad.prove(), false);
  assert.equal((bad.health().check as { at: string }).at, new Date(now).toISOString());
  assert.equal(logs.filter((l) => /the test of the bucket failed/.test(l)).length, 1);

  // a bucket that is not there
  const nowhere = new PlayArchive({ ...b.target, bucket: "no-such-bucket" }, tmp("prove-nowhere"), { now: () => now, log: () => {} });
  assert.equal(await nowhere.prove(), false);
  assert.equal((nowhere.health().check as { problem: string }).problem, "PUT answered 404 (no bucket of that name at this address)");

  // a store that keeps less than it was sent does not pass
  b.truncate = true;
  const short = new PlayArchive(b.target, tmp("prove-short"), { now: () => now, log: () => {} });
  assert.equal(await short.prove(), false);
  assert.match((short.health().check as { problem: string }).problem, /after the PUT the bucket holds \d+ bytes, not the \d+ sent/);
  b.truncate = false;

  // every request asks for the object as it is stored, and that is not among the headers signed: asked any other
  // way, R2 says no size on a HEAD
  assert.deepEqual([b.encodings.length > 6, [...new Set(b.encodings)]], [true, ["identity"]]);
  // a bucket that says no size all the same is not taken to hold nothing, and does not pass: said as what it is
  b.noLength = true;
  const silent = new PlayArchive(b.target, tmp("prove-silent"), { now: () => now, log: () => {} });
  assert.equal(await silent.prove(), false);
  assert.equal((silent.health().check as { problem: string }).problem, "after the PUT the bucket did not say how many bytes it holds (its answer to the HEAD has no Content-Length)");
  b.noLength = false;
  assert.equal(await silent.prove(), true);
  // a size that is right over a body that is not what was sent
  const stored = b.objects.get(object)!;
  b.objects.set(object, { body: stored.body, meta: "0".repeat(64) });
  const other = new PlayArchive(b.target, tmp("prove-other"), { now: () => now, log: () => {} });
  const put = b.objects.set.bind(b.objects);
  b.objects.set = (name, o) => put(name, { body: o.body, meta: "0".repeat(64) });
  assert.equal(await other.prove(), false);
  assert.equal((other.health().check as { problem: string }).problem, "after the PUT the bucket holds the object under another SHA-256 than the one sent");
  b.objects.set = put;
});

// ---------------------------------------------------------------------------
// the time ahead (playRecorder.ts): a league read from hours before its start
// ---------------------------------------------------------------------------

test("the keeper with a time ahead: the board is read further ahead for that league alone, a game in its time ahead is given to Kalshi's and Polymarket US's readers and to nothing else, and it is not a game being read", async () => {
  const HOUR = 3_600_000;
  // ---- how far ahead the board is read: the time ahead and six hours, for the league that has one ----
  assert.deepEqual(keeperHorizonsOf(undefined, KEEPER_HORIZON_MS), {});
  assert.deepEqual(keeperHorizonsOf({ NFL: 36 * HOUR }, KEEPER_HORIZON_MS), { nfl: 36 * HOUR + KEEPER_AHEAD_MARGIN_MS });
  // never less than the board's own horizon, and no further than a time ahead may be
  assert.deepEqual(keeperHorizonsOf({ nba: 2 * HOUR, nfl: 1000 * HOUR }, KEEPER_HORIZON_MS), { nba: KEEPER_HORIZON_MS, nfl: 72 * HOUR + KEEPER_AHEAD_MARGIN_MS });

  // ---- Kalshi's games, read with that: football of the day after tomorrow is on the board, basketball of the same day is not ----
  const market = (ticker: string) => ({ ticker, status: "open", yes_bid_dollars: "0.48", yes_ask_dollars: "0.50", yes_sub_title: ticker.slice(-3) });
  const open: Record<string, object[]> = {
    KXNFLGAME: [market("KXNFLGAME-26NOV15DALNYG-DAL"), market("KXNFLGAME-26NOV15DALNYG-NYG"), market("KXNFLGAME-26NOV14BUFMIA-BUF"), market("KXNFLGAME-26NOV14BUFMIA-MIA")],
    KXNBAGAME: [market("KXNBAGAME-26NOV15DENGSW-DEN"), market("KXNBAGAME-26NOV15DENGSW-GSW"), market("KXNBAGAME-26NOV14LALBOS-LAL"), market("KXNBAGAME-26NOV14LALBOS-BOS")],
  };
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    const series = url.searchParams.get("series_ticker");
    return new Response(JSON.stringify(series ? { markets: open[series] ?? [] } : { series: { fee_type: "quadratic", fee_multiplier: 1 } }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  // 04:00 UTC on the 14th: the 14th's games are 13 hours off by the date, the 15th's 37
  const at = Date.parse("2026-11-14T04:00:00Z");
  const keys = async (horizonMsOf?: Record<string, number>): Promise<string[]> => (await readKalshiGames({ fetchImpl, nowMs: at, horizonMs: 14 * HOUR, horizonMsOf, depth: false })).map((g) => g.game.key).sort();
  assert.deepEqual(await keys(), ["nba:LAL:BOS:2026-11-14", "nfl:BUF:MIA:2026-11-14"]);
  assert.deepEqual(await keys(keeperHorizonsOf({ nfl: 36 * HOUR }, 14 * HOUR)), ["nba:LAL:BOS:2026-11-14", "nfl:BUF:MIA:2026-11-14", "nfl:DAL:NYG:2026-11-15"]);

  // ---- the keeper: a game three hours off, with a time ahead of four hours for its league ----
  const dataDir = tmp("keeper-ahead");
  const kalshi = { ...handSource("kalshi"), ahead: [] as string[] };
  kalshi.watch = (games: Game[], ahead: Game[] = []) => {
    kalshi.games = games.map((g) => g.key);
    kalshi.ahead = ahead.map((g) => g.key);
  };
  const novig = handSource("novig");
  const feed = handFeed();
  let now = T0 - 3 * HOUR;
  const keeper = new PlayKeeper({
    dataDir,
    play: { sources: [kalshi, novig], aheadMs: { nba: 4 * HOUR } },
    cryptocomFee: { theta: 0, flatCents: 2 },
    cryptocom: { source: feed },
    now: () => now,
    log: () => {},
    board: async (_nowMs, health, cache) => {
      health.kalshi = { ok: true, ms: 12 };
      cache.pairs.set(EVENT, PAIR);
      return [gameAt(T0)];
    },
  });
  await keeper.cycle(now);
  // Kalshi's reader has it as a game ahead; no other source, and Crypto.com's contracts are not watched for it
  assert.deepEqual([kalshi.ahead, kalshi.games, novig.games, feed.watched], [[KEY], [], [], []]);
  // it is not a game being read: the state is idle, and says the game is there
  assert.deepEqual(keeper.state(now), { state: "idle", why: "no game is within its window; 1 more is in its time ahead" });
  const play = keeper.health(now).play as { gamesBeingRead: number; gamesAhead: number; ahead: { games: string[]; hoursBeforeTheStart: unknown } };
  assert.deepEqual([play.gamesBeingRead, play.gamesAhead, play.ahead.games, play.ahead.hoursBeforeTheStart], [0, 1, [KEY], { nba: 4 }]);
  // its file is one being written: no card is made of it and it is not sent to the archive as a finished game
  assert.equal(keeper.recorder.watchingFile("nba_DEN_GSW_2026-12-10"), true);
  // ten minutes before the start it is a game being read, by every source and with its Crypto.com contracts
  now = T0 - PLAY_LEAD_MS;
  await keeper.cycle(now);
  assert.deepEqual([kalshi.ahead, kalshi.games, novig.games, feed.watched, keeper.state(now)], [[], [KEY], [KEY], ["NBAWIN-DEN", "NBAWIN-GSW"], { state: "keeping", why: "1 game being read" }]);
  keeper.stop();
});

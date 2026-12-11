/**
 * THE PLAY RECORD'S COPY ELSEWHERE: each finished game's file, once it is gzipped, is put in a
 * bucket (any store that speaks the S3 API: Cloudflare R2, Amazon S3, Backblaze B2), so the
 * record does not live on one disk alone and no game has to be deleted to make room.
 *
 * What "held" means here: the bucket answered a HEAD for the object with the same size and the
 * same SHA-256 this process worked out from the file on its disk. Only then is the game written
 * into the manifest (archive.json beside the files), and only a game in the manifest may be
 * removed from the disk when its days are up (playRecord.ts). The store checks the body
 * against the signed SHA-256 on the way in as well.
 *
 * A game is sent once. A file that changed since (a game written to again) is sent again and
 * replaces the object. An object found already there with the same SHA-256 (the manifest was
 * lost with a disk) is not sent again.
 *
 * The card of each finished game (playCard.ts) is copied the same way, as
 * <prefix>/cards/<the game's date>/<file name>.card.json: a card is what is left of a game
 * once its file has gone, so it should not live on one disk either. A card made again is sent
 * again and replaces the object. Nothing waits on a card being held: no file's removal
 * depends on it.
 *
 * Requests are signed by hand (AWS Signature Version 4, path-style addresses) so the service
 * takes on no package for it. The key is never logged and never in a health line.
 *
 * Write-only to the bucket, read-only to the venues: nothing here can place an order.
 */

import { createHash, createHmac } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { PlayFile } from "./playRecord";

export interface ArchiveTarget {
  /** the store's address, scheme and host, with no bucket in it: https://<account>.r2.cloudflarestorage.com */
  endpoint: string;
  bucket: string;
  /** the region the signature names: "auto" for R2, the bucket's own for Amazon S3 */
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  /** what every object's name starts with, no slash at either end */
  prefix: string;
}

/**
 * The archive as the environment gives it. Off, with no word of complaint, when none of it is
 * set; off with the reason when some of it is.
 *   PLAY_ARCHIVE_ENDPOINT            https://<account>.r2.cloudflarestorage.com, https://s3.us-east-1.amazonaws.com
 *   PLAY_ARCHIVE_BUCKET              the bucket's name
 *   PLAY_ARCHIVE_ACCESS_KEY_ID       a key that may write objects in that bucket, and nothing more
 *   PLAY_ARCHIVE_SECRET_ACCESS_KEY
 *   PLAY_ARCHIVE_REGION              "auto" when unset (R2); Amazon S3 needs the bucket's region
 *   PLAY_ARCHIVE_PREFIX              "play" when unset
 */
export function archiveFromEnv(env: NodeJS.ProcessEnv = process.env): { target: ArchiveTarget | null; problem: string | null } {
  const get = (name: string): string => (env[name] ?? "").trim();
  const names = ["PLAY_ARCHIVE_ENDPOINT", "PLAY_ARCHIVE_BUCKET", "PLAY_ARCHIVE_ACCESS_KEY_ID", "PLAY_ARCHIVE_SECRET_ACCESS_KEY"];
  const missing = names.filter((n) => !get(n));
  if (missing.length === names.length) return { target: null, problem: null };
  if (missing.length) return { target: null, problem: `${missing.join(" and ")} ${missing.length === 1 ? "is" : "are"} not set: the archive needs an endpoint, a bucket and both halves of a key, and stays off` };
  let url: URL;
  try {
    url = new URL(get("PLAY_ARCHIVE_ENDPOINT"));
  } catch {
    return { target: null, problem: "PLAY_ARCHIVE_ENDPOINT is not an address: the archive stays off" };
  }
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) return { target: null, problem: "PLAY_ARCHIVE_ENDPOINT must start with https://: the archive stays off" };
  if (url.pathname !== "/" || url.search) return { target: null, problem: "PLAY_ARCHIVE_ENDPOINT must be the store's address alone, with no bucket or path after it: the archive stays off" };
  const bucket = get("PLAY_ARCHIVE_BUCKET");
  if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket)) return { target: null, problem: "PLAY_ARCHIVE_BUCKET is not a bucket name: the archive stays off" };
  const prefix = (get("PLAY_ARCHIVE_PREFIX") || "play").replace(/^\/+|\/+$/g, "");
  if (!/^[A-Za-z0-9._/-]+$/.test(prefix)) return { target: null, problem: "PLAY_ARCHIVE_PREFIX may hold letters, digits, dots, dashes, underscores and slashes only: the archive stays off" };
  return { target: { endpoint: url.origin, bucket, region: get("PLAY_ARCHIVE_REGION") || "auto", accessKeyId: get("PLAY_ARCHIVE_ACCESS_KEY_ID"), secretAccessKey: get("PLAY_ARCHIVE_SECRET_ACCESS_KEY"), prefix }, problem: null };
}

// ---------------------------------------------------------------------------
// the signature
// ---------------------------------------------------------------------------

const sha256Hex = (data: Buffer | string): string => createHash("sha256").update(data).digest("hex");
const hmac = (key: Buffer | string, data: string): Buffer => createHmac("sha256", key).update(data).digest();

/** One path segment as the signature wants it: everything but letters, digits and - . _ ~ as %XX. */
export const s3Encode = (segment: string): string => encodeURIComponent(segment).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

export interface SignedRequest {
  method: string;
  /** the path as it is sent, each segment already encoded */
  path: string;
  /** the query as it is sent, names in order; "" for none */
  query?: string;
  /** every header to sign, host among them; names in any case */
  headers: Record<string, string>;
  /** the body's SHA-256 in hex, as x-amz-content-sha256 carries it */
  payloadHash: string;
}

/**
 * The Authorization header of AWS Signature Version 4 for one S3 request. `amzDate` is
 * YYYYMMDDTHHMMSSZ, the same value the x-amz-date header carries.
 */
export function signV4(req: SignedRequest, cred: { accessKeyId: string; secretAccessKey: string; region: string }, amzDate: string): string {
  const headers = Object.entries(req.headers)
    .map(([k, v]) => [k.toLowerCase(), v.trim().replace(/\s+/g, " ")] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const signedHeaders = headers.map(([k]) => k).join(";");
  const canonical = [req.method, req.path, req.query ?? "", ...headers.map(([k, v]) => `${k}:${v}`), "", signedHeaders, req.payloadHash].join("\n");
  const day = amzDate.slice(0, 8);
  const scope = `${day}/${cred.region}/s3/aws4_request`;
  const toSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256Hex(canonical)].join("\n");
  const key = hmac(hmac(hmac(hmac(`AWS4${cred.secretAccessKey}`, day), cred.region), "s3"), "aws4_request");
  return `AWS4-HMAC-SHA256 Credential=${cred.accessKeyId}/${scope},SignedHeaders=${signedHeaders},Signature=${createHmac("sha256", key).update(toSign).digest("hex")}`;
}

const EMPTY_SHA256 = sha256Hex("");

/** How what the bucket holds differs from what was sent, in words; null when it is the same. */
function differs(there: { bytes: number | null; sha256: string } | null, bytes: number, sha256: string): string | null {
  if (!there) return "does not hold the object";
  if (there.bytes === null) return "did not say how many bytes it holds (its answer to the HEAD has no Content-Length)";
  if (there.bytes !== bytes) return `holds ${there.bytes} bytes, not the ${bytes} sent`;
  if (there.sha256 !== sha256) return "holds the object under another SHA-256 than the one sent";
  return null;
}
const amzDateOf = (ms: number): string => new Date(ms).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");

// ---------------------------------------------------------------------------
// the archive
// ---------------------------------------------------------------------------

export interface ArchiveEntry {
  /** the object's name in the bucket */
  object: string;
  bytes: number;
  sha256: string;
  /** when the bucket was last seen to hold it */
  at: string;
}

export interface PlayArchiveOptions {
  fetchImpl?: typeof fetch;
  now?: () => number;
  log?: (line: string) => void;
  /** the host's disk guard, for the manifest */
  guard?: (what: string, write: () => void) => boolean;
  /** how long one request may take */
  timeoutMs?: number;
}

export const ARCHIVE_MANIFEST = "archive.json";
/** the few bytes written and read back to prove the key and the bucket, under the prefix */
export const ARCHIVE_CHECK_OBJECT = "_check/recorder.txt";
export const ARCHIVE_RETRY_MIN_MS = 60_000;
export const ARCHIVE_RETRY_MAX_MS = 3_600_000;
const told = (err: unknown): string => String((err as Error)?.message ?? err).slice(0, 160);
/** What a refusal most often means, for whoever reads /healthz. */
const hint = (status: number, put: boolean): string => (status === 403 ? " (the key is refused for this bucket, or this machine's clock is off)" : status === 404 && put ? " (no bucket of that name at this address)" : "");

/** The object a game's file is kept as: <prefix>/<the game's date>/<file name>. */
export function archiveObjectOf(prefix: string, f: Pick<PlayFile, "name" | "path">): string {
  const date = /_(\d{4}-\d{2}-\d{2})$/.exec(f.name)?.[1] ?? "undated";
  return `${prefix}/${date}/${basename(f.path)}`;
}

export class PlayArchive {
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly log: (line: string) => void;
  private readonly guard: (what: string, write: () => void) => boolean;
  private readonly timeoutMs: number;
  private readonly host: string;
  private entries = new Map<string, ArchiveEntry>();
  /** the cards the bucket holds, each with when the file sent was written */
  private cards = new Map<string, ArchiveEntry & { mtimeMs: number }>();
  private loaded = false;
  private busy = false;
  private sent = 0;
  private found = 0;
  private failed = 0;
  private lastError = "";
  private lastSentAt = 0;
  private waitMs = 0;
  private notBefore = 0;
  private manifestUnsaved = false;
  private check: { ok: boolean; at: number; problem?: string } | null = null;

  constructor(
    private readonly target: ArchiveTarget,
    private readonly dir: string,
    opts: PlayArchiveOptions = {},
  ) {
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.now = opts.now ?? Date.now;
    this.log = opts.log ?? ((line) => console.log(line));
    this.guard =
      opts.guard ??
      ((_what, write) => {
        write();
        return true;
      });
    this.timeoutMs = opts.timeoutMs ?? 120_000;
    this.host = new URL(target.endpoint).host;
  }

  private load(): void {
    if (this.loaded) return;
    this.loaded = true;
    const path = join(this.dir, ARCHIVE_MANIFEST);
    if (!existsSync(path)) return;
    try {
      const raw = JSON.parse(readFileSync(path, "utf8")) as { files?: Record<string, ArchiveEntry>; cards?: Record<string, ArchiveEntry & { mtimeMs: number }> };
      for (const [name, e] of Object.entries(raw.files ?? {})) {
        if (e && typeof e.object === "string" && Number.isFinite(e.bytes) && typeof e.sha256 === "string") this.entries.set(name, e);
      }
      for (const [name, e] of Object.entries(raw.cards ?? {})) {
        if (e && typeof e.object === "string" && Number.isFinite(e.bytes) && Number.isFinite(e.mtimeMs) && typeof e.sha256 === "string") this.cards.set(name, e);
      }
    } catch (err) {
      // a manifest that cannot be read holds nothing: each object is asked for again and found there
      this.log(`[play-archive] the manifest could not be read (${told(err)}); every game is checked against the bucket again`);
    }
  }

  private save(): void {
    const sorted = <T>(m: Map<string, T>): Record<string, T> => Object.fromEntries([...m].sort(([a], [b]) => (a < b ? -1 : 1)));
    const body = JSON.stringify({ v: 1, bucket: this.target.bucket, files: sorted(this.entries), ...(this.cards.size ? { cards: sorted(this.cards) } : {}) });
    this.manifestUnsaved = !this.guard(`play/${ARCHIVE_MANIFEST}`, () => writeFileSync(join(this.dir, ARCHIVE_MANIFEST), body));
  }

  /** Does the bucket hold this file as it stands on the disk now. */
  holds(f: Pick<PlayFile, "name" | "bytes" | "gz">): boolean {
    this.load();
    const e = this.entries.get(f.name);
    return Boolean(e && f.gz && e.bytes === f.bytes);
  }

  private async call(method: "PUT" | "HEAD", object: string, body: Buffer | null, more: Record<string, string> = {}): Promise<Response> {
    const path = `/${this.target.bucket}/${object.split("/").map(s3Encode).join("/")}`;
    const payloadHash = body ? sha256Hex(body) : EMPTY_SHA256;
    const amzDate = amzDateOf(this.now());
    const headers: Record<string, string> = { host: this.host, "x-amz-content-sha256": payloadHash, "x-amz-date": amzDate, ...more };
    const authorization = signV4({ method, path, headers, payloadHash }, this.target, amzDate);
    const { host: _host, ...sentHeaders } = headers;
    // Asked for as it is stored. A client that takes gzip is answered by Cloudflare's edge (R2) as if
    // the object were compressed on the way, and a HEAD so answered carries no Content-Length: the
    // size the bucket holds could not be read. Not among the signed headers: a proxy may rewrite it.
    return this.fetchImpl(`${this.target.endpoint}${path}`, { method, headers: { ...sentHeaders, "accept-encoding": "identity", authorization }, body: (body ?? undefined) as BodyInit | undefined, signal: AbortSignal.timeout(this.timeoutMs) });
  }

  /**
   * What the bucket holds under this name: its size and the SHA-256 it was stored with; null
   * when it is not there. `bytes` is null when the bucket's answer did not say a size: that is
   * not a size of nothing.
   */
  private async stored(object: string): Promise<{ bytes: number | null; sha256: string } | null> {
    const res = await this.call("HEAD", object, null);
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`HEAD answered ${res.status}${hint(res.status, false)}`);
    const length = res.headers.get("content-length");
    return { bytes: length === null || length === "" || !Number.isFinite(Number(length)) ? null : Number(length), sha256: res.headers.get("x-amz-meta-sha256") ?? "" };
  }

  /** Is the test of the key and the bucket still to be made (or to be made again after it failed). */
  unproven(): boolean {
    return !this.check?.ok && !this.busy;
  }

  /**
   * Prove the key and the bucket before a game depends on them: a few bytes are written under
   * `<prefix>/_check/` and the bucket is asked what it holds. The first real send is an hour
   * after the first game ends; a wrong bucket name or a key without the right to write should
   * be known at the start, not then. The object is written over at each start and is a few
   * dozen bytes. Never throws. While it fails it is made again by each pass of the record's
   * housekeeping (every ten minutes on the recorder that runs alone).
   */
  async prove(): Promise<boolean> {
    const at = this.now();
    const object = `${this.target.prefix}/${ARCHIVE_CHECK_OBJECT}`;
    const body = Buffer.from(`the play recorder's test of this bucket, ${new Date(at).toISOString()}\n`);
    const sha256 = sha256Hex(body);
    try {
      const res = await this.call("PUT", object, body, { "content-type": "text/plain", "x-amz-meta-sha256": sha256 });
      if (!res.ok) throw new Error(`PUT answered ${res.status}${hint(res.status, true)}`);
      const there = await this.stored(object);
      const wrong = differs(there, body.length, sha256);
      if (wrong) throw new Error(`after the PUT the bucket ${wrong}`);
      this.check = { ok: true, at };
      this.log(`[play-archive] the bucket took a test object and gave it back: ${this.host}/${this.target.bucket}/${object}`);
      return true;
    } catch (err) {
      const first = !this.check || this.check.ok || this.check.problem !== told(err);
      this.check = { ok: false, at, problem: told(err) };
      // said once for each answer the bucket gives, not at every pass
      if (first) this.log(`[play-archive] the test of the bucket failed (${this.check.problem}): a game cannot be sent while the bucket answers so. It is tested again at each pass`);
      return false;
    }
  }

  /** Put a file in the bucket under `object` unless it is there already, and have the bucket say it holds those bytes. */
  private async put(path: string, object: string, contentType: string): Promise<{ how: "sent" | "found"; entry: ArchiveEntry }> {
    const body = readFileSync(path);
    const sha256 = sha256Hex(body);
    let how: "sent" | "found" = "found";
    let there = await this.stored(object);
    if (differs(there, body.length, sha256)) {
      const res = await this.call("PUT", object, body, { "content-type": contentType, "x-amz-meta-sha256": sha256 });
      if (!res.ok) throw new Error(`PUT answered ${res.status}${hint(res.status, true)}`);
      how = "sent";
      there = await this.stored(object);
      const wrong = differs(there, body.length, sha256);
      if (wrong) throw new Error(`after the PUT the bucket ${wrong}`);
    }
    return { how, entry: { object, bytes: body.length, sha256, at: new Date(this.now()).toISOString() } };
  }

  private async one(f: PlayFile): Promise<"sent" | "found"> {
    const { how, entry } = await this.put(f.path, archiveObjectOf(this.target.prefix, f), "application/gzip");
    this.entries.set(f.name, entry);
    this.save();
    return how;
  }

  /**
   * Send the cards the bucket does not hold as they stand (playCard.ts), `most` a pass at the
   * most. A card is held when the bucket said it holds the file of that size written at that
   * time; one made again since is sent again. Shares the games' wait after a failure, never
   * overlaps a pass and never throws.
   */
  async passCards(cards: Array<{ name: string; path: string; bytes: number; mtimeMs: number }>, most = 12): Promise<{ sent: number; found: number; failed: number }> {
    const done = { sent: 0, found: 0, failed: 0 };
    if (this.busy) return done;
    this.load();
    if (this.now() < this.notBefore) return done;
    const due = cards.filter((c) => {
      const e = this.cards.get(c.name);
      return !e || e.bytes !== c.bytes || e.mtimeMs !== c.mtimeMs;
    });
    if (!due.length) return done;
    this.busy = true;
    try {
      for (const c of due.sort((a, b) => a.mtimeMs - b.mtimeMs).slice(0, most)) {
        try {
          const date = /_(\d{4}-\d{2}-\d{2})$/.exec(c.name)?.[1] ?? "undated";
          const { how, entry } = await this.put(c.path, `${this.target.prefix}/cards/${date}/${basename(c.path)}`, "application/json");
          // written again between the listing and the read: not held as listed, and sent again by the next pass
          if (entry.bytes === c.bytes) this.cards.set(c.name, { ...entry, mtimeMs: c.mtimeMs });
          done[how] += 1;
          this.waitMs = 0;
          this.notBefore = 0;
        } catch (err) {
          done.failed += 1;
          this.failed += 1;
          this.lastError = `the card of ${c.name}: ${told(err)}`;
          this.waitMs = this.waitMs ? Math.min(ARCHIVE_RETRY_MAX_MS, this.waitMs * 2) : ARCHIVE_RETRY_MIN_MS;
          this.notBefore = this.now() + this.waitMs;
          this.log(`[play-archive] ${this.lastError}; the next try is in ${Math.round(this.waitMs / 60_000)} min`);
          break;
        }
      }
      if (done.sent || done.found) {
        if (this.lastError.startsWith("the card of ")) this.lastError = "";
        this.save();
      }
    } finally {
      this.busy = false;
    }
    if (done.sent || done.found) this.log(`[play-archive] ${done.sent} card${done.sent === 1 ? "" : "s"} sent${done.found ? `, ${done.found} found already there` : ""}; the bucket holds ${this.cards.size}`);
    return done;
  }

  /**
   * Send the gzipped games the bucket does not hold yet, `most` a pass at the most. Never
   * overlaps itself and never throws. After a failure the next try waits a minute, then two,
   * up to an hour; a game that lands ends the wait.
   */
  async pass(files: PlayFile[], most = 6): Promise<{ sent: number; found: number; failed: number }> {
    const done = { sent: 0, found: 0, failed: 0 };
    if (this.busy) return done;
    this.load();
    if (this.manifestUnsaved) this.save();
    const nowMs = this.now();
    if (nowMs < this.notBefore) return done;
    const due = files.filter((f) => f.gz && !this.holds(f)).sort((a, b) => a.mtimeMs - b.mtimeMs);
    if (!due.length) return done;
    this.busy = true;
    try {
      for (const f of due.slice(0, most)) {
        try {
          const how = await this.one(f);
          done[how] += 1;
          if (how === "sent") this.sent += 1;
          else this.found += 1;
          this.lastSentAt = this.now();
          this.lastError = "";
          this.waitMs = 0;
          this.notBefore = 0;
        } catch (err) {
          done.failed += 1;
          this.failed += 1;
          this.lastError = `${f.name}: ${told(err)}`;
          this.waitMs = this.waitMs ? Math.min(ARCHIVE_RETRY_MAX_MS, this.waitMs * 2) : ARCHIVE_RETRY_MIN_MS;
          this.notBefore = this.now() + this.waitMs;
          this.log(`[play-archive] ${this.lastError}; the next try is in ${Math.round(this.waitMs / 60_000)} min`);
          break;
        }
      }
    } finally {
      this.busy = false;
    }
    if (done.sent || done.found) this.log(`[play-archive] ${done.sent} game${done.sent === 1 ? "" : "s"} sent${done.found ? `, ${done.found} found already there` : ""}; the bucket holds ${this.entries.size}`);
    return done;
  }

  /** For /healthz. The address and the bucket, never the key. */
  health(files: PlayFile[] = []): Record<string, unknown> {
    this.load();
    const waiting = files.filter((f) => f.gz && !this.holds(f)).length;
    return {
      to: `${this.host}/${this.target.bucket}/${this.target.prefix}`,
      check: !this.check
        ? "not made yet"
        : this.check.ok
          ? { ok: true, at: new Date(this.check.at).toISOString(), what: "a test object was written and read back" }
          : { ok: false, at: new Date(this.check.at).toISOString(), problem: this.check.problem, again: "at the next pass" },
      held: this.entries.size,
      waiting,
      ...(this.cards.size ? { cardsHeld: this.cards.size } : {}),
      sentThisRun: this.sent,
      ...(this.found ? { foundAlreadyThere: this.found } : {}),
      failedThisRun: this.failed,
      lastLandedAt: this.lastSentAt ? new Date(this.lastSentAt).toISOString() : null,
      ...(this.lastError ? { lastError: this.lastError, nextTryAt: new Date(this.notBefore).toISOString() } : {}),
      ...(this.manifestUnsaved ? { manifest: "not written: the disk refused it; tried again on the next pass" } : {}),
    };
  }
}

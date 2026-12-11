/**
 * THE STANDING ENGINE: the instructions partners have set, the bids as they arrive, and the
 * signals that go out when a rule is met (standing.ts has the rule).
 *
 * It holds no account and sends no order. A partner sets an instruction for its customer's
 * ticket; the engine watches the contract's best bid; when the rule is met the partner is told
 * to sell and answers with what filled. Three ways a partner is told, by what it configures:
 *   webhook     `signalUrl`: the signal is POSTed there, signed (HMAC-SHA256 of the body under
 *               the partner's `secret`, header x-atticus-signature: sha256=<hex>). A 2xx is the
 *               receipt. The fill comes in the same answer ({filled, priceCents}) or later
 *               (POST /signals/<id>/result). A send that fails is tried again, the same signal
 *               id, a few seconds apart.
 *   pull        no `signalUrl`: the partner reads GET /signals?state=pending and posts results.
 *   simulated   the engine's own demonstration partner: the "fill" is the bid that was seen, up
 *               to its size. No venue is told anything. For showing the loop on live prices.
 *
 * A signal nobody answers in two minutes is closed as unanswered and its instruction is armed
 * again, so the rule fires again on a later bid; after five signals without a fill the
 * instruction stops. A signal received (2xx) with no fill reported in ten minutes stops the
 * instruction: the order may have been sent, so it is not sent twice.
 *
 * Kept on disk under the data dir: `state.json` (the instructions still watched or lately
 * ended, the last signals) and `log-<day>.jsonl`, a line for everything that happened (set,
 * signal, sent, answer, ended) with the level, the bid seen, the fill and the times. That log
 * is the record a pilot is measured on.
 */

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { FeeTerms } from "./analytics";
import type { BookTick } from "./bookWatch";
import type { LockQuote, PlanRecord } from "./lockNow";
import { applyAnswer, fillCashCents, instructionView, newInstruction, signalBody, step, type Action, type BackMode, type Instruction, type InstructionAsk, type Signal, type SignalAnswer } from "./standing";

export interface PartnerConfig {
  id: string;
  key: string;
  signalUrl?: string;
  secret?: string;
  /** how long the bid must stay at or under a loss limit before the close is sent, seconds */
  holdSec?: number;
  /** how stake back is taken when an ask says only `true` */
  backMode?: BackMode;
  simulated?: boolean;
}

export const PARTNER_KEY_MIN = 24;
/** the engine's own demonstration partner: no key opens it from outside */
export const DEMO_PARTNER = "demo";

/** Partners from SPORTS_STANDING_PARTNERS, a JSON list. What is wrong with it turns the partner API off and is said on /healthz. */
export function partnersFromEnv(raw: string | undefined): { partners: PartnerConfig[]; off?: string } {
  const text = (raw ?? "").trim();
  if (!text) return { partners: [], off: "SPORTS_STANDING_PARTNERS is not set" };
  let list: unknown;
  try {
    list = JSON.parse(text);
  } catch {
    return { partners: [], off: "SPORTS_STANDING_PARTNERS is not JSON" };
  }
  if (!Array.isArray(list)) return { partners: [], off: "SPORTS_STANDING_PARTNERS is not a list" };
  const partners: PartnerConfig[] = [];
  for (const x of list as Array<Record<string, unknown>>) {
    const id = typeof x?.id === "string" ? x.id.trim() : "";
    const key = typeof x?.key === "string" ? x.key.trim() : "";
    if (!/^[a-z0-9-]{2,40}$/.test(id) || id === DEMO_PARTNER) return { partners: [], off: `a partner's id must be 2 to 40 lower-case letters, digits or dashes, and not "${DEMO_PARTNER}"` };
    if (key.length < PARTNER_KEY_MIN) return { partners: [], off: `partner ${id}: its key is shorter than ${PARTNER_KEY_MIN} characters` };
    if (partners.some((p) => p.id === id || p.key === key)) return { partners: [], off: `partner ${id}: its id or key is used twice` };
    const signalUrl = typeof x.signalUrl === "string" && x.signalUrl.trim() ? x.signalUrl.trim() : undefined;
    if (signalUrl && !/^https:\/\//.test(signalUrl)) return { partners: [], off: `partner ${id}: signalUrl must start with https://` };
    const secret = typeof x.secret === "string" && x.secret.trim() ? x.secret.trim() : undefined;
    if (signalUrl && (!secret || secret.length < PARTNER_KEY_MIN)) return { partners: [], off: `partner ${id}: a signalUrl needs a secret of ${PARTNER_KEY_MIN} characters or more to sign with` };
    const holdSec = Number(x.holdSec);
    partners.push({ id, key, signalUrl, secret, ...(Number.isFinite(holdSec) && holdSec >= 0 && holdSec <= 600 ? { holdSec } : {}), ...(x.backMode === "signal" || x.backMode === "rest" ? { backMode: x.backMode } : {}) });
  }
  return partners.length ? { partners } : { partners, off: "SPORTS_STANDING_PARTNERS lists no partner" };
}

export const SIGNAL_TTL_MS = 2 * 60_000;
export const RESULT_TTL_MS = 10 * 60_000;
export const MAX_SIGNALS = 5;
/** A bid this old or newer is "the price now" when a new instruction is checked against it. */
export const BID_FRESH_MS = 60_000;
export const MAX_ACTIVE_PER_PARTNER = 2_000;
export const SEND_WAITS_MS: readonly number[] = [0, 2_000, 5_000, 15_000];
/** an ended instruction stays readable this long */
export const ENDED_KEPT_MS = 48 * 3_600_000;
export const SIGNALS_KEPT = 500;

export interface StandingOptions {
  dir: string;
  fee: FeeTerms;
  partners?: PartnerConfig[];
  /** why the partner API is off, when it is */
  off?: string;
  guard?: (what: string, write: () => void) => boolean;
  log?: (line: string) => void;
  fetchImpl?: typeof fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  newId?: (prefix: string) => string;
  /** the scheduled start of a contract's game, when this service lists it */
  startOf?: (contract: string) => number | null;
  /** whether the feed can watch a contract; not given, any contract is taken */
  listed?: (contract: string) => boolean;
  /** the record a plan's facts are read from */
  record?: () => PlanRecord;
  /** called when the list of contracts to watch may have changed */
  onChange?: () => void;
}

type Answer = { status: number; body: Record<string, unknown> };

export class StandingEngine {
  private readonly dir: string;
  readonly fee: FeeTerms;
  private readonly partners: PartnerConfig[];
  private readonly off: string;
  private readonly guard: (what: string, write: () => void) => boolean;
  private readonly log: (line: string) => void;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly newId: (prefix: string) => string;
  private readonly startOf: (contract: string) => number | null;
  private readonly listed: (contract: string) => boolean;
  /** the last bid the feed gave for a contract: what a new instruction is checked against */
  private readonly lastBids = new Map<string, { bid: number; t: number }>();
  private readonly record: () => PlanRecord;
  private readonly onChange: () => void;
  private readonly instructions = new Map<string, Instruction>();
  private readonly byContract = new Map<string, Set<string>>();
  private signals: Signal[] = [];
  private made = false;
  private ticks = 0;
  private lastTickMs = 0;
  private lastError = "";

  constructor(opts: StandingOptions) {
    this.dir = opts.dir;
    this.fee = { theta: opts.fee.theta, ...(opts.fee.flat ? { flat: opts.fee.flat } : {}) };
    this.partners = [...(opts.partners ?? []), { id: DEMO_PARTNER, key: "", simulated: true, backMode: "signal" }];
    this.off = opts.partners?.length ? "" : (opts.off ?? "no partner is configured");
    this.guard =
      opts.guard ??
      ((_what, write) => {
        write();
        return true;
      });
    this.log = opts.log ?? (() => {});
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.now = opts.now ?? Date.now;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.newId = opts.newId ?? ((prefix) => `${prefix}_${randomBytes(9).toString("base64url")}`);
    this.startOf = opts.startOf ?? (() => null);
    this.listed = opts.listed ?? (() => true);
    this.record = opts.record ?? (() => null);
    this.onChange = opts.onChange ?? (() => {});
  }

  // -------------------------------------------------------------------------
  // disk
  // -------------------------------------------------------------------------

  private write(what: string, write: () => void): boolean {
    return this.guard(`standing/${what}`, () => {
      if (!this.made) {
        mkdirSync(this.dir, { recursive: true });
        this.made = true;
      }
      write();
    });
  }

  private save(): void {
    const path = join(this.dir, "state.json");
    this.write("state.json", () => {
      writeFileSync(`${path}.tmp`, JSON.stringify({ v: 1, instructions: [...this.instructions.values()], signals: this.signals }));
      renameSync(`${path}.tmp`, path);
    });
  }

  private note(kind: string, data: Record<string, unknown>): void {
    const t = this.now();
    this.write("log", () => appendFileSync(join(this.dir, `log-${new Date(t).toISOString().slice(0, 10)}.jsonl`), `${JSON.stringify({ t, kind, ...data })}\n`));
  }

  /**
   * Start-up: what was being watched is watched again. A signal that was out when the service
   * stopped: one a partner reads for itself was never read, so its instruction watches again;
   * one on its way to a partner's address may have arrived, so it counts as received and is
   * never raised again. The partner can still report its fill. It never throws.
   */
  boot(): void {
    try {
      const path = join(this.dir, "state.json");
      if (!existsSync(path)) return;
      const raw = JSON.parse(readFileSync(path, "utf8")) as { v?: number; instructions?: Instruction[]; signals?: Signal[] };
      if (raw?.v !== 1) return;
      const nowMs = this.now();
      this.signals = Array.isArray(raw.signals) ? raw.signals : [];
      for (const ins of Array.isArray(raw.instructions) ? raw.instructions : []) {
        if (!ins?.id || !this.partners.some((p) => p.id === ins.partner)) continue;
        this.instructions.set(ins.id, ins);
      }
      for (const sig of this.signals) {
        if (sig.state !== "pending") continue;
        if (this.partners.find((p) => p.id === sig.partner)?.signalUrl) {
          sig.state = "sent";
          sig.note = "the service restarted while it was on its way: it may have been received";
          continue;
        }
        sig.state = "unanswered";
        sig.note = "the service restarted before it was read";
        const ins = this.instructions.get(sig.instruction);
        if (ins?.state === "signalled") this.rearm(ins, "the service restarted", nowMs);
      }
      this.reindex();
      this.sweep(nowMs);
    } catch (err) {
      this.lastError = `start-up: ${(err as Error).message.slice(0, 160)}`;
      this.log(`[sports-venues] standing engine: ${this.lastError}`);
    }
  }

  private reindex(): void {
    this.byContract.clear();
    for (const ins of this.instructions.values()) {
      if (ins.state !== "armed" && ins.state !== "signalled") continue;
      let set = this.byContract.get(ins.contract);
      if (!set) this.byContract.set(ins.contract, (set = new Set()));
      set.add(ins.id);
    }
    this.onChange();
  }

  // -------------------------------------------------------------------------
  // partners
  // -------------------------------------------------------------------------

  /** The partner a key belongs to; null for none. The demonstration partner has no key. */
  partnerOf(key: string | null | undefined): PartnerConfig | null {
    if (!key) return null;
    const given = Buffer.from(key);
    let found: PartnerConfig | null = null;
    for (const p of this.partners) {
      if (!p.key) continue;
      const own = Buffer.from(p.key);
      if (own.length === given.length && timingSafeEqual(own, given)) found = p;
    }
    return found;
  }

  demoPartner(): PartnerConfig {
    return this.partners.find((p) => p.id === DEMO_PARTNER) as PartnerConfig;
  }

  private active(partner: string): number {
    let n = 0;
    for (const ins of this.instructions.values()) if (ins.partner === partner && (ins.state === "armed" || ins.state === "signalled")) n += 1;
    return n;
  }

  // -------------------------------------------------------------------------
  // what a partner asks
  // -------------------------------------------------------------------------

  /** Set an instruction on a ticket. One per ticket: setting it again replaces the one being watched. */
  set(partner: PartnerConfig, ask: InstructionAsk): Answer {
    const nowMs = this.now();
    if (this.active(partner.id) >= MAX_ACTIVE_PER_PARTNER) return { status: 429, body: { ok: false, error: `${MAX_ACTIVE_PER_PARTNER} instructions are being watched for this partner already` } };
    const contract = typeof ask.contract === "string" ? ask.contract.trim() : "";
    if (contract && !this.listed(contract)) return { status: 404, body: { ok: false, error: "contract: not one this service can watch now" } };
    const start = this.startOf(contract);
    const seen = this.lastBids.get(contract);
    const bidNow = seen && nowMs - seen.t <= BID_FRESH_MS && (start === null || start <= nowMs) ? seen.bid : null;
    const made = newInstruction(ask, { id: this.newId("in"), partner: partner.id, nowMs, fee: this.fee, startMs: start, bidNow, holdMs: (partner.holdSec ?? 0) * 1000, backMode: partner.backMode, record: this.record() });
    if ("error" in made) return { status: 400, body: { ok: false, error: made.error } };
    const { instruction: ins, plan, notes, picked } = made;
    for (const old of this.instructions.values()) {
      if (old.partner === partner.id && old.ticket === ins.ticket && (old.state === "armed" || old.state === "signalled")) this.end(old, "stopped", "set again", nowMs);
    }
    this.instructions.set(ins.id, ins);
    this.note("set", { partner: partner.id, instruction: ins.id, ticket: ins.ticket, contract: ins.contract, qty: ins.qty, price: ins.price, back: ins.back, limit: ins.limit, holdMs: ins.holdMs, fromMs: ins.fromMs });
    this.reindex();
    this.save();
    return { status: 201, body: { ok: true, instruction: instructionView(ins, this.fee), limits: limitsView(plan), notes, ...(picked ? { picked } : {}) } };
  }

  get(partner: PartnerConfig, id: string): Answer {
    const ins = this.instructions.get(id);
    if (!ins || ins.partner !== partner.id) return { status: 404, body: { ok: false, error: "no such instruction" } };
    return { status: 200, body: { ok: true, instruction: instructionView(ins, this.fee), signals: this.signals.filter((s) => s.instruction === id).map((s) => signalView(s, this.fee)) } };
  }

  /** The partner says the instruction is over: the resting stake-back order filled, the customer cancelled, the position was sold. */
  done(partner: PartnerConfig, id: string, body: { why?: unknown }): Answer {
    const ins = this.instructions.get(id);
    if (!ins || ins.partner !== partner.id) return { status: 404, body: { ok: false, error: "no such instruction" } };
    const why = body.why === "stake_back_filled" ? "the stake came back" : body.why === "cancelled" ? "cancelled by the customer" : body.why === "sold" ? "the position was sold" : "";
    if (!why) return { status: 400, body: { ok: false, error: 'why: "stake_back_filled", "cancelled" or "sold"' } };
    if (ins.state === "armed" || ins.state === "signalled") {
      this.end(ins, body.why === "stake_back_filled" ? "done" : "stopped", why, this.now());
      this.reindex();
      this.save();
    }
    return { status: 200, body: { ok: true, instruction: instructionView(ins, this.fee) } };
  }

  /**
   * The signals a partner has not answered yet. Reading one counts as receiving it: from then
   * on it is never raised again under another id, and it stays listed until its fill is
   * reported, so a partner that reads the list twice sees the same signal twice and acts once.
   */
  pending(partner: PartnerConfig): Answer {
    const open = this.signals.filter((s) => s.partner === partner.id && (s.state === "pending" || s.state === "sent"));
    const nowMs = this.now();
    let changed = false;
    for (const sig of open) {
      if (sig.state !== "pending") continue;
      sig.state = "sent";
      sig.answeredMs = nowMs;
      this.note("sent", { signal: sig.id, how: "read by the partner", tookMs: nowMs - sig.createdMs });
      changed = true;
    }
    if (changed) this.save();
    return { status: 200, body: { ok: true, signals: open.map((s) => signalBody(s)) } };
  }

  /** The partner's answer to a signal: what filled, or that the order was refused. */
  result(partner: PartnerConfig, id: string, answer: SignalAnswer): Answer {
    const sig = this.signals.find((s) => s.id === id);
    if (!sig || sig.partner !== partner.id) return { status: 404, body: { ok: false, error: "no such signal" } };
    if (sig.state !== "pending" && sig.state !== "sent") return { status: 409, body: { ok: false, error: `this signal is already ${sig.state}`, signal: signalView(sig, this.fee) } };
    if (answer.rejected === undefined && answer.filled === undefined) return { status: 400, body: { ok: false, error: 'say what filled ({"filled": "12.50", "priceCents": 21}) or that the order was refused ({"rejected": "why"})' } };
    this.answered(sig, answer);
    return { status: 200, body: { ok: true, signal: signalView(sig, this.fee), instruction: this.instructions.has(sig.instruction) ? instructionView(this.instructions.get(sig.instruction) as Instruction, this.fee) : null } };
  }

  // -------------------------------------------------------------------------
  // bids in, signals out
  // -------------------------------------------------------------------------

  /** The contracts with an instruction being watched. */
  contracts(): string[] {
    return [...this.byContract.keys()];
  }

  /** A bid of one contract: every instruction on it is stepped, and a rule that is met becomes a signal. */
  onTick(tick: BookTick): void {
    this.ticks += 1;
    this.lastTickMs = tick.t;
    this.lastBids.set(tick.symbol, { bid: tick.bid, t: tick.t });
    const ids = this.byContract.get(tick.symbol);
    if (!ids) return;
    let changed = false;
    for (const id of [...ids]) {
      const ins = this.instructions.get(id);
      if (!ins) continue;
      if (tick.bid > 0) {
        ins.lastBid = tick.bid;
        ins.lastMs = tick.t;
      }
      const r = step(ins, tick, this.fee);
      ins.underSinceMs = r.underSinceMs;
      if (!r.action) continue;
      this.signal(ins, r.action);
      changed = true;
    }
    if (changed) this.save();
  }

  private signal(ins: Instruction, action: Action): void {
    const partner = this.partners.find((p) => p.id === ins.partner);
    if (!partner) return;
    const sig: Signal = { id: this.newId("sg"), instruction: ins.id, partner: ins.partner, ticket: ins.ticket, contract: ins.contract, action, cancelResting: action.kind === "close" && ins.back?.mode === "rest", state: "pending", createdMs: this.now(), attempts: 0 };
    ins.state = "signalled";
    ins.signals += 1;
    this.signals.push(sig);
    if (this.signals.length > SIGNALS_KEPT) this.signals = this.signals.slice(-SIGNALS_KEPT);
    this.note("signal", { partner: ins.partner, instruction: ins.id, signal: sig.id, action: action.kind, sell: action.sell, minPrice: action.minPrice, bid: action.bid, bidQty: action.bidQty, level: action.level, seenMs: action.atMs, underSinceMs: ins.underSinceMs });
    if (partner.simulated) {
      // the demonstration: the bid that was seen is the fill, up to its size
      const filled = Math.min(action.sell, action.bidQty);
      this.answered(sig, { filled: filled / 100, priceCents: action.bid / 100 }, "simulated: no order was sent anywhere");
    } else if (partner.signalUrl) void this.send(sig, partner);
  }

  private async send(sig: Signal, partner: PartnerConfig): Promise<void> {
    const body = JSON.stringify(signalBody(sig));
    const signature = createHmac("sha256", partner.secret ?? "").update(body).digest("hex");
    let last = "";
    for (const wait of SEND_WAITS_MS) {
      if (wait) await this.sleep(wait);
      if (sig.state !== "pending") return;
      sig.attempts += 1;
      try {
        const res = await this.fetchImpl(partner.signalUrl as string, {
          method: "POST",
          headers: { "content-type": "application/json", "x-atticus-signal": sig.id, "x-atticus-signature": `sha256=${signature}` },
          body,
          redirect: "error",
          signal: AbortSignal.timeout(8_000),
        });
        if (res.ok) {
          const answer = (await res.json().catch(() => null)) as SignalAnswer | null;
          if (sig.state !== "pending") return;
          if (answer && (answer.filled !== undefined || answer.rejected !== undefined)) this.answered(sig, answer);
          else {
            sig.state = "sent";
            sig.answeredMs = this.now();
            this.note("sent", { signal: sig.id, attempts: sig.attempts, tookMs: sig.answeredMs - sig.createdMs });
            this.save();
          }
          return;
        }
        last = `HTTP ${res.status}`;
      } catch (err) {
        last = (err as Error).message.slice(0, 120);
      }
    }
    if (sig.state === "pending") this.unanswered(sig, `the partner's address did not take it (${last})`);
  }

  private answered(sig: Signal, answer: SignalAnswer, note?: string): void {
    const ins = this.instructions.get(sig.instruction);
    const nowMs = this.now();
    if (!ins) {
      sig.state = "done";
      sig.answeredMs = nowMs;
      return;
    }
    applyAnswer(ins, sig, answer, nowMs, MAX_SIGNALS);
    if (note) sig.note = note;
    this.note("answer", { signal: sig.id, instruction: ins.id, state: sig.state, filled: sig.filled ?? 0, price: sig.price ?? null, cashCents: fillCashCents(sig, this.fee), tookMs: nowMs - sig.createdMs, note: sig.note ?? null, instructionState: ins.state });
    if (ins.state === "done" || ins.state === "stopped") this.note("ended", { instruction: ins.id, state: ins.state, why: ins.why });
    this.reindex();
    this.save();
  }

  private unanswered(sig: Signal, why: string): void {
    sig.state = "unanswered";
    sig.note = why;
    const nowMs = this.now();
    this.note("unanswered", { signal: sig.id, instruction: sig.instruction, why });
    const ins = this.instructions.get(sig.instruction);
    if (ins?.state === "signalled") this.rearm(ins, why, nowMs);
    this.reindex();
    this.save();
  }

  private rearm(ins: Instruction, why: string, nowMs: number): void {
    if (ins.signals >= MAX_SIGNALS) this.end(ins, "stopped", `${why}; ${ins.signals} signals sent without a fill`, nowMs);
    else {
      ins.state = "armed";
      ins.underSinceMs = null;
    }
  }

  private end(ins: Instruction, state: "done" | "stopped", why: string, nowMs: number): void {
    ins.state = state;
    ins.why = why;
    ins.endedMs = nowMs;
    for (const sig of this.signals) {
      if (sig.instruction === ins.id && (sig.state === "pending" || sig.state === "sent")) {
        sig.state = "unanswered";
        sig.note = `the instruction ended: ${why}`;
      }
    }
    this.note("ended", { instruction: ins.id, state, why });
  }

  /** The clock's part: signals nobody answered, instructions whose game is over, ended ones old enough to forget. */
  sweep(nowMs = this.now()): void {
    let changed = false;
    for (const sig of this.signals) {
      if (sig.state === "pending" && nowMs - sig.createdMs > SIGNAL_TTL_MS) {
        this.unanswered(sig, "no answer in two minutes");
        changed = true;
      } else if (sig.state === "sent" && nowMs - sig.createdMs > RESULT_TTL_MS) {
        sig.state = "unanswered";
        sig.note = "received, and no fill reported in ten minutes";
        const ins = this.instructions.get(sig.instruction);
        if (ins?.state === "signalled") this.end(ins, "stopped", "the partner received the signal and reported no fill: it is not sent twice", nowMs);
        changed = true;
      }
    }
    for (const ins of [...this.instructions.values()]) {
      if ((ins.state === "armed" || ins.state === "signalled") && nowMs > ins.untilMs) {
        this.end(ins, "stopped", "the game is over", nowMs);
        changed = true;
      } else if ((ins.state === "done" || ins.state === "stopped") && nowMs - (ins.endedMs ?? ins.setMs) > ENDED_KEPT_MS) {
        this.instructions.delete(ins.id);
        changed = true;
      }
    }
    if (changed) {
      this.reindex();
      this.save();
    }
  }

  /** A contract the venue no longer lists: nothing more will be seen on it. */
  gone(symbol: string): void {
    this.lastBids.delete(symbol);
    const ids = this.byContract.get(symbol);
    if (!ids) return;
    const nowMs = this.now();
    for (const id of ids) {
      const ins = this.instructions.get(id);
      if (ins) this.end(ins, "stopped", "the exchange no longer lists the contract", nowMs);
    }
    this.reindex();
    this.save();
  }

  // -------------------------------------------------------------------------
  // for the page and /healthz
  // -------------------------------------------------------------------------

  view(): { instructions: Array<Record<string, unknown> & { partner: string; lastBidCents: number | null; lastAt: string | null }>; signals: Array<Record<string, unknown>> } {
    return {
      instructions: [...this.instructions.values()]
        .sort((a, b) => b.setMs - a.setMs)
        .map((ins) => ({ ...instructionView(ins, this.fee), partner: ins.partner, lastBidCents: ins.lastBid ? ins.lastBid / 100 : null, lastAt: ins.lastMs ? new Date(ins.lastMs).toISOString() : null })),
      signals: [...this.signals].reverse().map((s) => ({ ...signalView(s, this.fee), partner: s.partner })),
    };
  }

  health(): Record<string, unknown> {
    const all = [...this.instructions.values()];
    return {
      // by id, never a key or an address
      partners: this.partners.filter((p) => !p.simulated).map((p) => `${p.id}: ${p.signalUrl ? "webhook" : "pull"}`),
      ...(this.off ? { partnerApi: `off: ${this.off}` } : { partnerApi: "on" }),
      watching: all.filter((i) => i.state === "armed" || i.state === "signalled").length,
      contracts: this.byContract.size,
      ended: all.filter((i) => i.state === "done" || i.state === "stopped").length,
      signals: this.signals.length,
      signalsOut: this.signals.filter((s) => s.state === "pending" || s.state === "sent").length,
      ticks: this.ticks,
      lastTickAt: this.lastTickMs ? new Date(this.lastTickMs).toISOString() : null,
      ...(this.lastError ? { lastError: this.lastError } : {}),
    };
  }
}

/** The loss-limit levels a ticket can have, with what the record says of each. */
export function limitsView(plan: NonNullable<LockQuote["plan"]>): Array<Record<string, unknown>> {
  return plan.limits.map((l) => ({
    percent: l.percent,
    atCents: l.atCents,
    keepsCents: l.floorCents,
    // of every hundred tickets bought near this price: how many fell this far, and how many of those went on to win
    record: l.facts ? { per100Fell: Math.round((l.facts.reached / l.facts.tickets) * 100), per100FellThenWon: Math.round((l.facts.won / l.facts.tickets) * 100), tickets: l.facts.tickets, games: l.facts.games } : null,
  }));
}

export function signalView(s: Signal, fee: FeeTerms): Record<string, unknown> {
  return {
    ...signalBody(s),
    state: s.state,
    attempts: s.attempts,
    ...(s.answeredMs ? { answeredAt: new Date(s.answeredMs).toISOString(), tookMs: s.answeredMs - s.createdMs } : {}),
    ...(s.filled !== undefined ? { filled: (s.filled / 100).toFixed(2) } : {}),
    ...(s.price ? { priceCents: s.price / 100, cashCents: fillCashCents(s, fee) } : {}),
    ...(s.note ? { note: s.note } : {}),
  };
}

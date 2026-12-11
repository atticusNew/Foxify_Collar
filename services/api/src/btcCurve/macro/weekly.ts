/**
 * The weekly grade: how the fair prices and the list did against Kalshi's settlements over
 * the last seven days, for the reader the feed is for.
 *
 * It adds no measurement. Every figure is grade.ts over the ladder lines this service stores,
 * cut three ways a trader can act on: by market, by the time left to the close, and by the
 * size on the book. Beside it, the trader's own fills when any were sent, held to settlement
 * and cut the same way.
 *
 * WHAT IT IS HONEST ABOUT. The list is paper: no order was placed, and each contract is taken
 * once at the price listed when it was first listed. A figure at the size listed is a sum over
 * sizes that stood on the book at one instant, not money that could all have been taken. The
 * errors are worked out over ladders, and ladders that settle on the same day lean on the same
 * move, so the true error is wider than the one given. Under FEW_LADDERS ladders a line is a
 * count and is given no reading. A fill is taken as it was sent (nothing here checks it against
 * Kalshi) and the list is paper: the two are never added.
 *
 * It carries results only: nothing of how a fair price is made (feed.ts).
 *
 * Reading a week of stored lines and asking Kalshi for the settlements takes a while, so the
 * grade is built off the request and kept: the first view starts the read and is told to come
 * back, and a view after that is served the kept grade while a new one is built.
 */

import { FEW_LADDERS, KALSHI_TIGHT_CENTS, gradeIndexes, verdictOf, type FillToGrade, type FillsGrade, type FlaggedCut, type GradeCut, type IndexGrade } from "./grade";
import type { AssetId, Tenor } from "./types";

export const WEEKLY_DAYS = 7;
/** a kept grade is served as it is for this long; after that the next view starts a new one */
const KEEP_MS = 15 * 60_000;
/** after a read that failed, the next one is not started sooner than this */
const RETRY_MS = 60_000;

export type WeeklyView = { state: "ready"; grade: IndexGrade; ageSec: number; refreshing: boolean } | { state: "reading"; since: string; progress: string } | { state: "failed"; error: string };

export interface WeeklyOptions {
  days?: number;
  clock?: () => number;
  keepMs?: number;
  fetchImpl?: typeof fetch;
  /** test seam: no pause between two requests to Kalshi */
  pauseMs?: number;
  log?: (line: string) => void;
}

/** The grade over the stored lines in `dir`, built off the request and kept. One read at a time. */
export class WeeklyGrade {
  readonly days: number;
  private kept: { grade: IndexGrade; atMs: number } | null = null;
  private running: { sinceMs: number; progress: string } | null = null;
  private failed: { error: string; atMs: number } | null = null;
  private readonly clock: () => number;
  private readonly keepMs: number;
  /** a trader's own fills of the days graded, asked for when a grade is built; none until one is given */
  fills: ((days: number) => Promise<FillToGrade[]>) | null = null;
  /** the read in progress, for a caller that wants to wait on it; null when none runs */
  pending: Promise<void> | null = null;

  constructor(
    private readonly dir: string,
    private readonly opts: WeeklyOptions = {},
  ) {
    this.days = Math.max(1, Math.floor(opts.days ?? WEEKLY_DAYS));
    this.clock = opts.clock ?? Date.now;
    this.keepMs = opts.keepMs ?? KEEP_MS;
  }

  private start(): void {
    const nowMs = this.clock();
    this.running = { sinceMs: nowMs, progress: "Starting." };
    const log = this.opts.log ?? ((line: string) => console.log(line));
    const told = (err: unknown): string => String((err as Error)?.message ?? err).slice(0, 200);
    this.pending = (async () => {
      let fills: FillToGrade[] = [];
      let fillsNote: string | null = null;
      try {
        fills = this.fills ? await this.fills(this.days) : [];
      } catch (err) {
        // the list is still graded: fills that could not be read are a note, not a failed grade
        fillsNote = `The fills could not be read for this grade (${told(err)}); the rest stands.`;
      }
      const grade = await gradeIndexes(this.dir, this.days, {
        nowMs,
        fetchImpl: this.opts.fetchImpl,
        pauseMs: this.opts.pauseMs,
        fills,
        progress: (words) => {
          if (this.running) this.running.progress = words;
        },
      });
      if (fillsNote) grade.notes.push(fillsNote);
      return grade;
    })()
      .then(
        (grade) => {
          this.kept = { grade, atMs: this.clock() };
          this.failed = null;
          log(`[indexes] weekly grade built over ${this.days} days in ${Math.round(grade.tookMs / 1000)}s`);
        },
        (err) => {
          this.failed = { error: told(err), atMs: this.clock() };
          log(`[indexes] the weekly grade could not be built: ${this.failed.error}`);
        },
      )
      .finally(() => {
        this.running = null;
        this.pending = null;
      });
  }

  view(): WeeklyView {
    const nowMs = this.clock();
    const fresh = this.kept !== null && nowMs - this.kept.atMs <= this.keepMs;
    const failedNow = this.failed && nowMs - this.failed.atMs < RETRY_MS ? this.failed : null;
    if (!this.running && !fresh && !failedNow) this.start();
    if (this.kept) return { state: "ready", grade: this.kept.grade, ageSec: Math.max(0, Math.round((nowMs - this.kept.atMs) / 1000)), refreshing: Boolean(this.running) };
    if (this.running) return { state: "reading", since: new Date(this.running.sinceMs).toISOString(), progress: this.running.progress };
    return { state: "failed", error: failedNow?.error ?? "The read did not start." };
  }
}

/* ---- what a partner's platform is handed ---- */

/** One line of the fair price against Kalshi's middle, in the feed's own words. */
export interface FairCut {
  /** contracts with a fair price, a Kalshi book tight enough to have a middle, and a result */
  contracts: number;
  ladders: number;
  /** mean squared error against the settlement, in probability squared: lower is better */
  fairError: number | null;
  kalshiError: number | null;
  /** fairError less kalshiError: under 0 the fair price was the closer one. `se` is over ladders, null with fewer than two */
  difference: { mean: number; se: number | null } | null;
  /** the share of the gap between the fair price and Kalshi's middle that the settlement gave the fair price: 1 all of it, 0 none */
  gapShare: { share: number; se: number | null } | null;
  /** the share of these contracts whose Kalshi middle sat inside the fair band */
  kalshiInsideBand: number | null;
  /** what it is fair to say of this line, in words */
  reading: string;
}
const fairCut = (c: GradeCut): FairCut => ({
  contracts: c.rows,
  ladders: c.ladders,
  fairError: c.brierFair,
  kalshiError: c.brierKalshi,
  difference: c.brierDiff,
  gapShare: c.slope ? { share: c.slope.beta, se: c.slope.se } : null,
  kalshiInsideBand: c.kalshiInsideBand,
  reading: verdictOf(c),
});

export interface PartnerGrade {
  type: "atticus.kalshi_grade";
  version: 1;
  builtAt: string;
  days: number;
  fromDay: string;
  toDay: string;
  /** stored readings graded, the first and the last */
  readings: number;
  firstAt: string | null;
  lastAt: string | null;
  ladders: IndexGrade["ladders"];
  /** what every figure under `listed` is, in one sentence */
  paper: string;
  /** the contracts listed outside their band, held to settlement after Kalshi's taker fee: cents a contract */
  listed: {
    all: FlaggedCut;
    buy: FlaggedCut;
    sell: FlaggedCut;
    byMarket: Array<{ id: AssetId; name: string } & FlaggedCut>;
    byTimeLeft: Array<{ timeLeft: string } & FlaggedCut>;
    bySize: Array<{ size: string } & FlaggedCut>;
  };
  /** the fair price against Kalshi's own middle price on the same contracts, by squared error (lower is better) */
  fairPrice: {
    all: FairCut;
    byMarket: Array<{ id: AssetId; name: string } & FairCut>;
    byKind: Array<{ tenor: Tenor } & FairCut>;
    byTimeLeft: Array<{ timeLeft: string } & FairCut>;
  };
  /** by fair price, cents: the mean fair price, what share paid, and Kalshi's mean middle price */
  calibration: Array<{ from: number; to: number; contracts: number; ladders: number; meanFairCents: number | null; paidCents: number | null; meanKalshiCents: number | null }>;
  /** your own fills held to settlement; null when none were sent in these days */
  fills: FillsGrade | null;
  notes: string[];
}

export const PAPER_WORDS = "Paper: no order was placed. Each contract listed outside its band is taken once, at the price listed, when it was first listed, and held to settlement after Kalshi's taker fee.";

export const GRADE_NOTES: readonly string[] = [
  "A figure at the size listed is a sum over sizes that stood on the book at one instant. It is not money that could all have been taken.",
  "Each error is worked out over ladders, since the contracts of one ladder share one settlement. Ladders that settle on the same day lean on the same move, so the true error is wider than the one given.",
  `Under ${FEW_LADDERS} ladders a line is a count, not a result, and is given no reading.`,
  `The fair price is set against Kalshi's middle price only where Kalshi's book is ${KALSHI_TIGHT_CENTS} cents wide or less: the middle of a wide book is not a price.`,
  "A fill is graded as it was sent to the fills address: it is not checked against Kalshi's own record. The list is paper. The two are never added together.",
];

export function partnerGrade(g: IndexGrade): PartnerGrade {
  return {
    type: "atticus.kalshi_grade",
    version: 1,
    builtAt: g.builtAt,
    days: g.days,
    fromDay: g.fromDay,
    toDay: g.toDay,
    readings: g.readings,
    firstAt: g.firstAt,
    lastAt: g.lastAt,
    ladders: g.ladders,
    paper: PAPER_WORDS,
    listed: { all: g.flagged.all, buy: g.flagged.buy, sell: g.flagged.sell, byMarket: g.flagged.byMarket, byTimeLeft: g.flagged.byTimeLeft, bySize: g.flagged.bySize },
    fairPrice: {
      all: fairCut(g.all),
      byMarket: g.byMarket.map((c) => ({ id: c.id, name: c.name, ...fairCut(c) })),
      byKind: g.byTenor.map((c) => ({ tenor: c.tenor, ...fairCut(c) })),
      byTimeLeft: g.byTimeLeft.map((c) => ({ timeLeft: c.timeLeft, ...fairCut(c) })),
    },
    calibration: g.calibration.filter((c) => c.rows > 0).map((c) => ({ from: c.from, to: c.to, contracts: c.rows, ladders: c.ladders, meanFairCents: c.meanFairCents, paidCents: c.paidCents, meanKalshiCents: c.meanKalshiCents })),
    fills: g.fills,
    notes: [...GRADE_NOTES, ...g.notes],
  };
}

/** The grade as a feed call answers it: 200 when one is kept, 202 while the first is read, 500 when the read failed. */
export function weeklyAnswer(view: WeeklyView): { status: number; body: unknown } {
  if (view.state === "ready") return { status: 200, body: { ...partnerGrade(view.grade), ageSec: view.ageSec, refreshing: view.refreshing } };
  if (view.state === "reading") return { status: 202, body: { ok: false, state: "reading", since: view.since, error: "the grade is being read: ask again in a minute" } };
  return { status: 500, body: { ok: false, state: "failed", error: `the grade could not be read: ${view.error}` } };
}

/* ---- the page ---- */

const esc = (s: unknown): string => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);
const num = (v: number, digits = 0): string => v.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
const signed = (v: number, digits = 2): string => `${v > 0 ? "+" : v < 0 ? "-" : ""}${num(Math.abs(v), digits)}`;
const dollars = (v: number): string => `${v < 0 ? "-" : ""}$${num(Math.abs(Math.round(v)))}`;
const KIND_WORD: Record<Tenor, string> = { fifteen: "15 minutes", hourly: "Hourly", daily: "Daily", weekly: "Weekly", monthly: "Monthly", yearly: "Year-end" };
const NY_DAY = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const when = (iso: string | null): string => (iso ? `${NY_DAY.format(new Date(iso))} New York` : "none");

/** A line of the list or of the fills: how many, on how many ladders, how often it paid, cents a contract with its error, and the dollars at size. */
function tradeRow(label: string, c: FlaggedCut, strong = false): string {
  if (!c.trades) return `<tr><td>${esc(label)}</td><td colspan="5" class="dim">none</td></tr>`;
  const mean = c.meanCents ?? 0;
  const tone = c.seCents !== null && c.ladders >= FEW_LADDERS && Math.abs(mean) > 2 * c.seCents ? (mean > 0 ? "up" : "down") : "";
  const few = c.ladders < FEW_LADDERS ? ' <small title="too few ladders to read anything into">count only</small>' : "";
  return `<tr${strong ? ' class="all"' : ""}><td>${esc(label)}${few}</td><td>${num(c.trades)}</td><td>${num(c.ladders)}</td><td>${c.won === null ? "" : `${Math.round(c.won * 100)}%`}</td><td class="${tone}">${signed(mean)}¢${c.seCents === null ? "" : ` <span class="dim">± ${num(c.seCents, 2)}</span>`}</td><td>${dollars(c.atListedSizeDollars)}</td></tr>`;
}

function tradeTable(head: string, rows: string[], sizeHead: string): string {
  return `<div class="tbl"><table><thead><tr><th>${esc(head)}</th><th>Trades</th><th>Ladders</th><th>Paid</th><th>Cents a contract</th><th>${esc(sizeHead)}</th></tr></thead><tbody>${rows.join("")}</tbody></table></div>`;
}

function fairRow(label: string, c: GradeCut, strong = false): string {
  if (!c.rows || c.brierFair === null || c.brierKalshi === null) return `<tr><td>${esc(label)}</td><td colspan="5" class="dim">none</td></tr>`;
  const d = c.brierDiff;
  const clear = d && d.se !== null && c.ladders >= FEW_LADDERS && Math.abs(d.mean) > 2 * d.se;
  return `<tr${strong ? ' class="all"' : ""}><td>${esc(label)}</td><td>${num(c.rows)}</td><td>${num(c.ladders)}</td><td>${c.brierFair.toFixed(4)}</td><td>${c.brierKalshi.toFixed(4)}</td><td class="${clear ? ((d as { mean: number }).mean < 0 ? "up" : "down") : ""}">${d ? `${signed(d.mean, 4)}${d.se === null ? "" : ` <span class="dim">± ${d.se.toFixed(4)}</span>`}` : ""}</td></tr><tr class="says"><td></td><td colspan="5">${esc(verdictOf(c))}</td></tr>`;
}

function fillsSection(f: FillsGrade | null): string {
  if (!f) return `<h2>Your fills</h2><p class="lead">None were sent in these days. Fills sent to the fills address are held to settlement here and cut the same three ways, beside the list and never added to it.</p>`;
  const left = [f.waiting ? `${num(f.waiting)} on ladders that have not settled or whose result is not read yet` : "", f.notHere ? `${num(f.notHere)} on contracts no stored reading of these days holds` : ""].filter(Boolean).join("; ");
  const fee = f.feeNotGiven ? ` ${num(f.feeNotGiven)} came with no fee and ${f.feeNotGiven === 1 ? "is" : "are"} counted with none, which flatters ${f.feeNotGiven === 1 ? "it" : "them"} by whatever was paid.` : "";
  return `<h2>Your fills <small>${num(f.graded)} of ${num(f.sent)} graded</small></h2>
<p class="lead">Each fill as it was sent, held to settlement, after the fee sent with it.${left ? ` Not graded: ${esc(left)}.` : ""}${fee}</p>
${tradeTable("All fills", [tradeRow("All", f.all, true)], "Dollars at the size filled")}
${tradeTable("By market", f.byMarket.map((c) => tradeRow(c.name, c)), "Dollars at the size filled")}
${tradeTable("By time to the close when filled", f.byTimeLeft.map((c) => tradeRow(c.timeLeft, c)), "Dollars at the size filled")}
${tradeTable("By size filled, contracts", f.bySize.map((c) => tradeRow(c.size, c)), "Dollars at the size filled")}`;
}

export const STYLE = `:root{--ink:#111;--dim:#6b7280;--line:#e5e7eb;--k:#0a66c2;--hot:#b91c1c;--ok:#047857}
*{box-sizing:border-box}body{margin:0;font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Inter,Roboto,sans-serif;color:var(--ink);background:#fff}
main{max-width:920px;margin:0 auto;padding:14px 16px 40px}h1{font-size:18px;margin:0 0 6px;letter-spacing:-.01em}h2{font-size:15px;margin:26px 0 4px}
small{font-weight:400;font-size:12px;color:var(--dim);margin-left:6px}.lead{margin:0 0 8px;font-size:13px;color:var(--dim);max-width:820px}.lead b{color:var(--ink)}
.tbl{overflow-x:auto;margin:8px 0 14px}table{border-collapse:collapse;width:100%;font-size:13px;font-variant-numeric:tabular-nums}
th,td{text-align:right;padding:5px 10px;border-bottom:1px solid var(--line);white-space:nowrap}th:first-child,td:first-child{text-align:left}th{font-weight:500;color:var(--dim);font-size:12px}
tr.all td{font-weight:600}tr.says td{text-align:left;white-space:normal;color:var(--dim);font-size:12px;padding-top:0}.dim{color:var(--dim)}.up{color:var(--ok)}.down{color:var(--hot)}
ul{margin:6px 0 0;padding-left:18px;font-size:12px;color:var(--dim);max-width:820px}li{margin:0 0 4px}
@media print{html,body{background:#fff!important;color:#000!important}main{max-width:none;padding:0}.bx-top,.bx-rule,.bx-foot{display:none!important}h2{break-after:avoid}.tbl{break-inside:avoid}}`;

/** The page frame the grade and the replay share. */
export const shell = (title: string, body: string, refreshSec?: number): string =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow">${refreshSec ? `<meta http-equiv="refresh" content="${refreshSec}">` : ""}<title>${esc(title)}</title>
<style>
${STYLE}
</style></head><body><main>
${body}
</main></body></html>`;

/** The weekly grade as one page: the list three ways, the fair price against Kalshi's own, the fills, and what the figures are not. */
/** The minute swing beside the option swing on the same contracts: for the operator, since it is about how the fair price is made. */
function swingsSection(w: IndexGrade["swings"]): string {
  if (!w) return `<h2>The swing built for minutes against the option swing</h2><p class="lead">Nothing yet. Index contracts settling within the hour are priced with a swing measured from the index's own one-minute moves, and each stored reading keeps what the option swing gave the same contract. The two are set side by side here once such contracts have settled.</p>`;
  const diff = (d: { mean: number; se: number | null }): string => {
    const clear = d.se !== null && w.ladders >= FEW_LADDERS && Math.abs(d.mean) > 2 * d.se;
    return `<td class="${clear ? (d.mean < 0 ? "up" : "down") : ""}">${signed(d.mean, 4)}${d.se === null ? "" : ` <span class="dim">± ${d.se.toFixed(4)}</span>`}</td>`;
  };
  return `<h2>The swing built for minutes against the option swing <small>${num(w.rows)} contracts on ${num(w.ladders)} ladders</small></h2>
<p class="lead">Index contracts settling within the hour, priced both ways on the same reading. Squared error against the settlement: lower is better, and a difference under 0 means the minute swing was the closer one.${w.ladders < FEW_LADDERS ? ` Under ${FEW_LADDERS} ladders this is a count, not a result.` : ""}</p>
<div class="tbl"><table><thead><tr><th></th><th>Minute swing</th><th>Other</th><th>Difference</th></tr></thead><tbody>
<tr><td>Against the option swing</td><td>${w.brierMinute.toFixed(4)}</td><td>${w.brierOption.toFixed(4)}</td>${diff(w.minuteLessOption)}</tr>
<tr><td>Against Kalshi's middle</td><td>${w.brierMinute.toFixed(4)}</td><td>${w.brierKalshi.toFixed(4)}</td>${diff(w.minuteLessKalshi)}</tr>
</tbody></table></div>`;
}

export function renderWeeklyHtml(view: WeeklyView, opts: { operator?: boolean } = {}): string {
  if (view.state === "reading") return shell("Weekly grade", `<h1>Weekly grade</h1><p class="lead">The stored readings and Kalshi's settlements are being read. This page refreshes itself.</p><p class="lead">${esc(view.progress)}</p>`, 15);
  if (view.state === "failed") return shell("Weekly grade", `<h1>Weekly grade</h1><p class="lead">The grade could not be read: ${esc(view.error)}. This page tries again when it refreshes.</p>`, 60);
  const g = view.grade;
  const f = g.flagged;
  const size = "Dollars at the size listed";
  const none = !g.readings;
  return shell(
    "Weekly grade",
    `<h1>Weekly grade <small>${esc(g.fromDay)} to ${esc(g.toDay)} UTC</small></h1>
<p class="lead">How the fair prices did against what Kalshi settled, from this service's own stored readings. ${num(g.readings)} readings from ${esc(when(g.firstAt))} to ${esc(when(g.lastAt))}. ${num(g.ladders.seen)} ladders seen: ${num(g.ladders.settled)} settled, ${num(g.ladders.waiting)} waiting on a result, ${num(g.ladders.open)} still open.${view.refreshing ? " A newer grade is being read." : ""}</p>
${none ? "" : `<h2>The contracts listed outside their band</h2>
<p class="lead"><b>${esc(PAPER_WORDS)}</b> ${f.storedEverySec ? `The readings graded are ${num(Math.round(f.storedEverySec / 60))} minutes apart.` : ""}</p>
${
  f.all.trades
    ? `${tradeTable("All", [tradeRow("All listed", f.all, true), tradeRow("Listed to buy", f.buy), tradeRow("Listed to sell", f.sell)], size)}
${tradeTable("By market", f.byMarket.map((c) => tradeRow(c.name, c)), size)}
${tradeTable("By time to the close when listed", f.byTimeLeft.map((c) => tradeRow(c.timeLeft, c)), size)}
${tradeTable("By size listed at the price, contracts", f.bySize.map((c) => tradeRow(c.size, c)), size)}`
    : `<p class="lead">None yet: no contract was listed outside its band on a ladder that has settled in these days.</p>`
}
<h2>The fair price against Kalshi's own middle price</h2>
${
  g.all.rows
    ? `<p class="lead">Squared error against the settlement on the same contracts: lower is better, and a difference under 0 means the fair price was the closer of the two. ${num(g.rowsPriced)} priced contracts on graded readings; ${num(g.rowsWideBook)} of them are left out here because Kalshi's book was too wide to have a middle.</p>
<div class="tbl"><table><thead><tr><th></th><th>Contracts</th><th>Ladders</th><th>Fair price</th><th>Kalshi's middle</th><th>Difference</th></tr></thead><tbody>
${fairRow("All", g.all, true)}
${g.byMarket.map((c) => fairRow(c.name, c)).join("")}
${g.byTenor.map((c) => fairRow(KIND_WORD[c.tenor] ?? c.tenor, c)).join("")}
${g.byTimeLeft.map((c) => fairRow(`${c.timeLeft} to the close`, c)).join("")}
</tbody></table></div>`
    : `<p class="lead">Nothing to grade yet: no settled ladder has a stored reading with a fair price and a Kalshi book tight enough to have a middle.</p>`
}`}
${opts.operator && !none ? swingsSection(g.swings) : ""}
${fillsSection(g.fills)}
<h2>What these figures are not</h2>
<ul>${[...GRADE_NOTES, ...g.notes].map((n) => `<li>${esc(n)}</li>`).join("")}</ul>`,
  );
}

/**
 * The standing engine's own page, internal: what it is watching, what it has signalled, a
 * demonstration instruction on a game on the board (the simulated partner: no order goes
 * anywhere), an instruction run over a finished game, and how a partner's system connects.
 */

import type { LockChoice } from "./lockNow";
import { LOCK_STYLE, dollars, esc, et, momentWords, num } from "./replayHtml";
import { SPORTS_PAGE_STYLE } from "./reportHtml";
import type { EngineRun } from "./standingRun";
import { LIMIT_LEVELS } from "./tapeReplay";

export type { EngineRun } from "./standingRun";

export interface EngineView {
  base: string;
  key: string;
  nav: string;
  feeWords: string;
  health: Record<string, unknown>;
  feed: Record<string, unknown> | string;
  fine: Record<string, unknown> | string;
  instructions: Array<Record<string, unknown>>;
  signals: Array<Record<string, unknown>>;
  /** what a contract's symbol is, in words */
  nameOf: (contract: string) => string;
  live: LockChoice[];
  /** the last read of the board did not answer: the list is empty for that reason, not for want of games */
  boardNotRead?: boolean;
  finished: Array<{ value: string; label: string }>;
  /** DraftKings' finished games, from its daily files; none when its record has none kept */
  finishedDk?: Array<{ value: string; label: string }>;
  /** the last day of DraftKings' files read, YYYY-MM-DD, and the game its list opens on */
  dkThrough?: string;
  dkFirst?: string;
  run: EngineRun | null;
  /** the run is over one of DraftKings' games */
  runDk?: boolean;
  ask: { game: string; n: string; paid: string; limit: string; back: boolean; hold: string; run: string; liveN: string; livePaid: string };
  message?: string;
}

/** The waits the page offers, seconds. None is what the record counts; a finished game has a price about once a minute, so nothing shorter is offered on one. */
export const WAITS = [0, 60, 300];
export const waitWords = (sec: number): string => (sec % 60 === 0 && sec > 0 ? `${sec / 60} minute${sec === 60 ? "" : "s"}` : `${sec} second${sec === 1 ? "" : "s"}`);
/** The sentence a ticket's own record makes beside its loss limit. */
export const recordWords = (r: { fell: number; won: number; games: number }): string =>
  `Of 100 retail tickets bought near this price, ${r.fell} fell to this limit and ${r.won} of those went on to win (${num(r.games)} games).`;

const STATE_WORDS: Record<string, string> = { armed: "watching", signalled: "signal out", done: "done", stopped: "stopped" };
const dayWords = (ymd: string): string => new Date(`${ymd}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric" });
const cents = (v: unknown): string => (typeof v === "number" ? `${num(v, 2)}¢` : "–");
const when = (iso: unknown): string => (typeof iso === "string" && iso ? et(Date.parse(iso)) : "–");

function instructionRow(i: Record<string, unknown>, name: (c: string) => string, stopForm: (id: string) => string): string {
  const back = i.stakeBack as { mode: string; order: { contracts: string; priceCents: number }; returnsCents: number } | null;
  const limit = i.lossLimit as { percent: number; atCents: number; keepsCents: number; holdSeconds: number } | null;
  const live = i.state === "armed" || i.state === "signalled";
  return `<tr><td class="lbl">${esc(name(String(i.contract)))}<small>${esc(String(i.partner))} · ticket ${esc(String(i.ticket))}</small></td><td>${num(Number(i.contracts), 2)} at ${cents(i.paidCents)}<small>paid ${dollars(Number(i.stakeCents))}</small></td><td>${
    back ? `at ${cents(back.order.priceCents)}<small>sell ${esc(back.order.contracts)}, ${dollars(back.returnsCents)} back · ${back.mode === "rest" ? "resting order at the partner" : "by signal"}</small>` : "–"
  }</td><td>${limit ? `at ${cents(limit.atCents)} or less<small>${limit.percent}% of the stake · about ${dollars(limit.keepsCents)}${limit.holdSeconds ? ` · after a wait of ${waitWords(limit.holdSeconds)}` : ""}</small>` : "–"}</td><td>${cents(i.lastBidCents)}<small>${when(i.lastAt)}</small></td><td><b>${esc(STATE_WORDS[String(i.state)] ?? String(i.state))}</b><small>${esc(String(i.why ?? `since ${when(i.setAt)}`))}</small></td><td>${live ? stopForm(String(i.id)) : ""}</td></tr>`;
}

function signalRow(s: Record<string, unknown>, name: (c: string) => string): string {
  const order = s.order as { contracts: string; minPriceCents: number };
  const seen = s.seen as { bidCents: number; at: string };
  return `<tr><td>${when(s.sentAt)}<small>${esc(String(s.partner))}</small></td><td class="lbl">${s.action === "close" ? "Close at the loss limit" : "Take the stake back"}<small>${esc(name(String(s.contract)))}</small></td><td>sell ${esc(order.contracts)}<small>at no less than ${cents(order.minPriceCents)}</small></td><td>${cents(seen.bidCents)}<small>${when(seen.at)}</small></td><td><b>${esc(String(s.state))}</b><small>${
    s.tookMs !== undefined ? `answered in ${num(Number(s.tookMs))} ms` : `${num(Number(s.attempts))} send${Number(s.attempts) === 1 ? "" : "s"}`
  }</small></td><td>${s.filled !== undefined ? `${esc(String(s.filled))} at ${cents(s.priceCents)}<small>${typeof s.cashCents === "number" ? `${dollars(s.cashCents)} after the fee` : ""}</small>` : "–"}</td><td class="hedge">${esc(String(s.note ?? ""))}</td></tr>`;
}

function runHtml(r: EngineRun, dk = false): string {
  if (r.error) return `<div class="note"><b>Not run.</b> ${esc(r.error)}</div>`;
  const set = [
    r.back ? `Stake back: sell ${esc(r.back.contracts)} from ${cents(r.back.atCents)}, ${dollars(r.back.returnsCents)} back.` : "",
    r.limit ? `Loss limit at ${r.limit.percent}% of the stake: ${cents(r.limit.atCents)} or less closes it for about ${dollars(r.limit.keepsCents)}${r.holdSec ? `, once the price has stayed there ${waitWords(r.holdSec)}` : ""}.${r.record ? ` ${recordWords(r.record)}` : ""}` : "",
  ]
    .filter(Boolean)
    .join(" ");
  const did = r.hit
    ? `<b>${momentWords(r.hit.atMs, r.startMs)}</b> (${et(r.hit.atMs)}) the price is ${cents(r.hit.bidCents)}. The engine signals: <b>${r.hit.kind === "close" ? "close" : "take the stake back"}</b>, sell ${num(r.hit.contracts, 2)} at no less than ${cents(r.hit.minPriceCents)}. Filled at the price that was there: <b>${dollars(r.hit.cashCents)}</b> after the fee.`
    : "No rule was met on any price of the game. The engine sent nothing and the ticket rode to the end.";
  const noWait = r.noWait
    ? `<p class="dim"><b>With no wait</b> the ticket closes ${momentWords(r.noWait.atMs, r.startMs)} at ${cents(r.noWait.bidCents)} for ${dollars(r.noWait.cashCents)}, and ends the night at ${dollars(r.noWait.withCents)}.</p>`
    : "";
  return `<div class="opt"><h3>${esc(r.team)} to win · ${esc(r.label)}</h3>
<p class="dim">Bought before the start: ${num(r.contracts, 2)} contracts at ${cents(r.paidCents)}, ${dollars(r.stakeCents)} with the fee. ${num(r.points)} prices of this side ${dk ? "in play in DraftKings' files, each a trade counted a cent under" : "on the record"}.</p>
<p><b>Set.</b> ${set}</p>
<p>${did}</p>${noWait}
<p class="then">${esc(r.winnerName ?? "")} won. Held to the end with nothing set: <b>${dollars(r.heldCents)}</b>. With the instruction: <b>${dollars(r.withCents)}</b>.</p></div>${dk ? DK_NOTE : ""}`;
}

/** What a run over DraftKings' games is, and is not. */
const DK_NOTE = `<div class="note"><b>On DraftKings this runs on finished games only.</b> Its exchange publishes no price of the moment: the files come out a day late, with trades to the minute and no order book. So the engine has nothing of DraftKings' to watch from here, and a wait shorter than a minute cannot be shown. DraftKings is the exchange and the broker at once: it can rest the stake-back order and run the limit on its own book, and needs from us the levels and each ticket's record. Given its live price, the engine watches it as it watches any other.</div>`;

const CONNECT = (base: string): string => `<details><summary>How a partner's system connects</summary>
<p>One key per partner, sent as <code>authorization: Bearer &lt;key&gt;</code>. JSON in and out. Sizes in contracts, prices and money in cents. The engine never sends an order: it tells the partner when, and the partner sends it from the customer's own account.</p>
<div class="tbl"><table><tr><th>Call</th><th>What it does</th></tr>
<tr><td class="lbl">POST ${esc(base)}/quote</td><td class="hedge">The choices on a position now: <code>{"contract","contracts","paidCents"}</code>. Answers the card's numbers, where stake back opens, and each loss-limit level with what the record says of tickets bought near that price.</td></tr>
<tr><td class="lbl">POST ${esc(base)}/instructions</td><td class="hedge">The customer sets it: <code>{"ticket","contract","contracts","paidCents","stakeBack":true,"lossLimit":50}</code>. Answers the stake-back order to rest on the book and the price the limit closes at. Setting a ticket again replaces what was set.<br>With <code>"protect":true</code> in place of the last two, what fits the ticket is chosen for it and the answer says what and why: stake back wherever it can be reached, and a limit at half from 20¢ paid. <code>"maxLossCents"</code> or <code>"maxLossPercent"</code>, with either form, puts the limit where the ticket has lost that much: 10% to 90% of what it cost.</td></tr>
<tr><td class="lbl">the signal</td><td class="hedge">When the limit is met the engine POSTs to the partner's address, signed: <code>{"signal","ticket","contract","action":"close","order":{"side":"sell","contracts":"131.59","minPriceCents":19,"timeInForce":"immediate"},"cancelResting":true,"seen":{"bidCents":21,"at":"..."}}</code>. The partner sends the order and answers 200 with <code>{"filled":"131.59","priceCents":21}</code>, or <code>{"rejected":"why"}</code>.</td></tr>
<tr><td class="lbl">POST ${esc(base)}/signals/&lt;id&gt;/result</td><td class="hedge">The same answer sent later, for a partner that answers 200 first and fills after. A partner with no address to be called at reads <code>GET ${esc(base)}/signals</code> and answers here.</td></tr>
<tr><td class="lbl">POST ${esc(base)}/instructions/&lt;id&gt;/done</td><td class="hedge">The partner says it is over: <code>{"why":"stake_back_filled"}</code> when the resting order fills (the limit goes with it), <code>"cancelled"</code> or <code>"sold"</code>.</td></tr>
<tr><td class="lbl">GET ${esc(base)}/instructions/&lt;id&gt;</td><td class="hedge">Its state and every signal sent on it.</td></tr></table></div>
<p class="dim">A signal is sent once and tried again a few seconds apart, always under the same id, so an order is never sent twice for one signal. Unanswered in two minutes, the instruction is armed again; five signals without a fill and it stops. A part fill stops it, to be set again on what is left.</p></details>`;

export function renderEngineHtml(v: EngineView): string {
  const q = `?k=${encodeURIComponent(v.key)}`;
  const h = v.health;
  const feed = typeof v.feed === "string" ? { feed: v.feed } : v.feed;
  const fine = typeof v.fine === "string" ? null : v.fine;
  const stopForm = (id: string): string => `<form method="post" action="${esc(v.base)}/engine/stop${q}" style="margin:0"><input type="hidden" name="id" value="${esc(id)}"><button class="quiet">Stop</button></form>`;
  const liveOptions = v.live.map((c) => `<option value="${esc(c.value)}"${c.value === v.ask.game ? " selected" : ""}>${esc(c.label)} · ${num(c.bidCents, 2)}¢${c.inPlay ? " · in play" : ""}</option>`).join("");
  const optionsOf = (list: Array<{ value: string; label: string }>): string => list.map((c) => `<option value="${esc(c.value)}"${c.value === v.ask.run ? " selected" : ""}>${esc(c.label)}</option>`).join("");
  const dk = v.finishedDk ?? [];
  const finishedOptions = dk.length ? `${v.finished.length ? `<optgroup label="Our own record of Crypto.com's games">${optionsOf(v.finished)}</optgroup>` : ""}<optgroup label="DraftKings, from its daily files">${optionsOf(dk)}</optgroup>` : optionsOf(v.finished);
  const waits = [...new Set([...WAITS, Math.max(0, Math.round(Number(v.ask.hold) || 0))])].sort((a, b) => a - b);
  const waitSelect = `<select name="hold">${waits.map((s) => `<option value="${s}"${String(s) === String(Number(v.ask.hold) || 0) ? " selected" : ""}>${s === 0 ? "none: the moment the price is there" : waitWords(s)}</option>`).join("")}</select>`;
  const levels = (name: string, chosen: string): string =>
    `<select name="${name}"><option value="0"${chosen === "0" ? " selected" : ""}>not set</option>${LIMIT_LEVELS.map((l) => `<option value="${l}"${String(l) === chosen ? " selected" : ""}>${l}% of the stake</option>`).join("")}</select>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><meta name="referrer" content="no-referrer"><title>Standing engine</title>
<style>${SPORTS_PAGE_STYLE}
${LOCK_STYLE}
button.quiet{font:inherit;font-size:12px;padding:2px 8px;border:1px solid var(--line);border-radius:6px;background:#fff;cursor:pointer}code{font-size:12px;background:#f3f4f6;padding:1px 4px;border-radius:4px;word-break:break-word}details{margin:14px 0}summary{cursor:pointer;font-weight:600}
</style></head><body><main>
${v.nav}<h1>Standing engine</h1>
<p class="lead">What a customer sets once on a ticket, watched for them: stake back when the price allows it, and a loss limit that closes the ticket before it rides to $0. The engine watches the price and tells the partner when to sell. It holds no account and sends no order.</p>
${v.message ? `<div class="note">${esc(v.message)}</div>` : ""}
<div class="strip"><span>Price feed <b>${esc(String(feed.feed ?? "off"))}</b>${feed.slowedFromSec ? ` <small>slowed to every ${esc(String(feed.everySec))}s: the exchange refused or did not answer</small>` : ""}</span><span>Contracts read <b>${num(Number(feed.contracts ?? 0))}</b> <small>last pass ${when(feed.lastPassAt)}, ${num(Number(feed.lastPassTookMs ?? 0))} ms</small></span><span>Watching <b>${num(Number(h.watching ?? 0))}</b> <small>instruction${Number(h.watching) === 1 ? "" : "s"} on ${num(Number(h.contracts ?? 0))} contract${Number(h.contracts) === 1 ? "" : "s"}</small></span><span>Signals out <b>${num(Number(h.signalsOut ?? 0))}</b> <small>${num(Number(h.signals ?? 0))} kept</small></span><span>Partner API <b>${esc(String(h.partnerApi ?? ""))}</b> <small>${esc((h.partners as string[] | undefined)?.join(" · ") || "no partner configured")}</small></span>${
    fine ? `<span>Fine record <b>${num(Number(fine.gamesInPlay ?? 0))}</b> <small>game${Number(fine.gamesInPlay) === 1 ? "" : "s"} in play being kept · ${num(Number(fine.files ?? 0))} files</small></span>` : ""
  }</div>${feed.lastError ? `<p class="dim">Last read that failed: ${esc(String(feed.lastError))}</p>` : ""}

<h2>1 · Set one on a game on the board</h2>
<p>A demonstration on live prices. The partner here is simulated: when a rule is met the "fill" is the price that was on the book, up to its size. Nothing is sent to any exchange.</p>
${
  v.live.length
    ? `<form class="ask" method="post" action="${esc(v.base)}/engine/set${q}"><label>Game and side<select name="game">${liveOptions}</select></label><label>Contracts<input name="n" value="${esc(v.ask.liveN)}" inputmode="decimal" size="6"></label><label>Paid per contract, cents<input name="paid" value="${esc(v.ask.livePaid)}" inputmode="decimal" size="5" placeholder="the price now"></label><label>Stake back<select name="back"><option value="1"${v.ask.back ? " selected" : ""}>set</option><option value="0"${v.ask.back ? "" : " selected"}>not set</option></select></label><label>Loss limit${levels("limit", v.ask.limit)}</label><button>Set it</button></form>`
    : v.boardNotRead
      ? `<p class="dim">The board of games was not read this minute, so there is none to pick here. It is read again within a minute. Rules already set go on being watched.</p>`
      : `<p class="dim">No game with a price is on the board right now.</p>`
}
<h3>Instructions</h3>
${
  v.instructions.length
    ? `<div class="tbl"><table><tr><th>Ticket</th><th>Position</th><th>Stake back</th><th>Loss limit</th><th>Last price seen</th><th>State</th><th></th></tr>${v.instructions.map((i) => instructionRow(i, v.nameOf, stopForm)).join("")}</table></div>`
    : `<p class="dim">None set.</p>`
}
<h3>Signals</h3>
${
  v.signals.length
    ? `<div class="tbl"><table><tr><th>Sent</th><th>What</th><th>Order</th><th>Price seen</th><th>State</th><th>Filled</th><th>Note</th></tr>${v.signals.map((s) => signalRow(s, v.nameOf)).join("")}</table></div>`
    : `<p class="dim">None sent.</p>`
}

<h2 id="run">2 · Run one over a finished game</h2>
<p>The same rule over the prices of a game on the record, a ticket bought before the start. What the engine would have signalled and when, with the fill taken at the price that was really there.</p>
<p class="dim"><b>The wait</b> is how long the price must stay at the limit before the ticket is closed. A price can touch a level for a moment and come back; a wait lets that pass, and closes lower when the price keeps falling. It is the platform's setting, one for all its customers, and never a question for the customer. With no wait this is exactly what the replay counts, and it is what we would start a pilot on. The record of a finished game has a price about once a minute, so a wait of seconds cannot be shown on one; the prices now kept every few seconds in play are what a shorter wait will be judged on.</p>${
    dk.length
      ? `
<p class="dim"><b>DraftKings.</b> Its latest games are in the same list, read from the files its exchange publishes each day${v.dkThrough ? `, through ${esc(dayWords(v.dkThrough))}` : ""}. Those give trades to the minute and no order book, so each price is a trade read as a sale and counted a cent under, and the fee is DraftKings' own.${v.dkFirst ? ` <a href="${esc(v.base)}/engine${q}&amp;run=${encodeURIComponent(v.dkFirst)}#run">Run the latest one</a>.` : ""}</p>`
      : ""
  }
${
  v.finished.length || dk.length
    ? `<form class="ask" method="get" action="${esc(v.base)}/engine#run"><input type="hidden" name="k" value="${esc(v.key)}"><label>Game and side<select name="run">${finishedOptions}</select></label><label>Contracts<input name="n" value="${esc(v.ask.n)}" inputmode="decimal" size="6"></label><label>Paid per contract, cents<input name="paid" value="${esc(v.ask.paid)}" inputmode="decimal" size="5"></label><label>Stake back<select name="back"><option value="1"${v.ask.back ? " selected" : ""}>set</option><option value="0"${v.ask.back ? "" : " selected"}>not set</option></select></label><label>Loss limit${levels("limit", v.ask.limit)}</label><label>Wait before closing${waitSelect}</label><button>Run it</button></form>`
    : `<p class="dim">No finished game on the record yet.</p>`
}
${v.run ? runHtml(v.run, !!v.runDk) : ""}

<h2>3 · For a partner</h2>
${CONNECT("/standing/v1")}
<details><summary>The feed, and what comes after it</summary>
<p><b>Now.</b> ${esc(String(feed.feed ?? "off"))}: the best bid of every contract with an instruction on it, and of both contracts of every game in play. No key. Good for a demonstration and for a pilot of some hundreds of tickets.</p>
<p><b>For production.</b> The exchange's own stream of best bids, pushed as they change, in place of the poll. The engine takes its prices through one small interface, so the feed is swapped without changing a rule. A partner that is the exchange can run the limit as a stop order of its own and needs only the levels.</p>
<p><b>What is kept.</b> Every instruction, signal and answer, with the level, the price seen, the fill and the time each took, a line each under the data folder. And every change of the best bid and ask of the games in play, seconds apart, which is what a wait is judged on. Fees counted at ${esc(v.feeWords)}.</p></details>
</main></body></html>`;
}

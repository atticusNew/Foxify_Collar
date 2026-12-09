/**
 * The replay as one page (replay.ts): what taking every price outside the band made in the
 * final hour, the fair price against the price traded, what an older price costs, and, where
 * a stream was recorded, how long those prices stood. For the operator.
 */

import { FEW_LADDERS } from "./grade";
import { REPLAY_CLIP, type FairLine, type LeftOut, type ReplayView, type StreamReplay, type TakeLine, type TapeReplay } from "./replay";
import { shell } from "./weekly";

const esc = (s: unknown): string => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);
const num = (v: number, digits = 0): string => v.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
const signed = (v: number, digits = 2): string => `${v > 0 ? "+" : v < 0 ? "-" : ""}${num(Math.abs(v), digits)}`;
const dollars = (v: number): string => `${v < 0 ? "-" : ""}$${num(Math.abs(Math.round(v)))}`;
const NY_TIME = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", second: "2-digit" });
const when = (iso: string): string => NY_TIME.format(new Date(iso)).replace(/\s?[AP]M$/, "");
const few = (ladders: number): string => (ladders < FEW_LADDERS ? ' <small title="too few ladders to read anything into">count only</small>' : "");

function takeRow(label: string, c: TakeLine | null, strong = false): string {
  if (!c) return `<tr><td>${esc(label)}</td><td colspan="5" class="dim">none</td></tr>`;
  const clear = c.centsSe !== null && c.ladders >= FEW_LADDERS && Math.abs(c.centsEach) > 2 * c.centsSe;
  return `<tr${strong ? ' class="all"' : ""}><td>${esc(label)}${few(c.ladders)}</td><td>${num(c.taken)}</td><td>${num(c.ladders)}</td><td>${Math.round(c.won * 100)}%</td><td class="${clear ? (c.centsEach > 0 ? "up" : "down") : ""}">${signed(c.centsEach)}¢${c.centsSe === null ? "" : ` <span class="dim">± ${num(c.centsSe, 2)}</span>`}</td><td>${dollars(c.dollarsAtClip)}${c.dollarsSe === null ? "" : ` <span class="dim">± ${num(c.dollarsSe)}</span>`}</td></tr>`;
}

const takeTable = (head: string, first: string, rows: string[]): string =>
  `<div class="tbl"><table><thead><tr><th>${esc(head)}</th><th>${esc(first)}</th><th>Ladders</th><th>Made money</th><th>Cents a contract</th><th>Dollars at ${REPLAY_CLIP} a price</th></tr></thead><tbody>${rows.join("")}</tbody></table></div>`;

function fairRow(label: string, c: FairLine | null, strong = false): string {
  if (!c) return `<tr><td>${esc(label)}</td><td colspan="5" class="dim">none</td></tr>`;
  const d = c.difference;
  const clear = d.se !== null && c.ladders >= FEW_LADDERS && Math.abs(d.mean) > 2 * d.se;
  return `<tr${strong ? ' class="all"' : ""}><td>${esc(label)}${few(c.ladders)}</td><td>${num(c.trades)}</td><td>${num(c.ladders)}</td><td>${c.fairError.toFixed(4)}</td><td>${c.tradedError.toFixed(4)}</td><td class="${clear ? (d.mean < 0 ? "up" : "down") : ""}">${signed(d.mean, 4)}${d.se === null ? "" : ` <span class="dim">± ${d.se.toFixed(4)}</span>`}</td></tr>`;
}

/** What a line of takings says, in one plain sentence. */
export function takeWords(c: TakeLine | null): string {
  if (!c) return "No price stood outside the band after the fee.";
  const each = `${signed(c.centsEach)} cents a contract${c.centsSe === null ? "" : `, give or take ${num(c.centsSe, 2)}`}`;
  const said = `${num(c.taken)} price${c.taken === 1 ? "" : "s"} taken on ${num(c.ladders)} ladder${c.ladders === 1 ? "" : "s"} made ${each}.`;
  if (c.ladders < FEW_LADDERS || c.centsSe === null) return `${said} Under ${FEW_LADDERS} ladders that is a count, not a result.`;
  if (Math.abs(c.centsEach) <= 2 * c.centsSe) return `${said} That cannot be told from nothing.`;
  return `${said} That is clear of nothing on these days, ${c.centsEach > 0 ? "in favour of taking them" : "against taking them"}.`;
}

/** What the fair price against the price traded says, in one plain sentence. */
export function fairWords(c: FairLine | null): string {
  if (!c) return "";
  const d = c.difference;
  if (c.ladders < FEW_LADDERS || d.se === null) return `Under ${FEW_LADDERS} ladders this is a count, not a result.`;
  if (Math.abs(d.mean) <= 2 * d.se) return "On these days the fair price and the price traded cannot be told apart.";
  if (d.mean > 0) return "On these days the price traded was closer to the settlement than the fair price. With an index price up to a minute old under the fair price that is what to expect: the next table says what each minute of age costs.";
  return "On these days the fair price was closer to the settlement than the price traded.";
}

const leftOutList = (xs: LeftOut[]): string =>
  xs.length ? `<p class="lead"><b>Left out.</b> ${xs.map((x) => `${esc(x.event)}: ${esc(x.why)}${x.settledOn !== null && x.indexThen !== null ? ` (settled on ${num(x.settledOn, 2)}, the index stood at ${num(x.indexThen, 2)})` : ""}`).join("; ")}.</p>` : "";

function tapeSection(t: TapeReplay): string {
  if (!t.trades) return `<h2>Kalshi's trade tape</h2><p class="lead">No trade was read in the final hour of a settled ladder on these days (${num(t.ladders.settled)} settled of ${num(t.ladders.asked)} looked for).</p>${leftOutList(t.ladders.leftOut)}`;
  const kinds = t.priceAge[0]?.byKind.map((c) => c.name) ?? [];
  return `<h2>Kalshi's trade tape <small>${num(t.trades)} trades, ${num(t.contracts)} contracts, the final hour of ${num(t.ladders.used)} ladders</small></h2>
<p class="lead"><b>${esc(takeWords(t.taken.all))}</b> A trade is taken when the taker bought under the band or sold over it after the fee: had we been first, that price was ours. The index price under each fair price is up to a minute old.</p>
${takeTable("Prices outside the band", "Taken", [takeRow("All", t.taken.all, true), takeRow("Bought: an offer under the band", t.taken.buy), takeRow("Sold: a bid over the band", t.taken.sell), ...t.taken.byKind.map((c) => takeRow(c.name, c)), ...t.taken.byTimeLeft.map((c) => takeRow(`${c.timeLeft} left`, c))])}
${t.lean ? `<p class="lead">How these days leaned: over ${num(t.lean.trades)} trades in contracts that pay above a level, the mean price was ${num(t.lean.meanPriceCents, 1)} cents and ${num(t.lean.paidPct, 1)}% paid. When that share is well under the price the index fell into its settlements more often than it rose, which on its own makes selling look good and buying look bad.</p>` : ""}
<h2>The fair price against the price traded</h2>
<p class="lead"><b>${esc(fairWords(t.fair.all))}</b> On every trade: squared error against the settlement, lower is better. A difference under 0 means the fair price was the closer of the two.</p>
<div class="tbl"><table><thead><tr><th></th><th>Trades</th><th>Ladders</th><th>Fair price</th><th>Price traded</th><th>Difference</th></tr></thead><tbody>
${fairRow("All", t.fair.all, true)}
${t.fair.byKind.map((c) => fairRow(c.name, c)).join("")}
${t.fair.byTimeLeft.map((c) => fairRow(`${c.timeLeft} left`, c)).join("")}
</tbody></table></div>
<h2>What an older price costs</h2>
<p class="lead">The same difference with the index price under the fair price made older. It is the case for a live price: the older the index price, the further the fair price lands from the settlement, measured against the price traded.</p>
<div class="tbl"><table><thead><tr><th>Index price</th>${kinds.map((k) => `<th>${esc(k)}</th>`).join("")}</tr></thead><tbody>
${t.priceAge.map((a) => `<tr><td>${a.olderBySec === 0 ? "up to a minute old" : `${a.olderBySec / 60} to ${a.olderBySec / 60 + 1} minutes old`}</td>${kinds.map((k) => { const c = a.byKind.find((x) => x.name === k); return `<td>${c ? `${signed(c.difference.mean, 4)}${c.difference.se === null ? "" : ` <span class="dim">± ${c.difference.se.toFixed(4)}</span>`}` : ""}</td>`; }).join("")}</tr>`).join("")}
</tbody></table></div>
${leftOutList(t.ladders.leftOut)}
${
  t.list.length
    ? `<h2>The newest prices taken <small>${num(Math.min(40, t.list.length))} of ${num(t.taken.all?.taken ?? 0)}</small></h2>
<div class="tbl"><table><thead><tr><th>Contract</th><th>New York</th><th>Left</th><th>Side</th><th>Price</th><th>Fair, band</th><th>Contracts</th><th>Paid</th><th>Cents after fee</th></tr></thead><tbody>
${t.list.slice(0, 40).map((x) => `<tr><td>${esc(x.ticker)}</td><td>${esc(when(x.at))}</td><td>${num(x.secondsLeft / 60, 1)} min</td><td>${x.side === "buy" ? "bought" : "sold"}</td><td>${num(x.priceCents, 1)}¢</td><td>${num(x.fairCents, 1)}¢, ${num(x.lowCents, 1)} to ${num(x.highCents, 1)}</td><td>${num(x.contracts)}</td><td>${x.paid ? "yes" : "no"}</td><td class="${x.cents > 0 ? "up" : "down"}">${signed(x.cents)}</td></tr>`).join("")}
</tbody></table></div>`
    : ""
}`;
}

function streamSection(s: StreamReplay | null, off: string | null): string {
  if (!s) return `<h2>Kalshi's order book by stream</h2><p class="lead">${esc(off ?? "No stream was recorded on these days.")} With one, this section says how long each price outside the band stood, how many contracts were on it, and what taking it made.</p>`;
  const st = s.stood;
  return `<h2>Kalshi's order book by stream <small>${num(s.bookChanges)} changes of a best bid or offer, ${num(s.contractsWatched)} contracts, ${num(s.ladders.seen)} ladders</small></h2>
<p class="lead"><b>${esc(takeWords(s.taken.all))}</b> A window opens when a contract's best offer is under the band after the fee, or its best bid over it, and closes when it no longer is. Each window is taken once, at the price it opened at. The fair price was worked off an index price recorded with the stream ${num(s.priceFrom.recorded)} times and off the minute bar ${num(s.priceFrom.minuteBar)} times${s.priceFrom.medianAgeSec === null ? "" : `; at the middle window that price was ${num(s.priceFrom.medianAgeSec, 1)} seconds old`}. ${s.holes ? `The record has ${num(s.holes)} hole${s.holes === 1 ? "" : "s"} where the connection was lost: a window open at one is counted as standing at least that long.` : "The record has no holes."}</p>
${
  st
    ? `<div class="tbl"><table><thead><tr><th>How long a price outside the band stood</th><th>Windows</th><th>Middle</th><th>Nine in ten under</th><th>Under 1 s</th><th>1 to 10 s</th><th>10 to 60 s</th><th>Over a minute</th><th>Contracts at the price, middle</th></tr></thead><tbody>
<tr class="all"><td>Windows seen to end</td><td>${num(st.ended)} of ${num(s.windows)}</td><td>${num(st.medianSec, 2)} s</td><td>${num(st.p90Sec, 2)} s</td><td>${Math.round(st.under1Sec * 100)}%</td><td>${Math.round(st.from1To10Sec * 100)}%</td><td>${Math.round(st.from10To60Sec * 100)}%</td><td>${Math.round(st.over60Sec * 100)}%</td><td>${s.medianContracts === null ? "" : num(s.medianContracts)}</td></tr>
</tbody></table></div>`
    : `<p class="lead">No window outside the band was seen on the record.</p>`
}
${takeTable("Windows outside the band", "Windows", [takeRow("All", s.taken.all, true), takeRow("Bought: an offer under the band", s.taken.buy), takeRow("Sold: a bid over the band", s.taken.sell), ...s.taken.byKind.map((c) => takeRow(c.name, c)), ...s.taken.byTimeLeft.map((c) => takeRow(`${c.timeLeft} left`, c))])}
${leftOutList(s.ladders.leftOut)}
${
  s.list.length
    ? `<div class="tbl"><table><thead><tr><th>Contract</th><th>New York</th><th>Stood</th><th>Side</th><th>Price</th><th>Fair, band</th><th>Contracts, fewest</th><th>Traded there</th><th>Paid</th><th>Cents after fee</th></tr></thead><tbody>
${s.list.slice(0, 40).map((x) => `<tr><td>${esc(x.ticker)}</td><td>${esc(when(x.from))}</td><td>${x.cutShort ? "at least " : ""}${num(x.seconds, 2)} s</td><td>${x.side === "buy" ? "bought" : "sold"}</td><td>${num(x.priceCents, 1)}¢</td><td>${num(x.fairCents, 1)}¢, ${num(x.lowCents, 1)} to ${num(x.highCents, 1)}</td><td>${num(x.contracts)}, ${num(x.fewest)}</td><td>${num(x.traded)}</td><td>${x.paid ? "yes" : "no"}</td><td class="${x.cents > 0 ? "up" : "down"}">${signed(x.cents)}</td></tr>`).join("")}
</tbody></table></div>`
    : ""
}`;
}

export function renderReplayHtml(view: ReplayView): string {
  if (view.state === "reading") return shell("Final hour replay", `<h1>Final hour replay</h1><p class="lead">Kalshi's trades and the index's one-minute bars are being read. The first read of a day takes a few minutes; after that the day is kept. This page refreshes itself.</p><p class="lead">${esc(view.progress)}</p>`, 15);
  if (view.state === "failed") return shell("Final hour replay", `<h1>Final hour replay</h1><p class="lead">The replay could not be built: ${esc(view.error)}. This page tries again when it refreshes.</p>`, 60);
  const r = view.replay;
  return shell(
    "Final hour replay",
    `<h1>Final hour replay <small>${esc(r.days.join(", "))}, New York days</small></h1>
<p class="lead">The final hour of the S&amp;P 500 and Nasdaq 100 contracts that settle in 15 minutes or on the hour, run again against prices known the day after. <b>${esc(r.paper)}</b>${view.refreshing ? " A newer replay is being read." : ""}</p>
${tapeSection(r.tape)}
${streamSection(r.stream, r.streamOff)}
<h2>What these figures are not</h2>
<ul>${r.notes.map((n) => `<li>${esc(n)}</li>`).join("")}</ul>`,
  );
}

/**
 * The play record's own page, internal: what is being read now and how finely, and what the
 * games recorded so far say about who moves first, how long a gap between two venues lives,
 * and what a stale price is worth to an order arriving a quarter second, a second, two and five
 * seconds late (playReplay.ts); then the sportsbooks beside the venues and the fair price tested
 * (playFairHtml.ts). Every figure is a book's price after a published fee; none is a model, and
 * no order was placed.
 */

import type { PlayFairSum } from "./playFair";
import { booksSection, fairSection } from "./playFairHtml";
import type { LiveGap, LiveSignal } from "./playLive";
import type { PlayRefSum } from "./playRef";
import type { PlayHeldSum, PlaySignalSum, PlaySummary } from "./playReplay";
import { esc, et, num } from "./replayHtml";
import { SPORTS_PAGE_STYLE } from "./reportHtml";
import { VENUE_NAME, type Venue } from "./types";

export interface PlayPageGame {
  key: string;
  game: string;
  lastScore: { away: number; home: number; status: string } | null;
  coverage: Array<{ venue: Venue; how: string; readGapMs: number; usedShare: number; leftOut?: string; clock?: { stepMs?: number; lateMs: { p99: number } }; clockLeft?: string }>;
  jumps: number;
  gaps: number;
  signals: number;
}

export interface PlayView {
  base: string;
  key: string;
  nav: string;
  label: string;
  days: number;
  recording: Record<string, unknown>;
  summary: PlaySummary;
  /** the sportsbooks beside the venues, and the fair price tested, over the same games */
  books?: PlayRefSum;
  fair?: PlayFairSum;
  games: PlayPageGame[];
  leftOut?: string;
  /** the live engine as it stands; not there when it is off on this host */
  live?: { engine: Record<string, unknown>; stream: Record<string, unknown>; open: Array<LiveSignal | LiveGap>; recent: Array<LiveSignal | LiveGap> };
}

const name = (v: Venue): string => VENUE_NAME[v] ?? v;
const wait = (ms: number | null): string => (ms === null ? "n/a" : Math.abs(ms) < 1000 ? `${num(ms)} ms` : `${num(ms / 1000, 1)} s`);
const money = (usd: number): string => `${usd < 0 ? "−" : ""}$${Math.abs(usd).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const signed = (c: number | null): string => (c === null ? "n/a" : `<span class="${c > 0 ? "ok" : c < 0 ? "bad" : ""}">${c > 0 ? "+" : c < 0 ? "−" : ""}${num(Math.abs(c), 2)}¢</span>`);
const delay = (ms: number): string => (ms === 0 ? "at once" : ms < 1000 ? `${num(ms)} ms late` : `${num(ms / 1000, 1)} s late`);

/** Under this many fills a row's averages are a handful of games' luck, and the page says so. */
const FEW = 30;

function signalTable(s: PlaySignalSum, horizons: number[]): string {
  if (!s.count) return `<p class="dim">None yet.</p>`;
  const heads = horizons.map((h) => `<th>${h / 1000} s after</th>`).join("");
  return `<div class="tbl"><table><thead><tr><th>Order arrives</th><th>Known</th><th>Still there</th><th colspan="${horizons.length}">Against every venue's middle, a contract</th><th colspan="${horizons.length}">To leave on its own bid, after the fee</th><th>Ahead ${horizons[Math.min(1, horizons.length - 1)] / 1000} s after</th><th>Dollars</th></tr><tr><th></th><th></th><th></th>${heads}${heads}<th></th><th></th></tr></thead><tbody>${s.byDelay
    .map(
      (r) =>
        `<tr><td class="lbl">${delay(r.delayMs)}</td><td>${num(r.known)} of ${num(s.count)}</td><td>${num(r.filled)}${r.filled > 0 && r.filled < FEW ? `<small>too few to read</small>` : ""}</td>${r.toFairCents.map((c) => `<td>${signed(c)}</td>`).join("")}${r.toExitCents.map((c) => `<td>${signed(c)}</td>`).join("")}<td>${r.aheadShare === null ? "n/a" : `${num(r.aheadShare * 100)}%`}</td><td>${r.filled ? money(r.usd) : "n/a"}</td></tr>`,
    )
    .join("")}</tbody></table></div>
<p class="dim">By venue, at the shortest delay its reads can speak for: ${s.byVenue.map((v) => `${esc(name(v.venue))} ${num(v.count)} signal${v.count === 1 ? "" : "s"}${v.atDelayMs === null ? "" : `, ${num(v.filled)} still there ${delay(v.atDelayMs)}${v.toFairCents === null ? "" : ` (${v.toFairCents > 0 ? "+" : "−"}${num(Math.abs(v.toFairCents), 2)}¢)`}`}`).join(" · ")}.</p>`;
}

function heldLine(what: string, h: PlayHeldSum): string {
  if (!h.bought) return "";
  const close = h.close.count ? `Against the middle as the game began (${num(h.close.count)} sent before it): ${signed(h.close.meanCents)} a contract, ${num((h.close.aheadShare ?? 0) * 100)}% ahead${h.close.count < FEW ? ", too few to read" : ""}.` : "None was sent before its game began, so there is no close to mark against.";
  const r = h.result;
  const result = r.count ? `Held to the end (${num(r.count)} in games that are over): ${num(r.won)} paid, ${signed(r.meanCents)} a contract${r.seCents === null ? "" : `, give or take ${num(r.seCents, 2)}¢`}, ${money(r.usd)}${r.count < 300 ? ". One game's result is a coin: under some hundreds this says little" : ""}.` : "No game they were sent in is over yet.";
  return `<p><b>${esc(what)}</b>, bought at the soonest delay the record can speak for: ${num(h.bought)} still there. ${close} ${result}</p>`;
}

/** An instant to the second, Eastern: a signal is over in seconds. */
const clock = (ms: number): string => `${new Date(ms).toLocaleTimeString("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit", second: "2-digit" })} ET`;

function sentRows(list: Array<LiveSignal | LiveGap>): string {
  return list
    .map((e) =>
      e.type === "signal"
        ? `<tr><td>${esc(clock(e.at))}</td><td class="lbl">${esc(e.game)}</td><td>${esc(name(e.venue))} <small style="display:inline">${esc(e.how)}</small></td><td>${esc(e.team)} <small style="display:inline">${esc(e.kind)}</small></td><td>${num(e.askCents, 2)}¢ <small style="display:inline">${num(e.contracts)} offered</small></td><td>${num(e.costCents, 2)}¢</td><td>${num(e.fairCents, 2)}¢ <small style="display:inline">of ${num(e.others.length)}</small></td><td>${signed(e.edgeCents)}</td><td>${money(e.take.usd)} <small style="display:inline">${num(e.take.contracts)} to ${num(e.take.toAskCents, 2)}¢${e.take.depth === "book" ? "" : ", best price only"}</small></td><td>${wait(e.ageMs)}</td><td>${num(e.listeners)}</td></tr>`
        : `<tr><td>${esc(clock(e.at))}</td><td class="lbl">${esc(e.game)}</td><td>${esc(name(e.buyAwayOn))} and ${esc(name(e.buyHomeOn))}</td><td>both clubs <small style="display:inline">gap</small></td><td>${num(e.awayAskCents, 2)}¢ and ${num(e.homeAskCents, 2)}¢ <small style="display:inline">${num(e.contracts)} offered</small></td><td>${num(e.awayCostCents + e.homeCostCents, 2)}¢</td><td>100¢</td><td>${signed(e.edgeCents)}</td><td>${money(e.usd)} <small style="display:inline">${num(e.contracts)} of the pair</small></td><td>${wait(Math.max(e.awayAgeMs, e.homeAgeMs))}</td><td>${num(e.listeners)}</td></tr>`,
    )
    .join("");
}

function liveSection(v: PlayView, q: string): string {
  const sent = v.summary.sent;
  const rules = v.summary.rules;
  const now = v.live;
  const engine = (now?.engine ?? {}) as { games?: number; sends?: { tradable?: Venue[]; minUsd?: number }; sinceStart?: { signals?: number; gaps?: number; heldBackSmall?: number }; openNow?: number; work?: { readings?: number; meanMicros?: number; maxMicros?: number } };
  const stream = (now?.stream ?? {}) as { listeners?: number; most?: number; droppedSlow?: number };
  const state = now
    ? `<div class="strip"><span>Listeners now <b${stream.listeners ? "" : ` class="warm"`}>${num(Number(stream.listeners ?? 0))}</b> <small>of ${num(Number(stream.most ?? 0))} at the most${stream.droppedSlow ? ` · ${num(stream.droppedSlow)} dropped for not keeping up` : ""}</small></span><span>Open now <b>${num(Number(engine.openNow ?? 0))}</b> <small>across ${num(Number(engine.games ?? 0))} game${engine.games === 1 ? "" : "s"}</small></span><span>Sent since the start <b>${num(Number(engine.sinceStart?.signals ?? 0))} signal${engine.sinceStart?.signals === 1 ? "" : "s"}</b> <small>${num(Number(engine.sinceStart?.gaps ?? 0))} gap${engine.sinceStart?.gaps === 1 ? "" : "s"}</small></span><span>Working a reading in <b>${num(Number(engine.work?.meanMicros ?? 0), 1)} µs</b> <small>the slowest ${num(Number(engine.work?.maxMicros ?? 0) / 1000, 2)} ms, of ${num(Number(engine.work?.readings ?? 0))}</small></span></div>
${now.recent.length ? `<div class="tbl"><table><thead><tr><th>Sent</th><th>Game</th><th>Venue</th><th>Club</th><th>Offer</th><th>With its fee</th><th>Others' middle</th><th>Under</th><th>On offer under the middle</th><th>Book's age</th><th>Heard by</th></tr></thead><tbody>${sentRows([...now.recent].reverse())}</tbody></table></div>` : `<p class="dim">Nothing sent since this service was started.</p>`}
<p>Sent only for the venues an order can be placed on: <b>${engine.sends?.tradable?.length ? esc(engine.sends.tradable.map(name).join(" and ")) : "none"}</b>. Every venue read still goes into the middle. And only from <b>${money(Number(engine.sends?.minUsd ?? 0))}</b> under the middle, counting every price on offer that is still under it: ${num(Number(engine.sinceStart?.heldBackSmall ?? 0))} held back as smaller than that since the start.</p>
<p class="dim">Pushed as they open at <code>/api/play/stream</code> and to be asked for at <a href="${esc(v.base)}/api/play/live${q}">/api/play/live</a>, under the recorder's key or the signals key. Each carries the venue's own name for the market, the offer and its cost with the fee, the others' middle and each one's age, and the reading that set it off. The hedge of a position held on one of these venues, worked on the same books: <a href="${esc(v.base)}/play/hedge${q}">the hedge of a position</a>.</p>`
    : `<p class="dim">The live engine is off on this service: nothing is being sent from here.</p>`;
  if (!sent.signals && !sent.gaps.count) return `${state}
<p class="dim">No game in this window holds anything sent, so there is nothing to grade yet.</p>`;
  const gaps = sent.gaps;
  return `${state}
<p>What follows is graded from the record, not from the engine's memory: <b>${num(sent.signals)}</b> signal${sent.signals === 1 ? "" : "s"} sent in the games of this window, ${num(sent.heard)} with a listener connected, each followed from the moment it was sent, at the price in the message. When they were sent, ${money(sent.atEdge.usd)} was on offer under the middle in all${sent.atEdge.medianUsd === null ? "" : `, ${money(sent.atEdge.medianUsd)} the middle one`}; ${num(sent.atEdge.fromBook)} ${sent.atEdge.fromBook === 1 ? "was" : "were"} counted down the venue's book and the rest at its best price alone. That is what was there to take, not what was made: the marks below say that. The delay is from this machine making the message: the road to the listener and back to the venue is inside it.</p>
<h3>Sent as stale (${num(sent.stale.count)})</h3>
${signalTable(sent.stale, rules.horizonsMs)}
${heldLine("Stale", sent.held.stale)}
<h3>Sent as moved (${num(sent.moved.count)})</h3>
${signalTable(sent.moved, rules.horizonsMs)}
${heldLine("Moved", sent.held.moved)}
${
  gaps.count
    ? `<h3>Gaps sent (${num(gaps.count)})</h3>
<p>${num(gaps.stood)} stood through a later read of both venues; ${num(gaps.heard)} were sent with a listener connected.</p>
<div class="tbl"><table><thead><tr><th>Order arrives</th><th>Gaps known then</th><th>Still a gap</th><th>${num(rules.size)} contracts sent to every one, whatever was left</th><th>Sent only to those still there, at the books' size</th></tr></thead><tbody>${gaps.byDelay.map((r) => `<tr><td class="lbl">${delay(r.delayMs)}</td><td>${num(r.known)} of ${num(gaps.count)}</td><td>${num(r.stillThere)}</td><td>${r.known ? money(r.sentAnywayUsd) : "n/a"}</td><td>${r.known ? money(r.stillThereAtBookUsd) : "n/a"}</td></tr>`).join("")}</tbody></table></div>`
    : ""
}`;
}

export function renderPlayHtml(v: PlayView): string {
  const q = `?k=${encodeURIComponent(v.key)}`;
  const s = v.summary;
  const feeds = (v.recording.feeds ?? {}) as Record<string, Record<string, unknown>>;
  const stream = (feeds.kalshi?.stream ?? "") as { connected?: boolean } | string;
  const kalshiHow = typeof stream === "string" ? "polled once a second (no Kalshi key on this service)" : stream.connected ? "by stream: every change and every trade" : "its stream is down; polled until it is back";
  const feedRows = Object.entries(feeds)
    // the reference feed switched off is a sentence, not figures
    .map(([what, was]): [string, Record<string, unknown>] => [what, typeof was === "string" ? { feed: was } : what === "reference" ? { ...was, passes: was.checks, failed: was.checksFailed } : was])
    .map(([what, f]) => `<tr><td class="lbl">${esc(what === "scores" ? "The score" : what === "reference" ? "The sportsbooks (a reference, no venue)" : name(what as Venue))}</td><td style="white-space:normal">${esc(String(f.feed ?? ""))}</td><td>${f.games === undefined ? (typeof f.contracts === "number" ? `${num(f.contracts)} contracts` : "") : num(Number(f.games))}</td><td>${typeof f.everySec !== "number" ? "as it comes" : f.slowedFromSec ? `<span class="warm">every ${num(f.everySec, 1)} s, slowed from ${esc(String(f.slowedFromSec))}</span>` : `every ${num(f.everySec, 1)} s`}</td><td>${num(Number(f.failed ?? 0))} of ${num(Number(f.passes ?? 0))}</td><td style="white-space:normal">${f.lastError ? esc(String(f.lastError)) : ""}</td></tr>`)
    .join("");
  const jumps = s.jumps;
  const locks = s.locks;
  const kept = v.recording.archive as { held?: number; waiting?: number; lastError?: string; check?: { ok?: boolean; problem?: string } } | string | undefined;
  const copy =
    kept && typeof kept === "object"
      ? `<span>Copy elsewhere <b>${num(Number(kept.held ?? 0))} game${kept.held === 1 ? "" : "s"}</b> <small>${num(Number(kept.waiting ?? 0))} waiting${kept.lastError ? ` · <b class="bad">last send failed</b>` : ""}${kept.check && kept.check.ok === false ? ` · <b class="bad">the bucket refused the test</b>` : ""}</small></span>`
      : `<span>Copy elsewhere <b class="warm">none</b> <small>this disk holds the only copy</small></span>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><meta name="referrer" content="no-referrer"><title>In play</title>
<style>${SPORTS_PAGE_STYLE}</style></head><body><main>
${v.nav}<h1>In play</h1>
<p class="lead">Every venue's book of the games being played, read as fast as each venue gives it out, with the score beside it. Then three questions of that record: who moves first, how long a gap between two venues lives, and what a stale price is worth to an order that arrives late. What was sent as it happened, graded against what followed. Then the sportsbooks set beside the venues, and the ways of saying what a club is worth tested against what its price did next.</p>
<p class="dim">${esc(v.label)}</p>
<p>Over a season, split by the state of the game, and night by night: <a href="${esc(v.base)}/play/scorecard${q}">the scorecard</a>, added up from a card kept of each finished game.</p>
<div class="strip"><span>Games being read <b>${num(Number(v.recording.gamesBeingRead ?? 0))}</b></span><span>Games on file <b>${num(Number(v.recording.files ?? 0))}</b> <small>${num(Number(v.recording.mb ?? 0), 1)} MB · kept ${Number(v.recording.keepDays) > 0 ? `${num(Number(v.recording.keepDays))} days` : "for good"}</small></span><span>Written today <b>${num(Number(v.recording.writtenTodayMb ?? 0), 1)} MB</b> <small>of ${num(Number(v.recording.maxMbADay ?? 0))} a day${v.recording.stoppedForTheDay ? " · <b class=\"bad\">stopped for the day</b>" : ""}</small></span><span>Kalshi <b>${esc(kalshiHow)}</b></span>${copy}</div>
${kept && typeof kept === "object" && kept.lastError ? `<p class="bad">The copy elsewhere: ${esc(String(kept.lastError))}. No file leaves this disk until its copy is held.</p>` : ""}
${kept && typeof kept === "object" && kept.check && kept.check.ok === false ? `<p class="bad">The copy elsewhere, tested at the start: ${esc(String(kept.check.problem ?? "it failed"))}. A game cannot be sent while the bucket answers so; no file leaves this disk meanwhile. It is tested again every ten minutes, and at once when the service is started.</p>` : ""}
${v.recording.linesNotWritten ? `<p class="bad">${num(Number(v.recording.linesNotWritten))} lines could not be written (a full disk, or the day's limit).</p>` : ""}

<h2>1 · What is being read</h2>
<div class="tbl"><table><thead><tr><th>Venue</th><th>How</th><th>Games</th><th>Read</th><th>Reads that failed</th><th>Last failure</th></tr></thead><tbody>${feedRows || `<tr><td colspan="6" class="dim">Nothing is being read.</td></tr>`}</tbody></table></div>
<p class="dim">A stream that stamps its changes is timed by its own clock, set against this machine's by the fastest arrival of the game, so a moment this machine was slow is not read as the venue being slow. One whose stamps usually trail their arrival by seconds is not stamping the change of its book, and is timed by arrival. A venue read by poll is timed at the read that first saw a change: late by up to its read gap, never early. Nothing below is counted on a price that was not read again. A venue read less often than every five seconds is left out of everything timed.</p>

<h2>2 · Who moves first</h2>
<p>${num(s.games)} game${s.games === 1 ? "" : "s"} in the last ${num(v.days)} day${v.days === 1 ? "" : "s"}. A jump is the middle price across the venues moving ${num(s.rules.jumpCents, 1)}¢ or more inside ${s.rules.jumpWithinMs / 1000} seconds and staying moved: <b>${num(jumps.count)}</b> so far.${jumps.boardBehindSec === null ? "" : ` The public scoreboard showed the score that went with a jump a middle <b>${num(jumps.boardBehindSec, 1)} seconds after</b> the first price moved (${num(jumps.withScore)} jumps with a score).`}</p>
${
  jumps.byVenue.length
    ? `<div class="tbl"><table><thead><tr><th>Venue</th><th>Jumps it made</th><th>First to be seen moving</th><th>First by more than a read gap</th><th>When not first, behind the first by</th></tr></thead><tbody>${jumps.byVenue.map((r) => `<tr><td class="lbl">${esc(name(r.venue))}</td><td>${num(r.made)}</td><td>${num(r.firstSeen)}</td><td>${num(r.firstClear)}</td><td>${wait(r.behindFirstMs)}</td></tr>`).join("")}</tbody></table></div>
<div class="tbl"><table><thead><tr><th>Pair</th><th>Jumps both made</th><th>First, by more than a read gap</th><th>Too close to call</th><th>Middle wait of the second named</th></tr></thead><tbody>${jumps.pairs.map((p) => `<tr><td class="lbl">${esc(name(p.a))} and ${esc(name(p.b))}</td><td>${num(p.both)}</td><td>${esc(name(p.a))} ${num(p.aFirst)} · ${esc(name(p.b))} ${num(p.bFirst)}</td><td>${num(p.tooClose)}</td><td>${wait(p.bBehindAMs)}</td></tr>`).join("")}</tbody></table></div>`
    : `<p class="dim">No jump recorded yet.</p>`
}

<h2>3 · How long a gap lives</h2>
<p>A gap is one club bought on one venue and the other club on another for under the $1 the pair pays, after both venues' taker fees in play, worth ${num(s.rules.lockEdgeCents, 2)}¢ a contract or more. <b>${num(locks.count)}</b> seen; <b>${num(locks.stood)}</b> stood through a later read of both venues${locks.stood ? ` (middle life ${wait(locks.lifeMs.median)}, nine in ten gone by ${wait(locks.lifeMs.p90)}, ${money(locks.atBookUsd)} at the size both books held)` : ""}; <b>${num(locks.seenOnce)}</b> seen in one reading only, which two polls a moment apart can produce by themselves and which are in no dollar figure.</p>
${
  locks.count
    ? `<div class="tbl"><table><thead><tr><th>Order arrives</th><th>Gaps known then</th><th>Still a gap</th><th>${num(s.rules.size)} contracts sent to every one, whatever was left</th><th>Sent only to those still there, at the books' size</th></tr></thead><tbody>${locks.byDelay.map((r) => `<tr><td class="lbl">${delay(r.delayMs)}</td><td>${num(r.known)} of ${num(locks.count)}</td><td>${num(r.stillThere)}</td><td>${r.known ? money(r.sentAnywayUsd) : "n/a"}</td><td>${r.known ? money(r.stillThereAtBookUsd) : "n/a"}</td></tr>`).join("")}</tbody></table></div>
<div class="tbl"><table><thead><tr><th>Away bought on</th><th>Home bought on</th><th>Seen</th><th>Stood</th><th>Middle life of those</th><th>At the books' size</th></tr></thead><tbody>${locks.byPair.map((p) => `<tr><td class="lbl">${esc(name(p.away))}</td><td class="lbl">${esc(name(p.home))}</td><td>${num(p.count)}</td><td>${num(p.stood)}</td><td>${wait(p.medianLifeMs)}</td><td>${p.stood ? money(p.atBookUsd) : "n/a"}</td></tr>`).join("")}</tbody></table></div>`
    : ""
}

<h2>4 · What a stale price is worth</h2>
<p>A signal is one venue offering a club for ${num(s.rules.signalCents, 1)}¢ or more under the middle of the other venues, after its taker fee: <b>${num(s.signals.count)}</b> so far. An order at the price seen is filled only if the offer is still there when it arrives. ${num(s.rules.size)} contracts a fill, or what the offer held.</p>
<h3>Stale: the others moved and this offer stayed (${num(s.signals.stale.count)})</h3>
${signalTable(s.signals.stale, s.rules.horizonsMs)}
<h3>Moved: this venue's own offer came down into it (${num(s.signals.moved.count)})</h3>
<p class="dim">The venue that moved, with the others behind it. Buying it is buying after the move.</p>
${signalTable(s.signals.moved, s.rules.horizonsMs)}

<h2>5 · What was sent as it happened</h2>
<p>Sections 3 and 4 are found afterwards, with the whole game to look back on. This is what was found at the moment, knowing only what had been read by then, and handed on: the same rules, kept to the venues an order can be placed on and to what is worth a message, so it is the part of 3 and 4 that could have been acted on.</p>
${liveSection(v, q)}

<h2>6 · The sportsbooks beside the venues</h2>
${booksSection(v.books)}

<h2>7 · The fair price, tested</h2>
${fairSection(v.fair)}

<h2>8 · The games</h2>
${v.leftOut ? `<p class="dim">${esc(v.leftOut)}.</p>` : ""}
${
  v.games.length
    ? `<div class="tbl"><table><thead><tr><th>Game</th><th>Last score read</th><th>Venues timed</th><th>Jumps</th><th>Gaps</th><th>Signals</th><th></th></tr></thead><tbody>${v.games
        .map((g) => {
          const timed = g.coverage.filter((c) => !c.leftOut);
          const out = g.coverage.filter((c) => c.leftOut && c.how !== "none");
          return `<tr><td class="lbl">${esc(g.game)}<small>${esc(g.key)}</small></td><td>${g.lastScore ? `${num(g.lastScore.away)} to ${num(g.lastScore.home)}<small>${esc(g.lastScore.status.toLowerCase().replace(/_/g, " "))}</small>` : "n/a"}</td><td style="white-space:normal">${timed.map((c) => `${esc(name(c.venue))} <small style="display:inline">${c.how === "stream" ? (c.clock ? `stream, by its own clock${c.clock.stepMs ? ` in steps of ${num(c.clock.stepMs)} ms` : ""} (99 in 100 changes arrived within ${num(c.clock.lateMs.p99)} ms of the fastest)` : `stream, by arrival${c.clockLeft ? ` (${esc(c.clockLeft)})` : ""}`) : `every ${num(c.readGapMs / 1000, 1)} s`}, ${num(c.usedShare * 100)}%</small>`).join(" · ") || "none"}${out.length ? `<small>left out: ${out.map((c) => `${esc(name(c.venue))} (${esc(c.leftOut ?? "")})`).join("; ")}</small>` : ""}</td><td>${num(g.jumps)}</td><td>${num(g.gaps)}</td><td>${num(g.signals)}</td><td><a href="${esc(v.base)}/api/play/game${q}&amp;key=${encodeURIComponent(g.key)}">replay</a> · <a href="${esc(v.base)}/api/play/file${q}&amp;key=${encodeURIComponent(g.key)}">file</a></td></tr>`;
        })
        .join("")}</tbody></table></div>`
    : `<p class="dim">No game recorded in the last ${num(v.days)} day${v.days === 1 ? "" : "s"}. A game is read from ten minutes before the start a venue publishes for it.</p>`
}
<p class="dim">Other windows: <a href="${esc(v.base)}/play${q}&amp;days=1">1 day</a> · <a href="${esc(v.base)}/play${q}&amp;days=3">3 days</a> · <a href="${esc(v.base)}/play${q}&amp;days=14">14 days</a>. The same as data: <a href="${esc(v.base)}/api/play/summary${q}&amp;days=${num(v.days)}">summary</a> · <a href="${esc(v.base)}/api/play${q}">what is being read</a>. Read ${esc(et(Date.now()))}.</p>
</main></body></html>`;
}

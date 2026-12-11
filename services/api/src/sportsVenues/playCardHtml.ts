/**
 * The scorecard's own page, internal: what the signals of the finished games went on to be
 * worth, added up from the card kept of each game (playCard.ts), so it goes on adding up after
 * a game's file has left the disk. Linked from the in-play page (playHtml.ts).
 *
 * One count is shown at a time: what the live engine sent or what the replay finds, on the
 * venues an order can be placed on or on every venue. The other three are a link away, and
 * all four are in the data at /api/play/scorecard.
 *
 * Every table says what it counts and the sample it stands on. Every figure is a book's price
 * after a published fee; none is a model, and no order was placed. The thresholds table is
 * advice for a person: nothing reads it to set a rule.
 */

import { CARD_ADVICE_ERRORS, CARD_ADVICE_FILLS, CARD_FEW_FILLS, CARD_FEW_NIGHTS, PLAY_CARD_CAPS, type CardCell, type CardGroup, type CardJumpTable, type CardRow, type CardSplit, type CardThresholds, type PlayScorecard } from "./playCard";
import { booksSection, fairSection } from "./playFairHtml";
import { PLAY_RULES } from "./playReplay";
import { esc, et, league as leagueName, num } from "./replayHtml";
import { SPORTS_PAGE_STYLE } from "./reportHtml";
import { VENUE_NAME, type Venue } from "./types";

export interface PlayCardGame {
  key: string;
  date: string;
  game: string;
  league: string;
  /** the clubs' short names */
  away: string;
  home: string;
  final: boolean;
  winner: "away" | "home" | null;
  score: { away: number; home: number; period: number; status: string } | null;
  sent: number;
  found: number;
  gapsThatStood: number;
  jumps: number;
}

export interface PlayCardView {
  base: string;
  key: string;
  nav: string;
  label: string;
  days: number;
  league?: string;
  cards: { onFile: number; latest: { game: string; at: string } | null; madeNow: number; beingRead: number };
  leftOut?: string;
  scorecard: PlayScorecard;
  /** the latest games added up, newest first */
  games: PlayCardGame[];
  /** which count the page shows, as the address asks: origin "sent" or "found", venues "tradable" or "all" */
  show: { origin: string | null; venues: string | null };
}

const name = (v: Venue): string => VENUE_NAME[v] ?? v;
const wait = (ms: number | null): string => (ms === null ? "n/a" : Math.abs(ms) < 1000 ? `${num(ms)} ms` : `${num(ms / 1000, 1)} s`);
const money = (usd: number | null): string => (usd === null ? "n/a" : `${usd < 0 ? "−" : ""}$${Math.abs(usd).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const signed = (c: number | null): string => (c === null ? "n/a" : `<span class="${c > 0 ? "ok" : c < 0 ? "bad" : ""}">${c > 0 ? "+" : c < 0 ? "−" : ""}${num(Math.abs(c), 2)}¢</span>`);
const plain = (c: number | null, unit = "¢"): string => (c === null ? "n/a" : `${num(c, 2)}${unit}`);
const ratio = (x: number | null): string => (x === null ? "n/a" : `${x < 0 ? "−" : ""}${num(Math.abs(x), 2)}`);
const share = (x: number | null): string => (x === null ? "n/a" : `${num(x * 100)}%`);
const few = (c: CardCell): string => (c.filled > 0 && c.sample === "too few to read" ? `<small>too few to read</small>` : "");

const SPLIT_TITLE: Record<CardSplit, [string, string]> = {
  league: ["By league", "sorted by the league of the game"],
  kind: ["By kind", "sorted by how the signal came about"],
  venue: ["By venue", "sorted by the venue that made the offer"],
  edge: ["By size of edge", "sorted by how far under the middle the offer was when it was seen, after its fee"],
  phase: ["Before the start or in play", "sorted by whether the scoreboard had shown the game under way"],
  period: ["By period", "sorted by the period the scoreboard showed"],
  margin: ["By margin", "sorted by the score of the signal's own club less the other's, as the scoreboard showed it then"],
  fair: ["By fair price", "sorted by the middle of the other venues: what the club was priced at"],
  scoreSoon: ["Just ahead of a score being shown, or not", "sorted by whether the scoreboard changed score in the 30 seconds after the signal"],
  kindByEdge: ["Kind crossed with size of edge", "sorted by both"],
};

function cellTable(first: string, rows: Array<CardCell & { label: string }>, sent: boolean, mark: number, leave: number): string {
  return `<div class="tbl"><table><thead><tr><th>${esc(first)}</th><th>Signals</th><th>Known</th><th>Still there</th><th>Mean mark ${mark} s after</th><th>Its deviation</th><th>Its error</th><th>Mean over error</th><th>Ahead</th><th>Dollars</th><th>To leave on its own bid ${leave} s after</th>${sent ? "<th>At the close</th>" : ""}<th>At the result</th></tr></thead><tbody>${rows
    .map(
      (r) =>
        `<tr><td class="lbl" style="white-space:normal">${esc(r.label)}</td><td>${num(r.signals)}</td><td>${num(r.known)}</td><td>${num(r.filled)} <small style="display:inline">${share(r.filledShare)}</small>${few(r)}</td><td>${signed(r.meanCents)}<small>of ${num(r.marked)}</small></td><td>${plain(r.sdCents)}</td><td>${plain(r.seCents)}</td><td>${ratio(r.meanOverSe)}</td><td>${share(r.aheadShare)}</td><td>${r.marked ? money(r.usd) : "n/a"}</td><td>${signed(r.exit.meanCents)}<small>of ${num(r.exit.count)}</small></td>${sent ? `<td>${signed(r.close?.meanCents ?? null)}<small>${r.close?.count ? `of ${num(r.close.count)}, give or take ${plain(r.close.seCents)}` : "none sent before the start"}</small></td>` : ""}<td>${signed(r.result.meanCents)}<small>${r.result.count ? `of ${num(r.result.count)}, give or take ${plain(r.result.seCents)}` : "none with a winner known"}</small></td></tr>`,
    )
    .join("")}</tbody></table></div>`;
}

function thresholdTables(kind: string, t: CardThresholds): string {
  const row = (what: string, r: { signals: number; fills: number; meanCents: number | null; seCents: number | null }): string => `<tr><td class="lbl">${what}</td><td>${num(r.signals)}</td><td>${num(r.fills)}${r.fills > 0 && r.fills < CARD_ADVICE_FILLS ? `<small>under ${CARD_ADVICE_FILLS}</small>` : ""}</td><td>${signed(r.meanCents)}</td><td>${plain(r.seCents)}</td></tr>`;
  const head = `<thead><tr><th>Taking only</th><th>Signals</th><th>Marked fills</th><th>Mean mark</th><th>Its error</th></tr></thead>`;
  return `<h3>${esc(kind)}</h3>
<div class="tbl"><table>${head}<tbody>${t.byEdge.map((r) => row(`an edge of ${num(r.atLeastCents, 1)}¢ or more`, r)).join("")}</tbody></table></div>
<p>The least edge: <b>${esc(t.edgeAdvice)}</b>.</p>
<div class="tbl"><table>${head}<tbody>${t.byUsd.map((r) => row(`$${num(r.atLeastUsd)} or more on offer`, r)).join("")}</tbody></table></div>
<p>The least size: <b>${esc(t.usdAdvice)}</b>.</p>`;
}

function firstTables(j: CardJumpTable): string {
  if (!j.byVenue.length) return `<p class="dim">No jump in these cards.</p>`;
  return `<div class="tbl"><table><thead><tr><th>Venue</th><th>Jumps it made</th><th>First to be seen moving</th><th>First by more than a read gap</th><th>When not first, behind the first by</th></tr></thead><tbody>${j.byVenue.map((r) => `<tr><td class="lbl">${esc(name(r.venue))}</td><td>${num(r.made)}</td><td>${num(r.firstSeen)}</td><td>${num(r.firstClear)}</td><td>${wait(r.behindFirstMs)}</td></tr>`).join("")}</tbody></table></div>
<div class="tbl"><table><thead><tr><th>Pair</th><th>Jumps both made</th><th>First, by more than a read gap</th><th>Too close to call</th><th>Middle wait of the second named</th></tr></thead><tbody>${j.pairs.map((p) => `<tr><td class="lbl">${esc(name(p.a))} and ${esc(name(p.b))}</td><td>${num(p.both)}</td><td>${esc(name(p.a))} ${num(p.aFirst)} · ${esc(name(p.b))} ${num(p.bFirst)}</td><td>${num(p.tooClose)}</td><td>${wait(p.bBehindAMs)}</td></tr>`).join("")}</tbody></table></div>`;
}

export function renderPlayCardHtml(v: PlayCardView): string {
  const s = v.scorecard;
  const rules = s.rules ?? PLAY_RULES;
  const mark = rules.horizonsMs[Math.min(1, rules.horizonsMs.length - 1)] / 1000;
  const leave = rules.horizonsMs[rules.horizonsMs.length - 1] / 1000;
  const origin: "sent" | "found" = v.show.origin === "sent" || v.show.origin === "found" ? v.show.origin : s.signals.sent ? "sent" : "found";
  const venues: "tradable" | "all" = v.show.venues === "all" ? "all" : "tradable";
  const g: CardGroup = s[origin][venues];
  const sent = origin === "sent";
  const q = `?k=${encodeURIComponent(v.key)}`;
  const here = (more: { days?: number; league?: string | null; origin?: string; venues?: string }): string => {
    const days = more.days ?? v.days;
    const lg = more.league === undefined ? v.league : more.league;
    return `${esc(v.base)}/play/scorecard${q}&amp;days=${num(days).replace(/,/g, "")}${lg ? `&amp;league=${encodeURIComponent(lg)}` : ""}&amp;origin=${more.origin ?? origin}&amp;venues=${more.venues ?? venues}`;
  };
  const pick = (on: boolean, label: string, href: string): string => (on ? `<b>${label}</b>` : `<a href="${href}">${label}</a>`);
  const tradable = s.tradable.length ? s.tradable.map(name).join(" and ") : "none";
  const what = `${sent ? "every signal the live engine sent" : "every signal the replay finds"} ${venues === "tradable" ? `on the venues an order can be placed on (${esc(tradable)})` : "on every venue read"}`;
  const stands = `${num(g.total.signals)} signal${g.total.signals === 1 ? "" : "s"} in ${num(s.games)} game${s.games === 1 ? "" : "s"}, ${num(g.total.marked)} of them filled and marked`;
  const n = g.nights;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><meta name="referrer" content="no-referrer"><title>The scorecard</title>
<style>${SPORTS_PAGE_STYLE}</style></head><body><main>
${v.nav}<h1>The scorecard</h1>
<p class="lead">What the signals of the finished games went on to be worth, added up from a small card kept of each game. A card is made once a game is over and is kept after the game's own file has left the disk, so this goes on adding up over a season. <a href="${esc(v.base)}/play${q}">Back to the games in play</a>.</p>
<p class="dim">${esc(v.label)}</p>
<div class="strip"><span>Games added up <b>${num(s.games)}</b> <small>${s.nights ? `${num(s.nights)} night${s.nights === 1 ? "" : "s"}, ${esc(s.from ?? "")} to ${esc(s.to ?? "")}` : `none in the last ${num(v.days)} day${v.days === 1 ? "" : "s"}`}${v.league ? ` · ${esc(leagueName(v.league))} only` : ""}</small></span><span>Cards on file <b>${num(v.cards.onFile)}</b> <small>${v.cards.latest ? `the latest ${esc(v.cards.latest.game)}, made ${esc(et(Date.parse(v.cards.latest.at)))}` : "none yet"}${v.cards.madeNow ? ` · ${num(v.cards.madeNow)} made by this request` : ""}</small></span><span>Signals sent <b>${num(s.signals.sent)}</b> <small>${num(s.gaps.sent)} gap${s.gaps.sent === 1 ? "" : "s"} sent</small></span><span>Signals found <b>${num(s.signals.found)}</b> <small>${num(s.gaps.foundThatStood)} gap${s.gaps.foundThatStood === 1 ? "" : "s"} found that stood</small></span><span>Being read now <b>${num(v.cards.beingRead)}</b> <small>a game has no card until it is over</small></span></div>
${v.leftOut ? `<p class="bad">${esc(v.leftOut)}.</p>` : ""}
${s.notes.map((x) => `<p class="dim">${esc(x)}</p>`).join("")}
<p>${esc(s.counting)}</p>
<p>Shown here: ${pick(sent, "what was sent", here({ origin: "sent" }))} · ${pick(!sent, "what the replay finds", here({ origin: "found" }))}, on ${pick(venues === "tradable", "the venues an order can be placed on", here({ venues: "tradable" }))} · ${pick(venues === "all", "every venue", here({ venues: "all" }))}. What was sent is what was found at the moment and handed on; what the replay finds is found afterwards, with the whole game to look back on.</p>

<h2>1 · In all</h2>
<p class="dim">Counts ${what}. It stands on ${stands}. Under ${CARD_FEW_FILLS} marked fills a row says too few to read, and gives its numbers all the same.</p>
${g.total.signals ? cellTable("", [{ label: sent ? "Sent" : "Found", ...g.total }], sent, mark, leave) : `<p class="dim">None in these cards.</p>`}
<p class="dim">Known: the venue had been read again by some delay, so the record can say whether an order was filled. Still there: the offer stood at the price seen at the soonest such delay. The error is the deviation over the root of the marked fills; a mean of twice its error or more is unlikely to be chance. The close is the middle of every venue as the game began, for a signal sent before then. The result is what the contract paid: one game's result is a coin, and under some hundreds of fills it says little.</p>

<h2>2 · Split by what the game and the signal were</h2>
${
  g.total.signals
    ? (Object.keys(SPLIT_TITLE) as CardSplit[])
        .map((split) => {
          const rows: CardRow[] = g.splits[split];
          return `<h3>${esc(SPLIT_TITLE[split][0])}</h3>
<p class="dim">Counts ${what}, ${esc(SPLIT_TITLE[split][1])}: ${num(g.total.signals)} signal${g.total.signals === 1 ? "" : "s"} in ${num(rows.length)} row${rows.length === 1 ? "" : "s"}, each row standing on its own marked fills.${split === "margin" ? ` ${esc(s.marginCuts)}` : ""}</p>
${cellTable(SPLIT_TITLE[split][0], rows, sent, mark, leave)}`;
        })
        .join("\n")
    : `<p class="dim">Nothing to split yet.</p>`
}

<h2>3 · By night</h2>
<p class="dim">Counts ${what}, a row for each Eastern date that has a game in these cards: ${num(n.count)} night${n.count === 1 ? "" : "s"}. A night with games and no fill is a night of nothing, and counts. Dollars at the result are of the games whose card has a winner.</p>
${
  n.rows.length
    ? `<div class="tbl"><table><thead><tr><th>Night</th><th>Games</th><th>Signals</th><th>Still there</th><th>Dollars ${mark} s after</th><th>Dollars at the result</th></tr></thead><tbody>${n.rows.map((r) => `<tr><td class="lbl">${esc(r.date)}</td><td>${num(r.games)}</td><td>${num(r.signals)}</td><td>${num(r.fills)}</td><td>${money(r.usd)}</td><td>${money(r.resultUsd)}</td></tr>`).join("")}</tbody></table></div>
<p>Return against its swings, a night at a time: the mean night is <b>${money(n.meanNightUsd)}</b>, the standard deviation of a night <b>${money(n.sdOfANightUsd)}</b>, and the mean night over the standard deviation of a night <b>${ratio(n.meanNightOverSdOfANight)}</b>, over ${num(n.count)} night${n.count === 1 ? "" : "s"}${n.sample === "too few to read" ? ` (<b class="warm">too few to read</b>: under ${CARD_FEW_NIGHTS} nights this says little)` : ""}. At the result: mean night ${money(n.atResult.meanNightUsd)}, deviation ${money(n.atResult.sdOfANightUsd)}, the one over the other ${ratio(n.atResult.meanNightOverSdOfANight)}, over ${num(n.atResult.nights)} night${n.atResult.nights === 1 ? "" : "s"} with a winner.</p>
<p class="dim">The mean night over the standard deviation of a night is what finance calls a Sharpe ratio, here for one night and not put on a yearly footing.</p>`
    : `<p class="dim">No night yet.</p>`
}

<h2>4 · What the thresholds should be</h2>
<p class="dim">Counts ${what}, taking only those with at least so much edge, or so many dollars on offer under the middle. A threshold is named only when its mean mark is above nothing by ${CARD_ADVICE_ERRORS} of its errors on ${CARD_ADVICE_FILLS} marked fills or more. This is advice for a person to read: nothing here changes what the live engine sends for.</p>
${thresholdTables("Stale: the others moved and this offer stayed", g.thresholds.stale)}
${thresholdTables("Moved: this venue's own offer came down into it", g.thresholds.moved)}

<h2>5 · Who moves first, over these games</h2>
<p class="dim">Counts every jump in the cards: the middle price across the venues moving ${num(rules.jumpCents, 1)}¢ or more inside ${rules.jumpWithinMs / 1000} seconds and staying moved. ${num(s.first.all.count)} jump${s.first.all.count === 1 ? "" : "s"} in ${num(s.games)} game${s.games === 1 ? "" : "s"}${s.first.all.boardBehindSec === null ? "" : `; the public scoreboard showed the score that went with a jump a middle ${num(s.first.all.boardBehindSec, 1)} seconds after the first price moved (${num(s.first.all.withScore)} jumps with a score)`}. A lead is called only when it is longer than the read gap that could explain it.</p>
${firstTables(s.first.all)}
${s.first.byLeague.length > 1 ? s.first.byLeague.map((l) => `<h3>${esc(leagueName(l.league))}: ${num(l.jumps.count)} jump${l.jumps.count === 1 ? "" : "s"} in ${num(l.games)} game${l.games === 1 ? "" : "s"}</h3>\n${firstTables(l.jumps)}`).join("\n") : ""}

<h2>6 · The sportsbooks beside the venues, over these games</h2>
<p class="dim">Counts every card in these ${num(s.games)} game${s.games === 1 ? "" : "s"} whose record holds a sportsbook price, whichever count is shown above: who moved first, a book or a venue, is a question of some hundreds of jumps, so it is kept on the cards and adds up here. "This window" is these cards.</p>
${booksSection(s.books, "section 5")}

<h2>7 · The fair price, tested over these games</h2>
<p class="dim">Counts every card in these ${num(s.games)} game${s.games === 1 ? "" : "s"}, whichever count is shown above. The live engine's way of saying what a club is worth is to be changed only on what stands here over enough games, and by a person.</p>
${fairSection(s.fair, "the replay")}

<h2>8 · The games</h2>
<p class="dim">The latest ${num(v.games.length)} of the ${num(s.games)} game${s.games === 1 ? "" : "s"} added up, newest first. Each is a card on file.</p>
${
  v.games.length
    ? `<div class="tbl"><table><thead><tr><th>Game</th><th>Night</th><th>Last score read</th><th>Winner</th><th>Sent</th><th>Found</th><th>Gaps that stood</th><th>Jumps</th></tr></thead><tbody>${v.games.map((x) => `<tr><td class="lbl">${esc(x.game)}<small>${esc(x.key)}</small></td><td>${esc(x.date)}</td><td>${x.score ? `${num(x.score.away)} to ${num(x.score.home)}<small>${esc(x.score.status.toLowerCase().replace(/_/g, " "))}</small>` : "n/a"}</td><td>${x.winner ? esc((x.winner === "away" ? x.away : x.home) || `the ${x.winner} club`) : x.final ? "level at the end" : "not known"}</td><td>${num(x.sent)}</td><td>${num(x.found)}</td><td>${num(x.gapsThatStood)}</td><td>${num(x.jumps)}</td></tr>`).join("")}</tbody></table></div>`
    : `<p class="dim">No finished game has a card in the last ${num(v.days)} day${v.days === 1 ? "" : "s"}. A game is given one once it is no longer read and its scoreboard said final, or its file has not been written for an hour.</p>`
}
<p class="dim">Other windows: <a href="${here({ days: 7 })}">7 days</a> · <a href="${here({ days: 30 })}">30 days</a> · <a href="${here({ days: 120 })}">120 days</a> · <a href="${here({ days: PLAY_CARD_CAPS.maxDays })}">a season</a>.${s.leagues.length > 1 || v.league ? ` Leagues: ${pick(!v.league, "all", here({ league: null }))}${s.leagues.map((l) => ` · ${pick(v.league === l.league, esc(leagueName(l.league)), here({ league: l.league }))}`).join("")}.` : ""} The same as data, all four counts: <a href="${esc(v.base)}/api/play/scorecard${q}&amp;days=${v.days}${v.league ? `&amp;league=${encodeURIComponent(v.league)}` : ""}">scorecard</a>. Read ${esc(et(Date.now()))}.</p>
</main></body></html>`;
}

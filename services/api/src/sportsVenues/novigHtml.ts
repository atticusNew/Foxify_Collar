/**
 * The page made for Novig: Lock in on the game-winner markets of its own exchange, from the
 * trade files it publishes each day and its own market history (novig.ts, novigRecord.ts). It
 * is the twin of the page made for DraftKings (draftkingsHtml.ts), section for section, for a
 * reader that is the app and the exchange at once.
 *
 * What it holds back is what that page holds back: it says what a lock gives the customer and
 * that it is the customer's own order on the exchange, and not how it is sized or at what
 * threshold. It names no other venue.
 *
 * What it must say, because of how Novig trades: a holder leaves a position by buying the other
 * team, so the files do not tell a customer getting out from a new customer on the other side,
 * and a team's price at a moment is one minus what was paid for the other team. The notes
 * at the foot say both, and that the in-play fee is counted on every trade though a trade before
 * the start pays less.
 *
 * There is no price of the moment to read here (the record is built from daily files), so the
 * card takes the price from the reader. Every other figure is read from the record.
 */

import type { FeeTerms } from "./analytics";
import { DKEX_RUNS_KEPT, dkexLeague, dkexRunSide, dkexRunsListed } from "./dkexRecord";
import { EXCHANGE_OPTIONS, EXCHANGE_SCRIPT, EXCHANGE_STYLE, LEVEL_NAME, exchangeRows, optionBase, setAskOf, setRunHtml, storiesToTell, ticketLockHtml, type ExchangeRows, type SetAsk } from "./draftkingsHtml";
import { centsOf, lockTerms, netBid, stakeBackSold } from "./lockMath";
import { lockAtPrice } from "./lockNow";
import { NOVIG_FEE_WORDS } from "./novig";
import type { NovigRecord } from "./novigRecord";
import { GUIDE_SCRIPT, PAGE_STYLE, limitStoryHtml, nextFigures, paidTableHtml } from "./prospectHtml";
import { LOCK_STYLE, SMALL_USD, contracts, dollars, esc, et, mean, momentWords, num, pct, usd } from "./replayHtml";
import { SPORTS_PAGE_STYLE } from "./reportHtml";
import { runTicket } from "./standingRun";
import { LIMIT_LEVELS, backStories, limitStories, lockTallyOf, openTallyOf, type LockTally, type ReplayCounts, type StoryRow } from "./tapeReplay";

export interface NovigInput {
  audience: { name: string; short: string; base: string };
  key: string;
  /** null when the record is not there to read */
  record: NovigRecord | null;
  /** the ticket on the card, as the address gives it; "" for what was not given */
  ask: { contracts: string; paid: string; price: string };
  /** the ticket set once on a finished game, as the address gives it; "" for what was not given */
  set?: SetAsk;
}

/** the leagues a page lists first */
export const NOVIG_RUN_LEAGUES = ["nfl", "nba", "nhl"];
/**
 * What the calculator starts from. The fee box is 1¢: Novig's fee on a trade in play is at most
 * 1.5¢ a contract, at even prices, and a quarter of it is credited to the maker.
 */
export const NOVIG_DEFAULTS = { adoption: 10, feeCents: 1 };

const day = (ymd: string): string => new Date(`${ymd}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" });
const why = (title: string, body: string): string => `<aside class="why"><b>${esc(title)}</b>${body}</aside>`;
const whole = (v: number): string => `$${v.toLocaleString("en-US")}`;
const cents = (price: number): string => `${num(price / 100, 2)}¢`;
const leagueList = (names: string[]): string => (names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}` : (names[0] ?? ""));

/** A real ticket, told by what its holder had. */
function storyHtml(st: StoryRow, fee: FeeTerms, href: string): string {
  const pos = { qty: st.qty, price: st.price };
  const sold = stakeBackSold(pos, netBid(fee, st.bid), fee);
  const terms = sold === null ? null : lockTerms(pos, sold, st.bid, fee);
  if (!terms) return "";
  const stake = centsOf(terms.stake, "up");
  const cash = centsOf(terms.cash, "down");
  const cap = centsOf(terms.cap, "down");
  const full = centsOf(terms.fullWin, "down");
  const end = st.won
    ? `<p class="then"><b>${esc(st.team)} won.</b> Held to the end as it was: ${dollars(full)}. With Lock in: ${dollars(cash)} in cash at that moment plus ${dollars(cap - cash)} at the end, <b>${dollars(cap)}</b>. The lock cost ${dollars(full - cap)} of the win.</p>`
    : `<p class="then"><b>${esc(st.team)} lost.</b> Held to the end as it was: <b class="bad">$0.00</b>. With Lock in: <b class="ok">${dollars(cash)}</b>.</p>`;
  return `<div class="opt"><h3>${st.won ? "A ticket that won" : "A ticket that lost"}</h3>
<p class="dim">${esc(dkexLeague(st.league))} · ${esc(st.label)}</p>
<p>${et(st.openedMs)}: someone buys ${num(st.qty / 100, 2)} contracts of ${esc(st.team)} to win at ${cents(st.price)}. That is <b>${dollars(stake)}</b> with the fee counted.</p>
<p>${momentWords(st.atMs, st.startMs)} ${esc(st.team)} trades at ${cents(st.bid)}. Lock in there: <b>${dollars(cash)}</b> back in cash, the whole stake, and ${dollars(cap - cash)} still to win.</p>
${end}
<p class="more"><a href="${esc(href)}">See every choice on this ticket</a></p></div>`;
}

export function renderNovigHtml(input: NovigInput): string {
  const who = esc(input.audience.short);
  const head = `<h1>Lock in on ${who}</h1>
<p class="by">What ${who}'s public trade files show · Prepared for ${esc(input.audience.name)} by Atticus</p>`;
  const rec = input.record;
  const t = rec?.report.all;
  if (!rec || !t || !t.games) return page(input, `${head}<p class="lead">The record of ${who}'s games is not on this service yet.</p>`, false);

  const fee = rec.fee;
  const home = `${input.audience.base}?k=${encodeURIComponent(input.key)}`;
  const all = openTallyOf(t);
  const retail = openTallyOf(t, "all", "small");
  const back = lockTallyOf(t, "live_back80", "all", "small");
  // half the stake at 40% of the position and the whole stake at 80% need the same price
  const sameMoment = lockTallyOf(t, "live_half", "all", "small").n === back.n;
  const half = lockTallyOf(t, "live_half", "all", "small");
  const wide = lockTallyOf(t, "pre_wide", "pre", "small");
  const leagues = Object.entries(rec.report.byLeague).sort(([, a], [, b]) => openTallyOf(b, "all", "small").n - openTallyOf(a, "all", "small").n);
  const meanTicket = retail.n ? dollars(Math.round(retail.stake / retail.n / 10_000)) : "–";
  const span = `${day(rec.firstDay)} to ${day(rec.lastDay)}`;
  const covered = leagueList(rec.leagues);
  const h2 = (n: number, title: string): string => `<h2><span class="n">${n}</span>${title}</h2>`;
  const tools = `<div class="tools"><button type="button" id="g-start">Guide</button><button type="button" id="g-all">Show all notes</button><button type="button" onclick="window.print()">Print or save as PDF</button></div>`;
  const lead = `<p class="lead">Across ${num(t.games)} games on ${who}, ${pct(retail.lost, retail.n)} of retail tickets on a team to win finished at $0, and ${pct(retail.lostAheadEver, retail.lost)} of those were ahead at some point in the game. Lock in is one button that lets a customer take their stake back in cash, or part of it, and keep the rest of the position riding.</p>
<p class="sub dim">Every number here is worked out from the trades in the files ${who} publishes each day, through ${day(rec.lastDay)}, each ticket followed to the result. Nothing is simulated. The teams, the start and the result of each game are read from ${who}'s own market history. The notes at the foot say what the files cannot tell.</p>`;

  const told = storiesToTell(backStories(rec.report.stories));
  const ticketHref = (s: StoryRow) => `${home}&n=${s.qty / 100}&paid=${s.price / 100}&price=${s.bid / 100}#lock`;
  const stories = told.map((s) => storyHtml(s, fee, ticketHref(s))).join("");
  const limitTold = storiesToTell(limitStories(rec.report.stories))
    .map((s) => limitStoryHtml(s, fee, { league: dkexLeague(s.league), price: `${esc(s.team)} trades at ${cents(s.bid)}.`, fee: "the fee counted", href: ticketHref(s) }))
    .join("");
  const nx = nextFigures(t);

  // the card: the ticket the address names, else the first ticket told, else an ordinary one
  const first = told[0];
  const ask = {
    contracts: input.ask.contracts || (first ? String(first.qty / 100) : "100"),
    paid: input.ask.paid || (first ? String(first.price / 100) : "48"),
    price: input.ask.price || (first ? String(first.bid / 100) : "66"),
  };
  const quote = lockAtPrice(ask, fee, t);
  const form = `<form method="get" action="${esc(input.audience.base)}#lock" class="ask"><input type="hidden" name="k" value="${esc(input.key)}">
<label>Contracts held<input name="n" type="number" min="0.01" step="0.01" value="${esc(ask.contracts)}"></label>
<label>Paid per contract, cents<input name="paid" type="number" min="1" max="99" step="0.01" value="${esc(ask.paid)}"></label>
<label>Price now, cents<input name="price" type="number" min="1" max="99" step="0.01" value="${esc(ask.price)}"></label>
<button type="submit">Show the lock</button></form>`;

  // set once, on one of the latest games: the ticket the address names, else the first game listed and the team that lost it
  const picked = setAskOf(rec.runs, input.set, NOVIG_RUN_LEAGUES);
  const setOnce = picked
    ? (() => {
        const { game, side, ask: a } = picked;
        const run = runTicket(dkexRunSide(game, side), { n: a.contracts, paid: a.paid, limit: a.limit, back: a.back !== "0", hold: "0" }, fee, t);
        const listed = dkexRunsListed(rec.runs, NOVIG_RUN_LEAGUES);
        const groups = [...new Set(listed.map((g) => g.league))]
          .map(
            (l) =>
              `<optgroup label="${esc(dkexLeague(l))}">${listed
                .filter((g) => g.league === l)
                .flatMap((g) => (["away", "home"] as const).map((sd) => `<option value="${esc(`${g.event}|${sd}`)}"${g.event === game.event && sd === side ? " selected" : ""}>${esc(g.names[sd])} to win · ${esc(g.names.away)} at ${esc(g.names.home)} · ${et(g.startMs)}</option>`))
                .join("")}</optgroup>`,
          )
          .join("");
        const carried = (["n", "paid", "price"] as const)
          .map((k, i) => {
            const v = [input.ask.contracts, input.ask.paid, input.ask.price][i];
            return v ? `<input type="hidden" name="${k}" value="${esc(v)}">` : "";
          })
          .join("");
        return `<h4 id="set">Try it on one of ${who}'s latest games</h4>
<p>A ticket bought before the start, with stake back and a loss limit set at that moment and never looked at again. What follows is what each would have done on the prices that game really traded at. It opens on the latest game listed, on the team that lost it, at the last price paid before the start.</p>
<form method="get" action="${esc(input.audience.base)}#set" class="ask"><input type="hidden" name="k" value="${esc(input.key)}">${carried}
<label>Game and team<select name="g">${groups}</select></label>
<label>Contracts<input name="gn" type="number" min="0.01" step="0.01" value="${esc(a.contracts)}"></label>
<label>Paid per contract, cents<input name="gp" type="number" min="1" max="99" step="0.01" value="${esc(a.paid)}" placeholder="${run.paidCents > 0 && !a.paid ? num(run.paidCents, 2) : "the last before the start"}"></label>
<label>Stake back<select name="gb"><option value="1"${a.back !== "0" ? " selected" : ""}>set</option><option value="0"${a.back === "0" ? " selected" : ""}>not set</option></select></label>
<label>Loss limit<select name="gl"><option value="0"${a.limit === "0" ? " selected" : ""}>not set</option>${LIMIT_LEVELS.map((l) => `<option value="${l}"${String(l) === a.limit ? " selected" : ""}>${esc(LEVEL_NAME[l] ?? String(l))}</option>`).join("")}</select></label>
<button type="submit">Show what happens</button></form>
<div class="opts one">${setRunHtml(run, { back: a.back !== "0", limit: Number(a.limit) }, dkexLeague(game.league), (bidCents) => `the team trades at ${num(bidCents, 2)}¢.`)}</div>
<p class="dim">${num(listed.length)} games are listed: the latest ${DKEX_RUNS_KEPT} of each league from the last two weeks that traded enough in play to follow. Each price is a trade in ${who}'s file at that moment. A limit is taken at the first price at or under its level, which can be under it.</p>`;
      })()
    : "";

  // the calculator: every figure on it is a count of the replay, scaled
  const baseOf = (c: ReplayCounts & { games: number }) => ({ games: c.games, ...Object.fromEntries(EXCHANGE_OPTIONS.map((o) => [o.key, optionBase(c, o.id)])) });
  const base: Record<string, ReturnType<typeof baseOf>> = { all: baseOf(t), ...Object.fromEntries(leagues.map(([l, c]) => [l, baseOf(c)])) };
  const firstRows = exchangeRows(optionBase(t, EXCHANGE_OPTIONS[0].id), NOVIG_DEFAULTS.adoption, NOVIG_DEFAULTS.feeCents);
  const firstPerGame = exchangeRows(optionBase(t, EXCHANGE_OPTIONS[0].id), NOVIG_DEFAULTS.adoption, NOVIG_DEFAULTS.feeCents, t.games || 1);
  const calcRow = (k: keyof ExchangeRows, label: string, small: string, money = false) =>
    `<tr><td class="lbl">${label}<small>${small}</small></td><td><b id="r-${k}">${money ? whole(firstRows[k]) : num(firstRows[k])}</b></td><td id="r-${k}-g">${money ? whole(firstPerGame[k]) : num(firstPerGame[k])}</td></tr>`;
  const calc = `<div class="calc four" id="dk-calc" data-base="${esc(JSON.stringify(base))}">
<label>League<select id="d-league"><option value="all">Every league</option>${leagues.map(([l]) => `<option value="${esc(l)}">${esc(dkexLeague(l))}</option>`).join("")}</select></label>
<label>The lock<select id="d-option">${EXCHANGE_OPTIONS.map((o) => `<option value="${o.key}">${esc(o.label)}</option>`).join("")}</select></label>
<label>Of 100 customers who could, how many lock<input id="d-adoption" type="number" min="0" max="100" step="1" value="${NOVIG_DEFAULTS.adoption}"></label>
<label>What ${who} earns per contract, cents<input id="d-fee" type="number" min="0" step="0.1" value="${NOVIG_DEFAULTS.feeCents}"></label></div>
<div class="tbl narrow"><table><tr><th>Over <span id="r-games">${num(t.games)}</span> games</th><th>Total</th><th>Per game, mean</th></tr>
${calcRow("orders", "Orders from locks", `each one the customer's own, on ${who}`)}
${calcRow("contracts", "Contracts traded in them", `volume on ${who}`)}
${calcRow("fees", `${who}'s earnings on them`, "at the figure put in above", true)}
${calcRow("saved", "Customers who finish with their lock's cash instead of $0", "their team lost after they locked")}
${calcRow("returned", "Cash those customers keep", "instead of $0", true)}
</table></div>`;

  const kept = (x: LockTally): string => (x.n ? `${(100 - (x.soldShareSum / x.n) * 100).toFixed(0)}%` : "–");
  const rows = (
    [
      ["In play: stake back", "the whole stake back in cash, with a fifth of the position or more still riding", back],
      ["In play: half the stake back", "half the stake back in cash or more, with 60% of the position still riding", half],
      ["Before the start: Max upside", `a floor of ${mean(wide.backShareSum, wide.n, 100)}% of the stake on average, with 60% of the position still riding`, wide],
    ] as Array<[string, string, LockTally]>
  )
    .map(
      ([name, gives, x]) =>
        `<tr><td class="lbl">${name}<small>${gives}</small></td><td><b>${num(x.n)}</b> · ${pct(x.n, x.eligible)}<small>of ${num(x.eligible)} retail tickets</small></td><td>${num(x.lost)}<small>had paid ${usd(x.lostStake)}, got $0</small></td><td><b class="ok">${usd(x.lostCash)}</b><small>instead of $0</small></td><td>${num(x.won)}</td><td>${usd(x.wonGaveUp)}<small>against riding to the full $1</small></td></tr>`,
    )
    .join("");

  const leagueRows = leagues
    .map(([l, c]) => {
      const r = openTallyOf(c, "all", "small");
      const b = lockTallyOf(c, "live_back80", "all", "small");
      return `<tr><td class="lbl">${esc(dkexLeague(l))}<small>${num(c.games)} games</small></td><td>${num(r.n)}<small>${usd(r.stake)} paid</small></td><td>${pct(r.lost, r.n)}</td><td>${pct(r.lostAheadEver, r.lost)}</td><td><b>${pct(b.n, b.eligible)}</b></td><td>${num(b.lost)}<small>${pct(b.lost, r.lost)} of those at $0</small></td><td><b class="ok">${usd(b.lostCash)}</b></td></tr>`;
    })
    .join("");

  const nextLeagueRows = leagues
    .map(([l, c]) => {
      const n = nextFigures(c);
      return `<tr><td class="lbl">${esc(dkexLeague(l))}<small>${num(c.games)} games</small></td><td>${num(n.retail.n)}</td><td><b>${pct(n.limit.n, n.limit.eligible)}</b></td><td>${pct(n.limit.lost, n.limit.n)}</td><td><b class="ok">${usd(n.limit.lostCash)}</b><small>${n.limitCentsOnDollar === null ? "" : `${n.limitCentsOnDollar}¢ on each $1 paid`}</small></td><td>${pct(n.zeroHold, n.retail.n)}</td><td>${pct(n.zeroBack, n.retail.n)}</td><td><b>${pct(n.zeroBoth, n.retail.n)}</b></td></tr>`;
    })
    .join("");

  const x = rec.exchange;
  const body = `${head}
${lead}
${tools}
<div class="strip facts"><span>Games counted <b>${num(t.games)}</b> <small>${leagues.length} leagues · files of ${span}</small></span><span>Tickets followed <b>${num(all.n)}</b> <small>${usd(all.stake)} paid</small></span><span>Retail tickets, $${num(SMALL_USD)} or less <b>${num(retail.n)}</b> <small>${pct(retail.n, all.n)} of all · mean ${meanTicket}</small></span></div>
<div class="kpis now">
<div><small>Retail tickets that finished at $0</small><b>${pct(retail.lost, retail.n)}</b><small>${num(retail.lost)} tickets · ${usd(retail.lostStake)} paid</small></div>
<div><small>Of those, ahead at some point</small><b>${pct(retail.lostAheadEver, retail.lost)}</b><small>${num(retail.lostAheadEver)} tickets · worth more than was paid, fees included</small></div>
<div><small>Could have taken the whole stake back in play</small><b>${pct(back.n, back.eligible)}</b><small>${num(back.n)} tickets · the rest of the position riding at no cost</small></div>
<div><small>Of those, their team then lost</small><b>${num(back.lost)} <i>tickets</i></b><small>paid ${usd(back.lostStake)}, got $0 · the lock returns ${usd(back.lostCash)}</small></div>
<div><small>For every 10 in 100 who lock in play</small><b>${num(Math.round(back.n / 10))} <i>orders</i></b><small>${contracts(back.sold / 10)} contracts on ${who}</small></div>
</div>

<section data-stop id="s-problem">${h2(1, "Where customers are lost")}
${why(`For ${who}`, `<p>A customer whose ticket goes to $0 has nothing left to trade with. ${pct(retail.lostAheadEver, retail.lost)} of them were ahead at some point in the game. That moment is what Lock in is for.</p>`)}
<p>Over these ${num(t.games)} games, ${num(retail.n)} tickets of $${num(SMALL_USD)} or less were opened on a team to win, for ${usd(retail.stake)}. <span class="hl">${num(retail.lost)} of them, ${pct(retail.lost, retail.n)}, finished at $0</span>, having paid ${usd(retail.lostStake)}.</p>
<p><span class="hl">${num(retail.lostAheadEver)} of those losing tickets (${pct(retail.lostAheadEver, retail.lost)}) were ahead at some point</span>: after they bought, their team traded at a price at which the ticket was worth more than had been put in, fees included. They had paid ${usd(retail.lostAheadStake)}. They were right for part of the game and still left with nothing.</p>
</section>

<section data-stop id="s-what">${h2(2, "What Lock in is")}
${why(`For ${who}`, `<p>A sportsbook customer knows the moment: ahead, with the game still on. Lock in is that moment on ${who}, at the market's own price. ${who} stays the exchange. Atticus takes no side of it.</p>`)}
<p>One button on an open position. It shows the customer three numbers: the cash they can take now (the floor), what the position pays in all if their team wins (the cap), and how much of what they paid that brings back. One tap takes it. The rest of the position stays theirs and keeps riding.</p>
<p>It is done on ${who}, from the customer's own account, at the market's price. <span class="hl">For ${who} it is one more order on its own exchange</span>, with the fee on it that every order in play carries.</p>
</section>

<section data-stop id="s-ticket">${h2(3, "Two real tickets")}
${why(`For ${who}`, `<p>These are two trades out of ${who}'s own file. The first leaves with the stake instead of nothing. The second still wins, a little less. Both end the night with money in the account.</p>`)}
${stories ? `<p>Both are trades in ${who}'s trade files, picked by a fixed rule and not by hand: the ticket nearest $50, bought between 25¢ and 75¢, in the latest game that has one of each. Lock in is taken at the first moment the whole stake could come back.</p><div class="opts">${stories}</div>` : '<p class="dim">No ticket of this size has reached stake back in the games counted so far.</p>'}
<h3 id="lock">Any ticket, at any price</h3>
<p>Put in a position and the team's price now. The card is what Lock in would show the customer. Arithmetic on the numbers typed in; nothing here places an order.</p>
${form}
${ticketLockHtml(quote, NOVIG_FEE_WORDS)}
</section>

<section data-stop id="s-replay">${h2(4, "The same, on every retail ticket")}
${why(`For ${who}`, `<p>${num(back.lost)} tickets in these games finished at $0 and would have finished with the money back. Whether a customer who gets their stake back trades again sooner is the question ${who}'s own records answer. No public data can.</p>`)}
<p>Each ticket is followed from its purchase to the result, and each lock is taken the first moment a real price makes it possible. No hindsight picks the moment.${sameMoment ? " The first two rows become possible at the same price, so the same tickets could take either: they are two choices at one moment, not two groups of customers." : ""}</p>
<div class="tbl"><table><tr><th>The lock, and what it gives</th><th>Tickets that could take it</th><th>Their team then lost</th><th>The lock returns to those</th><th>Their team won</th><th>Winners give up</th></tr>${rows}</table></div>
<p><span class="hl">${pct(back.n, back.eligible)} of retail tickets could have taken their whole stake back in play</span>, on average ${mean(back.minutesSum, back.n)} minutes after the start, with ${kept(back)} of the position still riding. <span class="hl">${num(back.lost)} of those then lost</span>: ${usd(back.lostStake)} paid, $0 back. With the lock, ${usd(back.lostCash)} back. That is ${pct(back.lost, retail.lost)} of every retail ticket that finished at $0.</p>
<p>The chance does not last. Once the stake could come back, it stayed that way for ${mean(back.heldMinutesSum, back.n)} minutes on average before the price fell back, and for ten minutes or more on ${pct(back.held10, back.n)} of tickets. A customer has to be shown it when it is there.</p>
<div class="note"><b>What it costs the winners.</b> The ${num(back.won)} who locked and then won would have collected ${usd(back.wonGaveUp)} less than by riding. A lock moves money from the games a customer wins to the games they lose. Over many games the two come close, and the difference is the fees and the spread. What changes is how many customers end a night with nothing.</div>
</section>

<section data-stop id="s-leagues">${h2(5, "League by league")}
${why(`For ${who}`, "<p>A lock is only counted at a price that traded. A league with few trades in play shows fewer locks here than its customers would have had.</p>")}
<p>The same count, one league at a time, the busiest first. Retail tickets only.</p>
<div class="tbl"><table><tr><th>League</th><th>Retail tickets</th><th>Finished at $0</th><th>Of those, ahead at some point</th><th>Could take the whole stake back in play</th><th>Of those, their team then lost</th><th>The lock returns to those</th></tr>${leagueRows}</table></div>
</section>

<section data-stop id="s-next">${h2(6, "What comes after the button")}
${why(`For ${who}`, `<p>The button reaches a ticket that could take its stake back. ${pct(retail.lost - back.lost, retail.lost)} of the retail tickets that finished at $0 never could. These three pieces are the next version, measured on the same tickets. Each is still the customer's own order on ${who}.</p>`)}
<p>The button is the first version. The same files show three things it should do next. None of them is in any product yet; each is measured here the way the button is, on every retail ticket, at prices that traded.</p>
<h3>A loss limit, for the ticket that goes the wrong way</h3>
<p>The customer sets it once: if the ticket falls to half of what was paid, close it and keep what is left. <span class="hl">${pct(nx.limit.n, nx.limit.eligible)} of retail tickets fell that far during the game</span>, and ${pct(nx.limit.lost, nx.limit.n)} of those finished at $0.</p>
<p>With the limit, those ${num(nx.limit.lost)} tickets finish with ${usd(nx.limit.lostCash)} in all and not with $0${nx.limitCentsOnDollar === null ? "" : `: ${nx.limitCentsOnDollar}¢ back on each dollar paid. It is less than half because a falling price moves in jumps, and the fee comes off`}.</p>
${limitTold ? `<div class="opts">${limitTold}</div>` : ""}
<p><span class="hl">Retail tickets that finish at $0: ${pct(nx.zeroHold, nx.retail.n)} as it is today, ${pct(nx.zeroBack, nx.retail.n)} with stake back, ${pct(nx.zeroBoth, nx.retail.n)} with stake back and the loss limit together.</span></p>
<div class="tbl"><table><tr><th>League</th><th>Retail tickets</th><th>Fell to half of what was paid</th><th>Of those, finished at $0</th><th>The limit returns to those</th><th>Finish at $0 today</th><th>With stake back</th><th>With stake back and the limit</th></tr>${nextLeagueRows}</table></div>
<div class="note"><b>What it costs.</b> A limit closes tickets that would have come back. ${num(nx.limit.won)} of the ${num(nx.limit.n)} (${pct(nx.limit.won, nx.limit.n)}) went on to win, and with the limit they collect ${usd(nx.limit.wonGaveUp)} less. It is the customer's choice, at a level the customer picks. Like the button, it creates no money: it is the market's price at that moment. What changes is how many customers end a night with nothing.</div>
<h3>It is not the same ticket at every price</h3>
<p>What a loss limit does depends on what was paid. A long shot falls to half most of the time and seldom comes back. A favourite falls less often and comes back more often. So the level is the customer's choice, half unless they pick a third or two thirds, and each ticket is shown its own record beside it: of 100 tickets bought near this price, how many fell that far and how many of those went on to win.</p>
${paidTableHtml(t)}
<h3>Set once, not watched for</h3>
<p>The chance to take the stake back came ${mean(back.minutesSum, back.n)} minutes after the start on average. <span class="hl">${pct(back.heldUnder5, back.n)} of the time it closed again within five minutes, and for ${pct(back.gone20, back.n)} of tickets it had gone for good twenty minutes after it came.</span> A customer who chooses "take my stake back when it is there" at the moment they buy does not have to be looking when it comes.</p>
${setOnce}
<h3>Choices that fit the ticket</h3>
<p>${pct(nx.retail.noBack, nx.retail.n)} of retail tickets were bought at a price from which the whole stake can never come back with part of the position left riding. Stake back is not a real choice for them, and a fixed menu shows it anyway. The next version works the choices out for each ticket at its price and names them by what comes back: half the stake, the stake, the stake and a half, or all of it. The card in section 3 already does.</p>
<p>The first chance is not always the best one. ${pct(nx.back60.n, back.n)} of the tickets that could take their stake back could also have done it with two fifths or more of the position left riding, then or later. ${pct(nx.plus.n, nx.plus.eligible)} of retail tickets could have taken back the stake and half as much again and still had a fifth or more of the position riding. Which choice to show first, by league and by the point of the game, is what this record is kept for.</p>
</section>

<section data-stop id="s-adds">${h2(7, `What it adds for ${who}`)}
${why(`For ${who}`, `<p>Every lock is one more order on ${who}. The last box starts at 1¢: the fee on a trade in play is at most 1.5¢ a contract, and a quarter of it is credited to the resting side. Put in what ${who} earns on a contract in all.</p>`)}
<p>The counts are retail tickets on the whole exchange. The third box is an assumption, since nobody knows how many customers lock until it is in front of them. A ticket can take one lock, so the choices are alternatives, not a sum. The last one is stake back and the loss limit run together, whichever comes first.</p>
${calc}
</section>

<section data-stop id="s-pilot">${h2(8, `What ${who}'s own records would answer`)}
${why("The ask", `<p>Step one needs no change to the product and nothing shown to a customer. It turns the public numbers on this page into ${who}'s own.</p>`)}
<p>Five things this page cannot know, because the public files do not carry them:</p>
<ul class="asks">
<li><b>Which trades are customers'.</b> The files hold every trader's, market makers' among them.</li>
<li><b>Which trades are a customer getting out.</b> A holder leaves a position by buying the other team, and in the files that is the same row as a new customer backing the other team. ${who}'s records tell them apart.</li>
<li><b>How many customers lock.</b> The 10 in 100 here is a placeholder.</li>
<li><b>Whether they come back.</b> Does a customer who got their stake back trade again sooner, and more often, than one who finished at $0? That needs account history.</li>
<li><b>Which choice brings them back.</b> Stake back, a loss limit, or neither. Section 6 says what each does to a ticket. Only account history says what it does to the customer.</li></ul>
<p>Two steps:</p>
<ol class="steps">
<li><b>In the shadow.</b> These same tables on ${who}'s own records as customers trade, account numbers scrambled, with who came back added. Nothing changes in the product.</li>
<li><b>Live.</b> The button in front of a small share of customers, measured against the rest.</li></ol>
</section>

<h2>Notes and limits</h2>
<ul class="limits">
<li><b>Source.</b> ${who}'s daily trade files, ${num(rec.days)} days of them, ${span}, and ${who}'s market history for each game's teams, scheduled start and result. A day's file is published after the day ends, Eastern time, so this page ends with the last one read.</li>
<li><b>What is covered.</b> Markets on a team to win a game in the ${esc(covered)}: ${num(x.winnerTakes)} of the ${num(x.takes)} trades in those files and ${pct(x.winnerContracts, x.contracts, 1)} of the contracts. Combos are ${pct(x.comboContracts, x.contracts)} of the contracts and are not covered: the files do not name a combo's legs. No other market is covered. A game is counted once its market settled with a winner inside the days read: ${num(t.games)} of the ${num(rec.listed)} that traded.</li>
<li><b>Whose trades.</b> Every trader on the exchange. The files do not say which trades are customers'. Only the side that took a price is counted as a ticket; the side whose order was resting is not. Some runs of one size at one price, a few seconds apart for days, look made by a program and are counted, as nothing in the files sets them apart.</li>
<li><b>Trades under $1.</b> Left out, as tickets and as prices: ${num(x.underTakes)} trades, ${pct(x.underTakes, x.winnerTakes)} of the trades on these markets and ${pct(x.underContracts, x.winnerContracts, 1)} of the contracts. Nearly all are about a quarter of a contract, the same size at the same price many times a second before a game.</li>
<li><b>What a ticket is.</b> A trade between 5¢ and 95¢, counted for the side that took the price, followed to the result as if held. On ${who} a holder gets out by buying the other team, which the files show as a trade on the other team: it is counted as a ticket there, and the first ticket is still followed to the end. One person's three buys are three tickets.</li>
<li><b>Real prices.</b> A team's price at a moment is one minus what was paid for the other team at that moment, for the contracts in that trade. Every lock is worked out at such a price. The files carry no order book: a ticket larger than that trade would need more at that price than the files show.</li>
<li><b>Time.</b> Trades are stamped to the millisecond. A game's start is its scheduled start in ${who}'s history.</li>
<li><b>Retail.</b> A ticket that cost $${num(SMALL_USD)} or less. The larger ones are ${pct(all.n - retail.n, all.n, 1)} of tickets and ${pct(all.stake - retail.stake, all.stake)} of the money, would move the price, and are left out of every figure below the top strip.</li>
<li><b>Fees.</b> ${who} charges the side that takes a price 6% of the price times one minus the price on each contract, at most 1.5¢, on trades in play. Before the start it charged nothing until 30 November 2026 and has charged half that rate since. Here the in-play rate is counted on every trade, on the purchase and again on the lock, so a ticket bought before the start is counted as costing a little more than it did.</li>
<li><b>The next version.</b> Section 6 is the same replay under rules a customer could set in advance, each taken at the first price that meets it. A loss limit is counted at the first trade at or under its level, between 5¢ and 95¢; a ticket whose price fell under 5¢ in one step is not reached. It is measured, not yet built into a product.</li>
<li><b>What this is not.</b> A forecast of how many customers lock, or of what a lock does to whether they come back.</li>
</ul>`;
  return page(input, body, true);
}

function page(input: NovigInput, body: string, withGuide: boolean): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><meta name="referrer" content="no-referrer">
<title>Lock in on ${esc(input.audience.short)} · ${esc(input.audience.name)}</title>
<style>
${SPORTS_PAGE_STYLE}
${LOCK_STYLE}
${PAGE_STYLE}
${EXCHANGE_STYLE}
</style></head><body><main>
${body}
<footer><p><b>Source.</b> ${esc(input.audience.short)}'s public daily trade files and market history. Nothing on this page places an order. Prepared by Atticus Trade, Inc. for ${esc(input.audience.name)}.</p></footer>
</main>${withGuide ? `<div id="guidebar"><button type="button" id="g-prev">Back</button><span id="g-count"></span><button type="button" id="g-next">Next</button><button type="button" id="g-close">Close the guide</button></div><script>${GUIDE_SCRIPT}</script><script>${EXCHANGE_SCRIPT}</script>` : ""}</body></html>`;
}

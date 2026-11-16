/**
 * The founder's brief for one meeting: what to say, the figures behind it, what they come to
 * for the reader's company under three stated cases, what is asked for, and what is not known.
 * An internal page (audiences.ts): never under a reader's key, never sent.
 *
 * Every figure is read from the same replay the reader's page shows, so the two agree whenever
 * they are opened. The words are the brief's own and are written to be read aloud or printed.
 * Unlike the reader's page it says how a lock is made: it is the company's own.
 */

import type { FeeTerms } from "./analytics";
import { CASES, MIN_GAMES, caseOf, perThousand, seasonOf, baseOf, type BriefBase, type CaseInput, type CaseResult } from "./brief";
import { MICRO_PER_CENT, centsOf, lockTerms, netBid, stakeBackSold } from "./lockMath";
import { PAGE_STYLE, nextFigures, type BookCount } from "./prospectHtml";
import { SMALL_USD, dollars, esc, et, league, mean, num, paidLimitTable, pct, usd, type RecordingRow } from "./replayHtml";
import { SPORTS_PAGE_STYLE } from "./reportHtml";
import { SLIP_PERCENT, backStories, lockTallyOf, openTallyOf, type LockTally, type ReplayReport } from "./tapeReplay";

/** The meeting this brief is for. */
export const MEETING = { who: "Johnny Chen, CEO, Prospect Markets", when: "Tuesday 17 November 2026", reader: "Prospect", company: "Prospect Markets", readerPage: "/prospect" };

export interface BriefInput {
  base: string;
  key: string;
  /** the internal pages' line of links */
  nav: string;
  report: ReplayReport;
  recording: RecordingRow[];
  fee: FeeTerms;
  feeWords: string;
  book: BookCount | null;
  /** the case typed into the page */
  own: CaseInput;
}

const BRIEF_STYLE = `.warn{border-left:3px solid var(--warm);background:#fffaf0;border-radius:0 8px 8px 0;padding:12px 16px;margin:16px 0;max-width:780px;font-size:14.5px}
section>dl,section>.warn,section>h3{max-width:780px}dl.qa dt{font-weight:600;margin:14px 0 2px}dl.qa dd{margin:0;color:#374151}
ol.say,ul.say{padding-left:22px;margin:8px 0}ol.say li,ul.say li{margin:8px 0}
td.r,th.r{text-align:right}td.say{white-space:normal;min-width:260px;color:#374151}tr.total td{font-weight:600;background:#fafafa}tr.dimrow td{color:var(--dim)}
form.own{display:flex;flex-wrap:wrap;gap:12px 18px;align-items:flex-end;margin:14px 0;padding:14px 16px;border:1px solid var(--line);border-radius:10px;background:#fafafa}form.own label{display:flex;flex-direction:column;gap:4px;font-size:13px;color:var(--dim)}form.own input{font:inherit;font-size:15px;padding:6px 8px;border:1px solid var(--line);border-radius:6px;background:#fff;width:150px}form.own button{font:inherit;padding:7px 14px;border:0;border-radius:6px;background:var(--k);color:#fff;cursor:pointer}
@media print{form.own button,nav{display:none!important}td.say{min-width:160px}section>dl,section>.warn,section>h3{max-width:none}}`;

const whole = (v: number): string => num(Math.round(v));
const cents = (micro: number): string => dollars(Math.round(micro / MICRO_PER_CENT));
const share = (v: number): string => `${(v * 100).toFixed(0)}%`;
const times = (v: number): string => `${num(v, 2)}×`;

export function renderBriefHtml(input: BriefInput): string {
  const { report: r, fee } = input;
  const t = r.all;
  const who = MEETING.reader;
  const h2 = (n: number, title: string): string => `<h2><span class="n">${n}</span>${title}</h2>`;
  const head = `${input.nav}<h1>${esc(who)} meeting brief</h1>
<p class="by">Internal. Not for sending. · ${esc(MEETING.who)} · ${esc(MEETING.when)}</p>
<p class="lead">What to say, the numbers behind it, what they are worth to ${esc(who)}, what we ask for, and what we do not know.</p>
<p class="sub dim">Every figure is worked out now from the same replay as ${esc(who)}'s page, so the two always agree. Read it again on Monday: the numbers move as games finish.</p>
<div class="tools"><button type="button" onclick="window.print()">Print or save as PDF</button></div>`;
  if (!t.games) return page(`${head}<p class="lead">No game has finished yet.</p>`);

  const all = openTallyOf(t);
  const retail = openTallyOf(t, "all", "small");
  const back = lockTallyOf(t, "live_back80", "all", "small");
  const half = lockTallyOf(t, "live_half", "all", "small");
  const base = baseOf(t, t.games, fee);
  const k = perThousand(base);
  const season = seasonOf(r, fee);
  const leagues = Object.entries(r.byLeague)
    .map(([l, x]) => `${league(l)} ${x.games}`)
    .join(" · ");
  const span = t.firstStartMs !== null && t.lastStartMs !== null ? `${et(t.firstStartMs)} to ${et(t.lastStartMs)}` : "";
  const recordingBy = new Map<string, number>();
  for (const g of input.recording) recordingBy.set(g.league, (recordingBy.get(g.league) ?? 0) + 1);
  const recordingWords = [...recordingBy].map(([l, n]) => `${league(l)} ${n}`).join(" · ");
  const meanTicket = retail.n ? cents(retail.stake / retail.n) : "–";
  const kept = back.n ? `${(100 - (back.soldShareSum / back.n) * 100).toFixed(0)}%` : "–";
  const deep = [input.book?.pre ? `${share(input.book.pre.deepShare)} before the start` : "", input.book?.live ? `${share(input.book.live.deepShare)} in play` : ""].filter(Boolean).join(", ");
  const thinNames = season.thin.map(league);
  const countedNames = season.counted.map(league);
  const thinNote = season.thin.length
    ? `<div class="warn"><b>${esc(thinNames.join(" and "))}: too few games to carry to a season.</b> ${season.leagues
        .filter((l) => l.thin)
        .map((l) => `${league(l.league)} rests on ${whole(l.sample.games)} ${l.sample.games === 1 ? "game" : "games"}`)
        .join("; ")}. Its figures are in sections 3 and 4, and it is left out of every season total and every case until ${MIN_GAMES} games are in. The totals in sections 5 and 6 rise when it is counted.</div>`
    : "";

  // 1 · the pitch
  const pitch = `<ol class="say">
<li>On the exchange ${esc(who)} sends orders to, <b>${pct(retail.lost, retail.n)} of retail tickets finish at $0</b>, and <b>${pct(retail.lostAheadEver, retail.lost)} of those were ahead</b> at some point in the game.</li>
<li>Lock in is one button on an open position. The customer takes the stake back in cash, or part of it, and the rest keeps riding.</li>
<li>It is the customer's own order on the exchange, at the market's price. Nobody is the house: not ${esc(who)}, not us.</li>
<li><b>${pct(back.n, back.eligible)} of retail tickets could have taken the whole stake back in play.</b> ${num(back.lost)} of those then lost, and would have left with their money and not with nothing.</li>
<li>The ask is a shadow step on ${esc(who)}'s own customers, with no change to the platform. It measures the one thing public data cannot: whether a customer who got their stake back trades again.</li>
</ol>`;

  // 3 · numbers to know
  const row = (label: string, figure: string, say: string): string => `<tr><td class="lbl">${label}</td><td><b>${figure}</b></td><td class="say">${say}</td></tr>`;
  const numbers = `<div class="tbl"><table><tr><th>What</th><th>Figure</th><th>How to say it, and what it rests on</th></tr>
${row("Games counted", num(t.games), `${esc(leagues)}${span ? `, ${esc(span)}` : ""}. A small sample, growing every night. The same rule is applied to every ticket.`)}
${row(`Retail tickets ($${num(SMALL_USD)} or less)`, num(retail.n), `${pct(retail.n, all.n)} of all tickets, ${usd(retail.stake)} paid, mean ${meanTicket}. The larger ones are left out because they would move the price.`)}
${row("Finished at $0", `${pct(retail.lost, retail.n)}`, `${num(retail.lost)} tickets, ${usd(retail.lostStake)} paid. More than half of retail tickets end with nothing.`)}
${row("Of those, ahead at some point", `${pct(retail.lostAheadEver, retail.lost)}`, `${num(retail.lostAheadEver)} tickets, ${usd(retail.lostAheadStake)} paid. "Ahead" means selling everything at a real price would have paid more than they put in, fees included.`)}
${row("Could take the whole stake back in play", `${pct(back.n, back.eligible)}`, `${num(back.n)} tickets, on average ${mean(back.minutesSum, back.n)} minutes after the scheduled start, with ${kept} of the position still riding.`)}
${row("Of those, their team then lost", num(back.lost), `${pct(back.lost, retail.n, 1)} of all retail tickets and ${pct(back.lost, retail.lost)} of the ones that finished at $0. They paid ${usd(back.lostStake)} and got $0. With the lock: ${usd(back.lostCash)} back.`)}
${row("How long the chance lasts", `${mean(back.heldMinutesSum, back.n)} min`, `On average, before the price fell back. Ten minutes or more on ${pct(back.held10, back.n)} of tickets. This is why it has to be a button shown at the moment, not something the customer works out.`)}
${row("What it costs the winners", usd(back.wonGaveUp), `${num(back.won)} locked and then won. They collect ${usd(back.wonGaveUp)} less than by riding, about ${back.won ? cents(back.wonGaveUp / back.won) : "–"} each. Say this before he asks. A lock moves money from the nights a customer wins to the nights they lose.`)}
${row("Half the stake back, in play", `${pct(half.n, half.eligible)}`, `${num(half.n)} tickets could take half or more back with 60% still riding. ${num(half.lost)} then lost and keep ${usd(half.lostCash)}.`)}
${row("One lock, on average", `${back.n ? num(back.sold / 100 / back.n, 1) : "–"} contracts`, `and ${back.n ? cents(back.fee / back.n) : "–"} in exchange fees at ${esc(input.feeWords)}. A lock is a small order.`)}
${deep ? row("Depth behind the best price", deep, "Share of readings with 1,000 contracts or more at the exchange's best price. A retail lock gets the price shown.") : ""}
</table></div>`;

  // 4 · per 1,000 tickets
  const unit = `<div class="tbl narrow"><table><tr><th>Of every 1,000 retail tickets</th><th class="r">Count</th><th>Money</th></tr>
<tr><td class="lbl">Finish at $0</td><td class="r"><b>${whole(k.lost)}</b></td><td>${usd(k.lostStake)} paid, nothing back</td></tr>
<tr><td class="lbl">Of those, were ahead at some point</td><td class="r">${whole(k.lostAhead)}</td><td></td></tr>
<tr><td class="lbl">Could take the whole stake back in play</td><td class="r"><b>${whole(k.locks)}</b></td><td></td></tr>
<tr><td class="lbl">Of those, the team then loses</td><td class="r"><b>${whole(k.saved)}</b></td><td>keep ${usd(k.savedCash)} and not $0</td></tr>
<tr><td class="lbl">Of those, the team then wins</td><td class="r">${whole(k.won)}</td><td>collect ${usd(k.wonGaveUp)} less than by riding</td></tr>
<tr><td class="lbl">If every one of them locked: contracts traded</td><td class="r">${whole(k.sold / 100)}</td><td>${usd(k.lockFee)} in exchange fees</td></tr>
${k.openFee === null ? "" : `<tr class="dimrow"><td class="lbl">For comparison: buying the 1,000 tickets</td><td class="r">${whole(k.qty / 100)}</td><td>${usd(k.openFee)} in exchange fees</td></tr>`}
</table></div>`;

  // 5 · a season at this rate
  const seasonRow = (name: string, b: BriefBase, sample: BriefBase | null, games: string, note: string, cls = ""): string =>
    `<tr${cls ? ` class="${cls}"` : ""}><td class="lbl">${name}</td><td class="r">${sample ? whole(sample.games) : ""}</td><td class="r">${sample && sample.games ? whole(sample.tickets / sample.games) : ""}</td><td class="r">${games}</td><td class="r">${whole(b.tickets)}</td><td class="r">${whole(b.locks)}</td><td class="r">${usd(b.lockFee)}</td><td>${note}</td></tr>`;
  const seasonTable = `<div class="tbl"><table><tr><th>League</th><th class="r">Games counted</th><th class="r">Retail tickets a game</th><th class="r">Regular-season games</th><th class="r">A season: retail tickets</th><th class="r">A season: could take the stake back</th><th class="r">Exchange fees if every one locked</th><th></th></tr>
${season.leagues.map((l) => seasonRow(league(l.league), l.season, l.sample, whole(l.seasonGames), l.thin ? "not counted: too few games" : "counted", l.thin ? "dimrow" : "")).join("")}
${seasonRow(`Total${countedNames.length ? `: ${esc(countedNames.join(" + "))}` : ""}`, season.total, null, "", "the whole exchange", "total")}
</table></div>`;

  // 6 · the cases
  const cases: Array<[string, CaseInput, CaseResult]> = [
    ["Bear", CASES.bear, caseOf(season.total, CASES.bear)],
    ["Base", CASES.base, caseOf(season.total, CASES.base)],
    ["Bull", CASES.bull, caseOf(season.total, CASES.bull)],
    ["Your own", input.own, caseOf(season.total, input.own)],
  ];
  const caseRow = (label: string, small: string, f: (c: CaseInput, x: CaseResult) => string, cls = ""): string =>
    `<tr${cls ? ` class="${cls}"` : ""}><td class="lbl">${label}${small ? `<small>${small}</small>` : ""}</td>${cases.map(([, c, x]) => `<td class="r">${f(c, x)}</td>`).join("")}</tr>`;
  const caseTable = `<div class="tbl"><table><tr><th>A regular season${countedNames.length ? ` of ${esc(countedNames.join(" and "))}` : ""}, winner markets</th>${cases.map(([name]) => `<th class="r">${name}</th>`).join("")}</tr>
${caseRow(`${esc(who)}'s share of the exchange's retail tickets`, "assumption", (c) => `${num(c.sharePct, 2)}%`, "dimrow")}
${caseRow("Of 100 customers who could lock, how many do", "assumption", (c) => num(c.adoptionPct, 2), "dimrow")}
${caseRow("The exchange's volume against today's", "assumption", (c) => times(c.growth), "dimrow")}
${caseRow(`${esc(who)}'s retail tickets`, "", (_c, x) => whole(x.tickets))}
${caseRow("Paid for them", "", (_c, x) => usd(x.stake))}
${caseRow("Exchange fees on buying them", `at ${esc(input.feeWords)}`, (_c, x) => (x.openFee === null ? "–" : usd(x.openFee)))}
${caseRow("Tickets that could take the stake back", "", (_c, x) => whole(x.couldLock))}
${caseRow("Locks taken", "", (_c, x) => `<b>${whole(x.locks)}</b>`)}
${caseRow("Contracts traded in those locks", "", (_c, x) => whole(x.contracts))}
${caseRow("Exchange fees on those locks", "the direct money", (_c, x) => `<b>${usd(x.lockFee)}</b>`)}
${caseRow("The same, a month", "over twelve months", (_c, x) => usd(x.lockFee / 12))}
${caseRow("Added to the fees on buying", "", (_c, x) => (x.lockFeeShare === null ? "–" : `+${(x.lockFeeShare * 100).toFixed(1)}%`))}
${caseRow(`Each 10% of the exchange fee that ${esc(who)} keeps`, "its share is not public", (_c, x) => usd(x.lockFee / 10))}
${caseRow("Tickets that end with the stake back and not $0", "the retention case", (_c, x) => `<b>${whole(x.saved)}</b>`)}
${caseRow("Cash those customers keep", "", (_c, x) => usd(x.savedCash))}
${caseRow("Winners who locked collect less by", "", (_c, x) => usd(x.wonGaveUp))}
</table></div>
<form method="get" action="${esc(input.base)}/brief#s-cases" class="own"><input type="hidden" name="k" value="${esc(input.key)}">
<label>Your own case: share of the exchange, %<input name="share" type="number" min="0" max="100" step="0.1" value="${input.own.sharePct}"></label>
<label>Of 100 who could, how many lock<input name="adoption" type="number" min="0" max="100" step="1" value="${input.own.adoptionPct}"></label>
<label>Exchange volume against today, times<input name="growth" type="number" min="0" max="100" step="0.1" value="${input.own.growth}"></label>
<button type="submit">Work it out</button></form>`;
  const [bear, mid, bull] = [cases[0][2], cases[1][2], cases[2][2]];
  const caseWords = `<ul class="say">
<li><b>The fees on locks are small.</b> ${usd(bear.lockFee)} to ${usd(bull.lockFee)} a season for the exchange across the three cases, ${usd(mid.lockFee)} in the base case, and ${esc(who)} keeps only part of that. Do not sell Lock in on fee volume.</li>
${mid.lockFeeShare === null ? "" : `<li><b>Locks add about ${(mid.lockFeeShare * 100).toFixed(1)}% to the exchange fees ${esc(who)}'s retail tickets already produce</b> in the base case, and ${bull.lockFeeShare === null ? "more" : `${(bull.lockFeeShare * 100).toFixed(1)}%`} in the bull case. Real, and not the reason to do it.</li>`}
<li><b>The case is the customers.</b> In the base case ${whole(mid.saved)} tickets a season end with the stake back and not $0, and ${usd(mid.savedCash)} stays in customers' accounts. What a customer who stays is worth to ${esc(who)} is ${esc(who)}'s number. Ask for it: it is the business case, and only they have it.</li>
<li><b>These are winner markets in ${esc(countedNames.join(" and ") || "the leagues counted")} only.</b> Spreads, totals, player markets, parlays, playoffs and every other sport are not in them. They are a floor, not the whole of what ${esc(who)} will carry.</li>
</ul>`;

  // 7 · what we charge
  const charge = `<p><b>What we sell.</b> A software licence for Lock in on ${esc(who)}'s platform: when to show it, how much to sell, the three numbers the customer sees, and the measurement of what it does to who comes back.</p>
<ol class="say">
<li><b>Shadow step: free.</b> Our proposal is 30 days. It costs ${esc(who)} nothing and changes nothing on the platform.</li>
<li><b>Live pilot: a flat monthly fee.</b> The button in front of a small share of customers.</li>
<li><b>Rollout: a flat platform fee that steps up in tiers with the number of locks a month.</b></li>
</ol>
<p><b>Why flat, and not a share of each trade.</b> Two reasons. We are not registered, and being paid per trade is a question for a lawyer before it is an offer (<code>docs/event-counsel-questions.md</code>). And the fees on locks are too small to share: ${usd(mid.lockFee / 12)} a month for the whole exchange fee in the base case.</p>
<p><b>The anchor to hold in your head.</b> In the base case the exchange's fees on ${esc(who)}'s locks are about ${usd(mid.lockFee / 12)} a month (${usd(bear.lockFee / 12)} bear, ${usd(bull.lockFee / 12)} bull), and ${esc(who)} keeps a part of that. Any licence fee above its part is paid for by customers who stay, not by fee volume. That is the argument to win, and the shadow step is what gives the evidence for it. This is why the first step is free.</p>
<p><b>On Tuesday, say the shape and not a number.</b> If pressed: "A flat monthly platform fee that steps up with usage. We put numbers on it once the shadow step shows your volume. The shadow step costs you nothing."</p>
<p><b>Do not commit to:</b> a price, exclusivity, a share of each trade, or a date for going live.</p>`;

  // 8 · lock in and selling out, on the ticket the reader's page tells
  const told = backStories(r.stories);
  const st = told.find((s) => !s.won) ?? told[0];
  let versus = "";
  if (st) {
    const pos = { qty: st.qty, price: st.price };
    const net = netBid(fee, st.bid);
    const sold = stakeBackSold(pos, net, fee);
    const terms = sold === null ? null : lockTerms(pos, sold, st.bid, fee);
    if (terms) {
      const cash = centsOf(terms.cash, "down");
      const cap = centsOf(terms.cap, "down");
      const full = centsOf(terms.fullWin, "down");
      const out = centsOf(pos.qty * net, "down");
      versus = `<p>The losing ticket on ${esc(who)}'s page: ${num(st.qty / 100, 2)} contracts of ${esc(st.team)} at ${num(st.price / 100, 2)}¢, ${dollars(centsOf(terms.stake, "up"))} paid. Later the price is ${num(st.bid / 100, 2)}¢.</p>
<div class="tbl narrow"><table><tr><th>At that moment</th><th class="r">Cash now</th><th class="r">If the team loses</th><th class="r">If the team wins</th><th>Still in the game</th></tr>
<tr><td class="lbl">Hold</td><td class="r">$0.00</td><td class="r">$0.00</td><td class="r">${dollars(full)}</td><td>yes, all of it</td></tr>
<tr><td class="lbl">Sell everything</td><td class="r">${dollars(out)}</td><td class="r">${dollars(out)}</td><td class="r">${dollars(out)}</td><td>no</td></tr>
<tr class="total"><td class="lbl">Lock in: stake back</td><td class="r">${dollars(cash)}</td><td class="r">${dollars(cash)}</td><td class="r">${dollars(cap)}</td><td>yes, ${num(terms.kept / 100, 2)} contracts, at no cost</td></tr>
</table></div>
<p class="dim">Behind it: Lock in sells ${num(terms.sold / 100, 2)} of the ${num(st.qty / 100, 2)} contracts at ${num(st.bid / 100, 2)}¢, just enough to return what was paid after the fee.</p>`;
    }
  }
  const liveTrades = t.tape.live.buys + t.tape.live.sells;
  const versusWords = `<ul class="say">
<li><b>The price is the same.</b> Both are at the market's price for a contract. Selling everything brings more cash now only because every contract is sold. It ends the position.</li>
<li><b>Lock in sells part.</b> Stake back sells just enough to return what was paid. From then on the worst case is break even and the rest of the position rides for free. Before the start the other choices sell 40%, 60% or 80%. In play they are worked out for the ticket: half the stake back, the stake, more than the stake, or all of it (section 9).</li>
<li><b>A sportsbook's cash-out is different again.</b> It is the house's price, with the house's margin, and the house is on the other side. Here the price is the market's and nobody is on the other side.</li>
<li><b>If he asks "is this just the customer selling part of the position?"</b> Yes. It is their own order. What is new is that it is one tap inside the platform, sized for them, shown at the moment it is possible (the chance lasts ${mean(back.heldMinutesSum, back.n)} minutes on average), and measured. Customers do get out by hand today: ${pct(t.tape.live.sells, liveTrades)} of trades in play are a holder's sale. Nothing shows them the part that returns the stake. Keep that figure for when he doubts the demand; it is not on his page.</li>
</ul>`;

  // 9 · the next version
  const nx = nextFigures(t);
  const slip = lockTallyOf(t, "live_back_slip", "all", "small");
  const everything = lockTallyOf(t, "live_all", "all", "small");
  const nextRow = (name: string, x: LockTally | null, say: string): string =>
    `<tr><td class="lbl">${name}</td><td class="r">${x ? pct(x.n, x.eligible) : "–"}</td><td class="r"><b>${pct(retail.lost - (x ? x.lost : 0), retail.n)}</b></td><td class="r">${x ? num(x.lost) : "–"}</td><td class="r">${x ? num(x.won) : "–"}</td><td class="r">${x ? whole(x.sold / 100) : "–"}</td><td class="say">${say}</td></tr>`;
  const nextTable = `<div class="tbl"><table><tr><th>Rule, set in advance</th><th class="r">Tickets that use it</th><th class="r">Finish at $0</th><th class="r">Losers it reaches</th><th class="r">Winners it costs</th><th class="r">Contracts sold</th><th>How to say it</th></tr>
${nextRow("Hold: no rule", null, `${num(retail.lost)} of ${num(retail.n)} retail tickets end with nothing. Contracts bought: ${whole(retail.qty / 100)}.`)}
${nextRow("Stake back, the first time it is there", back, "The button of today, taken every time. The line the others are measured against.")}
${nextRow("Loss limit at half the stake", nx.limit, `Closes the ticket when it is worth half of what was paid. ${pct(nx.limit.lost, nx.limit.n)} of the tickets that fall that far go on to lose.${nx.limitCentsOnDollar === null ? "" : ` It returns ${nx.limitCentsOnDollar}¢ on each $1 paid, not 50¢: a falling price moves in jumps.`}`)}
${nextRow("Stake back or the loss limit, whichever comes first", nx.both, "The whole of the next version on one ticket. Nearly every ticket ends with something.")}
${nextRow("Stake and a half back, a fifth or more riding", nx.plus, "The choice above stake back, for a ticket that has run.")}
${nextRow("Everything, when stake back first comes", everything, "Selling out at that moment. It is on the menu as the last choice, never the first.")}
${nextRow(`Stake back on the way down (${SLIP_PERCENT}% slip)`, slip, "Ours. Waits while the price keeps rising and takes the stake back when it turns. Fewer winners pay for it, and fewer losers are reached. Not on any reader's page.")}
</table></div>`;
  const nextWords = `<ul class="say">
<li><b>The line.</b> "The button is the first version. On the same tickets we have measured the next three things it should do, and nobody else has."</li>
<li><b>One: a loss limit.</b> ${pct(retail.lost - back.lost, retail.lost)} of the retail tickets that finish at $0 never could take the stake back, so the button never reaches them. A limit set at the moment of buying does. ${pct(nx.limit.n, nx.limit.eligible)} of retail tickets fall to half of what was paid at some point in play.</li>
<li><b>The limit is not the same ticket at every price.</b> The table under this list has it by the price paid. A long shot falls to half most of the time and seldom comes back. A favourite falls less often and comes back more often. We looked for a level that is best in money for each price and there is none: a lower level closes fewer tickets that would have won, and leaves less on each one it closes. So the level is the customer's, half unless they pick a third or two thirds, and the card shows their own ticket's record beside it. Which level customers keep is one of the things a pilot measures.</li>
<li><b>Two: set once, in advance.</b> The chance to take the stake back closes again within two minutes ${pct(back.heldUnder2, back.n)} of the time, and for ${pct(back.gone20, back.n)} of tickets it is gone for good twenty minutes after it comes. A customer who is not looking misses it. A lock chosen when they buy does not.</li>
<li><b>Three: choices that fit the ticket.</b> ${pct(nx.retail.noBack, nx.retail.n)} of retail tickets are bought at a price from which stake back can never happen. A fixed menu shows it to them anyway. Ours names each choice by what comes back and shows only the ones that are real for that ticket.</li>
<li><b>Four: it learns.</b> Every night adds games. Which choice to show first, by league and by the point of the game, is read off the record and not guessed. This is the part that is hard to copy: it needs the record.</li>
<li><b>Together:</b> retail tickets that finish at $0 go from ${pct(nx.zeroHold, nx.retail.n)} to ${pct(nx.zeroBack, nx.retail.n)} with stake back and to ${pct(nx.zeroBoth, nx.retail.n)} with stake back and the limit. Say the three figures in that order.</li>
</ul>
<h3>The loss limit by the price paid</h3>
<p>Retail tickets, three levels. "Closed before stake back could come" is the share of the tickets the limit closes that had not yet had a chance at stake back.</p>
${paidLimitTable(t)}
<h3>What each one is on the exchange</h3>
<ul class="say">
<li><b>A stake back set in advance is an ordinary resting order</b> at a price, placed when the customer buys. It sits in the exchange's book, adds depth to it, and is filled when the price gets there. Nothing has to watch for it.</li>
<li><b>A loss limit is a stop, and our engine is what watches it.</b> When the price falls to the level, the engine sends the platform one signed message: sell this many now, at no less than this price, and cancel the resting order first. The platform sends the customer's order the way it sends every order and answers with what filled. We hold no account and send no order. An exchange with a stop order of its own can hold the level itself and needs only the levels from us. Ask which they have (section 11).</li>
<li><b>For the customer it is one choice at the moment of buying,</b> and nothing after that: no alert to answer, nothing to watch. They can change it or cancel it at any time before it is met.</li>
<li><b>For an exchange, say volume.</b> With stake back alone, ${pct(back.n, back.eligible)} of retail tickets place a second order and ${whole(back.sold / 100)} contracts trade. With stake back and the limit, ${pct(nx.both.n, nx.both.eligible)} do and ${whole(nx.both.sold / 100)} trade, against ${whole(retail.qty / 100)} bought. Those are the figures if every customer used it; nobody knows how many will.</li>
<li><b>For a broker, still say customers, not fees.</b> The fees stay small. What changes is how many customers end a night with something.</li>
<li><b>Selling everything is allowed to be on the menu.</b> It is the customer's order on the exchange like any other, and the exchange earns on it. It is the last choice shown.</li>
</ul>
<h3>What to be straight about</h3>
<ul class="say">
<li><b>It is built, and it is in no platform.</b> The engine runs on the exchange's live prices and can be shown (<a href="${esc(input.base)}/engine?k=${encodeURIComponent(input.key)}">Standing engine</a>). The partner in that demonstration is simulated: no order has been sent anywhere, and no customer has used it. The card on the reader's page shows the choices and the levels for any ticket in play. The demonstration at event.earnandprotect.xyz still shows the three fixed choices.</li>
<li><b>The limit costs winners.</b> ${num(nx.limit.won)} of the ${num(nx.limit.n)} tickets it closes (${pct(nx.limit.won, nx.limit.n)}) went on to win, and collect ${usd(nx.limit.wonGaveUp)} less. Say it before he asks. It is the customer's choice.</li>
<li><b>Quote the rates, not the dollars.</b> Over this few games, which rule left customers with more money in total is mostly which teams happened to win. How many tickets each rule reaches is solid.</li>
<li><b>No rule here predicts the price.</b> We looked for a best moment to lock and the record does not show one yet. Do not claim one.</li>
<li><b>Hold back before an NDA:</b> the way down rule and its ${SLIP_PERCENT}%, how a level is worked out, which choice is shown first when, and the engine's list of calls with its rules for never acting on a ticket twice.</li>
<li><b>The engine can be shown, on your own screen.</b> Set one on a game on the board, then run one over a finished game. Leave "For a partner" closed and do not send the address. What it shows is that we watch the price and tell the platform when, and he has to hear that anyway. What it does not show is how a level is worked out.</li>
<li><b>If he asks about a price that dips for a moment and comes back:</b> the engine can ask the price to stay at the limit for a set time before the ticket is closed (the wait, on the engine's page). It is the platform's setting, never a question for the customer. We would start with none, which is what the record counts. Counted on the record, a wait of a minute lets few tickets off, most of those lose anyway and finish at $0, and the rest close lower (the study guide has the count). A wait of a few seconds cannot be counted on the record: do not put a figure on that.</li>
</ul>`;

  // 10 · integration
  const integration = `<h3>What exists today</h3>
<ul class="say">
<li><b>The figures.</b> The replay on the exchange's public trade tape. It runs by itself and grows every night.</li>
<li><b>The lock on any position at the exchange's live price:</b> the three numbers and the order behind them (<a href="${esc(input.base)}/lock?k=${encodeURIComponent(input.key)}">Lock in now</a>). This is what ${esc(who)}'s button would ask us for.</li>
<li><b>The standing engine</b> (<a href="${esc(input.base)}/engine?k=${encodeURIComponent(input.key)}">Standing engine</a>). It takes "stake back and a loss limit on this ticket" once, watches the exchange's price for every ticket it has been given, and signals the platform when the limit is met. It can be set on a game in play on that page, with a simulated partner, and run over any finished game on the record.</li>
<li><b>The service a partner's system calls,</b> with a key for each partner: the numbers for a position, set a rule, cancel it, report a fill. No partner has a key yet.</li>
<li><b>A member app that sends the customer's own order with their consent,</b> working in another exchange's test environment with no real money. It proves the order path. It is not the design proposed here.</li>
<li><b>A demonstration of the button inside a positions list</b> (event.earnandprotect.xyz). It shows simulated positions and a different, hedged shape. Show ${esc(who)}'s page first. Show the demonstration only if he asks what it looks like inside an app, and say what it is.</li>
</ul>
<h3>What does not exist</h3>
<ul class="say">
<li>Any connection to Crypto.com for orders or accounts. The design below does not need one.</li>
<li>Anything that reads ${esc(who)}'s customers' positions or fills.</li>
<li>A partner connected to the engine. Nothing has been sent to a real account.</li>
<li>The exchange's own price stream. The engine reads the public book every few seconds today (see "Prices" under this list).</li>
<li>A signed NDA, a lawyer's answer on how we may be paid, or an agreement.</li>
</ul>
<h3>The design to propose: their button, their order</h3>
<ol class="say">
<li>${esc(who)}'s app shows a Lock in line on an open position.</li>
<li>It asks us for the numbers, sending the contract, the contracts held and the price paid. We answer with the cash now, the total if the team wins, the share of the stake back, and the order that does it.</li>
<li>On the tap, ${esc(who)}'s app sends the customer's own order the way it sends every order.</li>
<li>For a rule set in advance, the app tells us once: this ticket, stake back, a loss limit. Stake back it places itself, as a resting order at the price we give. The limit we watch.</li>
<li>When the limit is met we send one signed message. The app sends the customer's order and answers with what filled.</li>
</ol>
<p>We never see a login, hold money or send an order. That is the least for their compliance to approve, and it keeps us a software supplier.</p>
<h3>Prices: what we read today, and what live money needs</h3>
<ul class="say">
<li><b>Today:</b> the exchange's public book, each contract of a game in play read every few seconds. It needs no key. That is enough to demonstrate the engine and enough for the shadow step, where nothing is sent.</li>
<li><b>With customers' money:</b> the exchange's own price stream, through ${esc(who)}'s connection or a key the exchange gives us, so a price reaches the engine in well under a second. Whatever the exchange offers its members is the right one: a websocket is the usual, FIX market data if that is what they have. The engine takes any of them without being rebuilt; the feed is one replaceable part.</li>
<li><b>If the partner is the exchange itself,</b> we do not need to watch at all. Its own system can hold the level as a stop order. We supply the levels and the record behind them.</li>
<li><b>What a slower feed costs</b> is not measured yet. The larger cost is a jump, and no feed removes it: one goal can take a price from the 40s to under 10¢ in a moment, and a limit set in between then closes at the lower price. We now keep the price of every game in play every few seconds so that both are measured, not guessed.</li>
</ul>
<h3 id="pilot-data">The data to ask for in a pilot</h3>
<p>One page. The first block needs no change to ${esc(who)}'s platform.</p>
<ol class="say">
<li><b>Fills, 90 days back if they have it:</b> account number scrambled, contract, buy or sell, contracts, price, fee, time to the second.</li>
<li><b>How each ticket ended:</b> held to the result or sold before, and the result.</li>
<li><b>Activity dates per scrambled account:</b> first trade, each deposit and withdrawal (the date is enough, an amount band if they will), last day seen. This is what answers "do they come back".</li>
<li><b>If they keep it: whether the app was open during the game.</b> It says how often a customer was looking when the chance came.</li>
</ol>
<p>Once the button is in front of a share of customers:</p>
<ol class="say" start="5">
<li><b>What was shown and what was chosen:</b> card shown, choice taken, level picked, changed, cancelled, each with its time.</li>
<li><b>Every order sent on our signal:</b> when it was received, when it was sent, what filled, at what price. The answer to our signal already carries it.</li>
<li><b>A group that does not see the button,</b> picked at random, to compare with.</li>
</ol>
<p>From the exchange, through ${esc(who)} or directly:</p>
<ol class="say" start="8">
<li><b>The price stream</b> for the contracts in play.</li>
<li><b>The rules for a resting order in play:</b> whether it stays in the book at the start of the game and through a pause, the smallest order, the price step, the fee on it.</li>
<li><b>Whether there is a stop order.</b> If there is, the limit can sit on the exchange.</li>
</ol>
<p>What we already keep ourselves: every trade on the exchange, its book every minute, the price of every game in play every few seconds, and every rule and signal of the engine with its times.</p>
<h3>The steps</h3>
<ol class="say">
<li><b>NDA,</b> before any of their data moves and before we say how a lock is sized.</li>
<li><b>Shadow step.</b> ${esc(who)} sends its fills with account numbers scrambled. We return the tables of ${esc(who)}'s page on ${esc(who)}'s own customers, with who came back added. Nothing changes on the platform.</li>
<li><b>Live pilot.</b> The button for a small share of customers, measured against the rest.</li>
<li><b>Rollout</b> and the licence.</li>
</ol>
<h3>What ${esc(who)} has to provide</h3>
<ul class="say">
<li><b>For the shadow step:</b> each fill (a scrambled account number, the contract, buy or sell, contracts, price, time), as a daily file or a feed, and the later activity of the same scrambled accounts.</li>
<li><b>For the live pilot:</b> where the line goes in the positions list, the order rules of the app, and one person on product and one on compliance.</li>
</ul>
<h3>What gets built after a yes</h3>
<ul class="say">
<li><b>Shadow step:</b> an intake for their file, and the replay that already exists run on it.</li>
<li><b>Live pilot:</b> the quote service with their key, and a report page for them.</li>
<li>Nothing is built before the meeting, on purpose. Their file format and their order rules are not known until they say.</li>
</ul>`;

  const ask = `<ol class="say">
<li><b>How is ${esc(who)} paid on an order:</b> a share of the exchange's fee, or a charge on top? This tells you what a lock is worth to them directly.</li>
<li><b>What is a customer who stays worth in a year, and how many first-time customers never come back?</b> His numbers are the business case.</li>
<li><b>Can a customer close part of a position in the app today, during a game?</b> With a limit price? In fractions of a contract?</li>
<li><b>Can an order rest in the book, and is there a stop order,</b> on the exchange or in the app? This decides how a lock set in advance and a loss limit are built (section 9).</li>
<li><b>Does a new feature in the app need Crypto.com's sign-off?</b> Its clearing firm guarantees ${esc(who)}'s brokerage. Who decides, and how long does it take?</li>
<li><b>Can fills with scrambled account numbers be shared under an NDA,</b> or does that need Crypto.com's consent too?</li>
<li><b>Is ${esc(who)} exclusive to Crypto.com's exchange,</b> and for how long?</li>
<li><b>Who owns this on their side:</b> product, and compliance?</li>
<li><b>What would make a shadow step a yes this month?</b></li>
</ol>`;

  const qa = `<dl class="qa">
<dt>"Is this not just selling part of the position?"</dt><dd>Yes, and it is the customer's own order. Section 8 has the rest of the answer.</dd>
<dt>"What comes after the button?"</dt><dd>A loss limit for the ticket that goes the wrong way, a lock the customer sets once when they buy, and choices worked out for each ticket. All three are measured on the same tickets, on your page. Section 9.</dd>
<dt>"Why would we not build it ourselves?"</dt><dd>You can. What we bring is that it is built and measured on your exchange today, the rules for when to show it and how much to sell, and the measurement of whether customers come back. It is months you do not spend, in your first season.</dd>
<dt>"What does it cost?"</dt><dd>The shadow step is free. After that a flat monthly platform fee that steps up with usage. Numbers once the shadow step shows your volume.</dd>
<dt>"How many customers will use it?"</dt><dd>Nobody knows. The cases use 3, 10 and 25 in 100 of those who could, and they are assumptions. That is what a pilot measures.</dd>
<dt>"Will customers who lock trade more?"</dt><dd>We do not know and will not guess. Public data cannot say. The shadow step is built to answer exactly that.</dd>
<dt>"What do the winners lose?"</dt><dd>${usd(back.wonGaveUp)} across ${num(back.won)} tickets that locked and then won, about ${back.won ? cents(back.wonGaveUp / back.won) : "–"} each. Against ${usd(back.lostCash)} returned to ${num(back.lost)} that lost. It moves money from winning nights to losing ones. It does not create money.</dd>
<dt>"The sample is small."</dt><dd>Yes: ${num(t.games)} games so far, more every night, and one rule applied to every ticket with no picking. Every ticket on the page can be checked against the public tape.</dd>
<dt>"Are these our customers?"</dt><dd>No. They are the whole exchange, before ${esc(who)} opened to the public. The page says so. Step one makes them yours.</dd>
<dt>"Does this need Crypto.com?"</dt><dd>The order is an ordinary order from the customer's account. Whether a new feature needs their sign-off is yours to tell us.</dd>
<dt>"Are you registered?"</dt><dd>No. We supply software to a registered firm, and your app sends the order. How we may be paid is with a lawyer, which is why we propose a flat licence. <i>(Stop there.)</i></dd>
<dt>"Is it live anywhere?"</dt><dd>I have used it with real money, in small size, on other regulated venues since 15 October. A member version runs in a regulated exchange's test environment with no real money. A public simulated record has run since 12 September. Nothing has run on Crypto.com's exchange or with your customers. That is the pilot.</dd>
<dt>"Can we have it exclusively?"</dt><dd>Not something to answer on Tuesday. "Let us see what the shadow step shows first."</dd>
</dl>`;

  const hold = `<ul class="say">
<li><b>A retention percentage.</b> We have none. One outside figure you may cite, with its source: Optimove's study of 2.4 million new NFL bettors in the 2025/26 season found that 68% placed one cash bet only, and that losing the first bet lowered the chance of a second. Those are sportsbooks, not prediction markets. Say Optimove.</li>
<li><b>That anyone beats the exchange's price.</b> Measured after every fee, an outside bid has room in well under 1% of readings.</li>
<li><b>Other venues, hedging, anything across venues.</b> Not for this meeting.</li>
<li><b>ParlayX's terms or volumes.</b> Andrew made the introduction and you may name ParlayX. Nothing more.</li>
<li><b>"Guaranteed", "protect", "risk-free".</b></li>
<li><b>How a lock is sized,</b> beyond "enough to return the stake", before an NDA. The same for the next version: say what the customer ends up with, not how a level is worked out.</li>
<li><b>That the next version is built.</b> It is measured. "Measured on the same tickets, and next to build."</li>
<li><b>A price, exclusivity, a share of each trade, a date for going live.</b></li>
</ul>
<h3>Before Tuesday</h3>
<ul class="say">
<li>Monday: read this page and ${esc(who)}'s page again. The weekend's games will be in.${season.thin.length ? ` ${esc(thinNames.join(" and "))} is counted once ${MIN_GAMES} games are in, and the season totals rise with it.` : ""}</li>
<li>${input.recording.length ? `${num(input.recording.length)} games are being recorded now${recordingWords ? ` (${esc(recordingWords)})` : ""}.` : "No game is being recorded at this moment."}</li>
<li>${esc(who)}'s page is at <code>${esc(MEETING.readerPage)}</code> under its own key. Never send an address that starts with <code>${esc(input.base)}</code>.</li>
</ul>`;

  const body = `${head}
<div class="strip facts"><span>Games counted <b>${num(t.games)}</b> <small>${esc(leagues)}${span ? ` · ${esc(span)}` : ""}</small></span><span>Being recorded now <b>${num(input.recording.length)}</b> <small>${esc(recordingWords) || "none"}</small></span><span>Retail tickets <b>${num(retail.n)}</b> <small>${pct(retail.n, all.n)} of all · mean ${meanTicket}</small></span></div>
${thinNote}
<section>${h2(1, "The pitch, in five sentences")}${pitch}</section>
<section>${h2(2, "Who is in the room")}
<ul class="say">
<li><b>${esc(MEETING.company)} is a public company</b> (TSXV: MKT), not part of Crypto.com. It has the platform and the customers. Crypto.com's clearing firm holds the accounts and the money, and Crypto.com's exchange holds the book. Its US arm is a registered introducing broker; it calls itself a sports-native platform.</li>
<li><b>It opened to the public on 12 November 2026,</b> after an invitation-only start in September. The games on the page are the exchange's customers, almost none of them ${esc(who)}'s. Say so first.</li>
<li><b>Its product is a "second screen":</b> live data beside the market while the game is on. A button that appears in play fits that.</li>
<li><b>Other platforms send orders to the same exchange,</b> with the same contracts at the same prices. The line: "Everyone on this exchange has the same book. What does a customer get on ${esc(who)} that they do not get next door?" Do not name the others.</li>
<li><b>How ${esc(who)} is paid on an order is not public.</b> Ask (section 11).</li>
<li><b>No NDA is in place.</b></li>
</ul></section>
<section>${h2(3, "The numbers to know cold")}
<p>All retail, all from the replay. The third column is how to say each one.</p>${numbers}</section>
<section>${h2(4, "The model: every 1,000 retail tickets")}
<p>Whatever volume he gives you in tickets turns into these by multiplying. Nothing here is assumed.</p>${unit}</section>
<section>${h2(5, "A season at this rate")}
<p>Each league's rate per game, carried to its regular season. This is the whole exchange, before any share is taken.</p>${seasonTable}
<ul class="limits">
<li><b>Winner markets only.</b> No spreads, totals, player markets, parlays or futures. No playoffs. No other sport.</li>
<li><b>This month's rate.</b> The exchange's volume a year from now is not known. Section 6 lets you move it.</li>
<li><b>A league with fewer than ${MIN_GAMES} games is shown and not counted.</b> One prime-time game times a season is not a rate.</li>
</ul></section>
<section id="s-cases">${h2(6, `Three cases for ${esc(who)}`)}
<p>Three assumptions set each case. <b>None of them is data.</b> Nobody knows ${esc(who)}'s share a year from now, or how many customers lock. Use the cases to show a range, never as a forecast, and put in his numbers when he gives them.</p>${caseTable}${caseWords}</section>
<section>${h2(7, "What we charge")}${charge}</section>
<section>${h2(8, "Lock in and selling out")}${versus}${versusWords}</section>
<section id="s-next">${h2(9, "The next version: what to pitch after the button")}
<p>Retail tickets, the same replay. Each rule is one the customer could set when they buy, taken at the first real price that meets it. "Finish at $0" is the share of all retail tickets that still end with nothing under that rule.</p>${nextTable}${nextWords}</section>
<section>${h2(10, "Integration: what exists, what is needed, how to proceed")}${integration}</section>
<section>${h2(11, "Questions to ask him")}
<p>In order of what they are worth to you.</p>${ask}</section>
<section>${h2(12, "Questions he may ask")}${qa}</section>
<section>${h2(13, "Do not say, and before Tuesday")}${hold}</section>`;
  return page(body);
}

function page(body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><meta name="referrer" content="no-referrer">
<title>${esc(MEETING.reader)} meeting brief · internal</title>
<style>
${SPORTS_PAGE_STYLE}
${PAGE_STYLE}
${BRIEF_STYLE}
</style></head><body><main>
${body}
<footer><p><b>Internal.</b> Figures from the exchange's public trade tape through the replay; the cases add assumptions that are stated beside them. Atticus Trade, Inc.</p></footer>
</main></body></html>`;
}

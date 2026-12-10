# Kalshi against futures and options: S&P 500, Nasdaq 100, gold, oil

A read-only page on the BTC curve service. For each of Kalshi's contracts on the S&P 500, the
Nasdaq 100, gold and WTI oil it shows the Kalshi price and the size at that price, a fair price
worked out from the futures price and from option quotes at each level, where a Kalshi price
stands outside that fair price after the fee, where a resting quote would still sit outside it,
and the futures position that offsets the contract. It keeps a record from the first reading.

The page is laid out like the BTC pairs page: a strip with the state of the reading and the
cleanest contract on it, the contracts outside their band, then each ladder as a compact table
with one Launch that hands the picked contract to the reader's engine. What can be acted on
comes first: each market folds to one line that says what it holds, within a market the ladders
are in order of how tradable they are, and one with nothing to send is folded to a line.

It is the Bitcoin curve page's idea carried to the markets a futures desk trades: a Kalshi
contract is a yes or no on where a futures market will be, so setting it against that market
takes a model, not a spread.

Modules: `services/api/src/btcCurve/macro/**` · mounted by
`services/api/scripts/btcCurveReportService.ts` · tests: `services/api/tests/btcMacro*.test.ts`
· no new service and no change to `render-event-demos.yaml`.

## Addresses

| Address | Key | What it is |
|---|---|---|
| `/indexes` | `BTC_CURVE_TOKEN` | The page, with setting names where something is not connected |
| `/indexes/fragment` | `BTC_CURVE_TOKEN` | The part of the page that changes each reading; the page fetches it instead of reloading |
| `/indexes/api/report` | `BTC_CURVE_TOKEN` | The whole reading: every ladder, every row |
| `/indexes/api/outside` | `BTC_CURVE_TOKEN` | The rows outside their fair band after the fee |
| `/indexes/api/row?ticker=` | `BTC_CURVE_TOKEN` | One contract: Kalshi price and size, fair price and band, the offset |
| `/indexes/api/episodes` | `BTC_CURVE_TOKEN` | Every run outside the band that has ended, and the ones still going |
| `/cerious/indexes` | `CERIOUS_PAGE_KEY` | Under the Cerious name. As deployed, the short page: the S&P 500 and the Nasdaq 100, the hourly and 15 minute contracts only. See "The short page". With `CERIOUS_PAGE_VIEW=full`, the same long page as `/indexes`, with no setting names |
| `/cerious/indexes/fragment` | `CERIOUS_PAGE_KEY` | The same refresh for the branded page |
| `/cerious/indexes/api/outside`, `/cerious/indexes/api/row?ticker=` | `CERIOUS_PAGE_KEY` | The two calls an engine may make; the rest of the API is not opened to the brand's key |
| `/cerious/feed/indexes`, `/cerious/feed/indexes/ladder?event=`, `/cerious/feed/indexes/contract?ticker=` | `CERIOUS_PAGE_KEY`, in a header | What the firm's own platform reads: results only, with each ladder's table against the futures price. See "The feed for a partner's platform" |
| `/cerious/feed/indexes/sheet` | `CERIOUS_PAGE_KEY`, in a header | The cleanest contracts on this reading, a fixed number of them, each with a short table, the offset at every entry and the firm's own stop numbers. See "The sheet, the rule sheets and the weekly grade" |
| `/cerious/feed/indexes/hedge` | `CERIOUS_PAGE_KEY`, in a header | The futures to hold against a whole book of contracts, one number a market. The positions go in the header `x-positions` (or `?positions=`). See "The hedge for a whole book" |
| `/cerious/feed/indexes/grade` | `CERIOUS_PAGE_KEY`, in a header | The last seven days against what Kalshi settled, with the firm's own fills beside them |
| `/indexes/rules`, `/cerious/indexes/rules` | `BTC_CURVE_TOKEN`, `CERIOUS_PAGE_KEY` | One sheet to print for each kind of contract, with a blank line for every stop number not given |
| `/indexes/grade`, `/cerious/indexes/grade` | `BTC_CURVE_TOKEN`, `CERIOUS_PAGE_KEY` | The weekly grade as a page |
| `/indexes/replay`, `/indexes/api/replay` | `BTC_CURVE_TOKEN` | The final hour of the last few trading days run again against prices known the day after, as a page and as JSON. Not under the brand. See "The final hour" |
| `/indexes/desk`, `/indexes/desk/record`, `/indexes/desk/rules` | `BTC_CURVE_TOKEN` | The operator's view of the S&P 500 and Nasdaq 100 contracts that settle in 15 minutes or on the hour, as three screens: Now, Record, Rules. Not under the brand. See "The operator's view" |
| `/indexes/api/desk/trades`, `/indexes/api/desk/trades.csv` | `BTC_CURVE_TOKEN` | Every price the replay took, sorted, filtered and paged as JSON, or every matching row as a CSV file. Not under the brand |
| `/indexes/api/ticks` | `BTC_CURVE_TOKEN` | GET: the futures tick files held for the replay. POST: a tick file to keep (the file is the body). Not under the brand. See "A firm's futures ticks" |
| `/indexes/api/stream-days`, `/indexes/api/stream-day?day=` | `BTC_CURVE_TOKEN` | The days of Kalshi's stream on disk, and one day's file to download: a copy of a record that cannot be read again, and what the replay needs to run elsewhere. Not under the brand |

`/healthz` carries an `indexes` line: ladders per market, whether each price and each option
read answered, rows outside the band, and the data folder. Gold's entry also carries
`settlementGap`: the future it is measured against, whether it is measured, the index over the
future, how many settlements were used and the newest of them. `BTC_CURVE_INDEXES=off` runs the
service without the page.

The row call's answer has `type: "atticus.kalshi_fair"` and `version: 1`. Fields are only ever
added. Added on 29 November 2026: `fair.optionsQuotedAt`, `fair.optionsSettleInTheMorning`,
`graded` (false when the fair price is shown and nothing is graded against it), `notGraded`
(why, in words), `clean` (the score, 0 to 100) and `room` (`bidUpToCents` and `offerFromCents`,
a side with no room null, the whole of it null on a row that is not graded). Added on 30
November 2026: `reference.settlementGap` (`indexOverPrice`, `settlementsUsed`,
`newestSettlement`, `widestFromMiddle`), null for a market whose price needs no such gap.

The whole reading (`/api/report`) carries for each ladder `score` (its best clean score, under
40 or not), `spreadCents` (the middle spread of the two-sided rows near the money), `roomBoth`
(rows with room on both sides) and `notGradedFor` (`settling`, `price`, `options` or `standIn`).

## The page

**Top of the page.** Two sentences saying what the page is, with a link to the help at the
foot. Under them the engine box: one line showing the address Launch sends to, or "not set",
which opens to the address, the two modes, Save and Test. It sits outside the part that
refreshes, so a refresh does not shut it. Launch with no address set opens it.

**Strip.** When the reading was made, the cleanest contract on it, how many contracts stand
outside their band, how many have room to quote on both sides of the band, and the source of
option quotes with the interest rate in use.

**Markets shut.** When no ladder is graded because every price is too old, the page says so
once, in a notice under the strip: how old the newest price is, when the futures trade again
and when the next New York session starts (both off the market clock, so holidays are not
known), and that fair prices are as of the last print. The ladders then carry no warning of
their own and the empty list and the empty count of runs are left out. A ladder with a reason
of its own (minutes from settling, option quotes too old, a price Kalshi's own prices disagree
with) still says it, in its heading and under it.

**Markets fold.** Each market is one line that opens and shuts on a click: its name, the price
it is set against, and what there is to act on (contracts outside their band, its best clean
score, contracts with room to quote on both sides, how many ladders are shown), or why there
is nothing (no fair price and why, not graded). A market with a price outside its band starts
open. With none anywhere, the market with the best clean score starts open; with nothing
scored, as with the markets shut, the first that has a ladder. The markets stay in the order
they are listed in, so each is found where it was. A market folded with a price outside its
band says so on its line, and the list at the top of the page carries every one. One line
above the markets says how the folding works, with "open every market" and "fold every
market". On a wide screen the line of the market being read stays at the top of the window, and
shutting it from there brings its line back into view. Measured on a local run on Sunday 29
November 2026 with the S&P 500 open and three markets folded: the page is 2,944 pixels tall
against 5,739 before, 1,040 with every market folded and 6,586 with every market open.

**What is open stays open.** The page reads again every minute. A market or a ladder that is
open stays open through that, whatever the new reading says of it, until the reader shuts it;
one the reader shut stays shut. A ladder that newly has something to send still opens by
itself. So nothing folds under a reader, and a ladder whose best score sits at the line between
sending and not does not open and shut from one minute to the next. Loading the page again
starts from the rule.

**Order and folding of ladders.** Within a market: a ladder with a price outside its band first, then by
best clean score (in steps of ten), then by how wide Kalshi's books are near the money (by
doublings), then the soonest. The steps keep two ladders a point apart from changing places
every minute. The first ladder is open, and so is any other with a contract to send. The rest
are one line: the tenor, when it settles, and why there is nothing to send (its best score, or
how wide its books are, or why it is not graded). A click opens one. A ladder with no fair
price is a narrow table of Kalshi's book alone. The spread figure needs no fair price, so the order
holds with the markets shut. Measured on Kalshi's books on Sunday 29 November 2026: the S&P 500
year-end ladders 1 and 3 cents wide near the money, the two dailies 10 and 18 cents, the two
hourlies 50 and 53 cents.

**Ladder heading.** One line of facts (the value expected at settlement, the band as a share
of the price) with the rest behind "how it is read": what the expected value is worked from,
the band in points, which options the swing came from and when they were quoted, the fee, the
cost of money, the Kalshi event name.

**Room to quote.** One column, in place of the two that set the fair price against Kalshi's
offer and bid after the taker fee. Those two answered "what do I get if I cross the spread
now", and on nearly every row the answer was a loss, which is what a spread is. This one is for
a reader who makes prices on Kalshi and offsets in futures. "Bid up to" is the highest bid
still under the fair band and above Kalshi's best bid; "offer from" is the lowest offer still
over the band and under Kalshi's best offer. A side is left out when Kalshi's best price is
within 1 cent of the band or inside it. No room is given on a ladder that is not graded, or for
a fair price under 5 or over 95 cents (the same limits as the clean score: nearer an end the
fair price hangs on the far ends of the option quotes). A price already outside the band is
said in the same column, in the colour of the list at the top.

What room is not: a result. A resting order is filled when the market comes to it, which is
when the fair price is moving too; the page reads once a minute; and no maker fee is counted.
It says where a quote can start. Whether quoting there pays is what the stored record and a
live session have to show.

**Clean score, 0 to 100.** 35% how tight Kalshi's book is (a 10 cent spread scores nothing),
30% the size at the thinner of its best bid and offer (500 contracts scores full), 35% how
narrow the fair band is (10 cents wide scores nothing). It is scored only on a ladder graded on
that reading, for a contract with at least one contract on both sides and a fair price between
5 and 95 cents. It ranks how tradable a contract is and how well its fair price is pinned. It
is not the gap: the list at the top and the Room to quote column carry that. The weights and
the three scales are judgment figures. A score of 70 or more is green, 40 to 69 plain, under 40
grey: a low score is thin books, not a fault.

**Cleanest.** The highest score on a ladder, and the highest on the reading, when that score is
40 or more. A ladder where every book is wide has scores and no cleanest contract: the best of
a bad set is not called clean.

**Launch.** One per ladder, and one beside every contract outside its band. A ladder's Launch
sends its picked contract: the one outside its band worth the most dollars at its size, else
the cleanest. With neither, Launch waits until the reader presses `pick` on a row, which sends
any contract that has a fair price. The picked row carries a blue bar and its button reads
"picked". The engine address is set in the box at the top of the page and kept in the reader's
browser; `MACRO_LAUNCH_URL` and `MACRO_LAUNCH_MODE` set what it
starts with. `send` posts the row call's JSON to the engine, which must accept a cross-origin
POST. `open` opens the reader's own page with
`atticus=kalshi_fair&ticker=&event=&settlesAt=&market=&src=`, where `src` is the row call for
that contract. Test sends `{ "type": "atticus.kalshi_fair.ping" }`. Nothing on the page places
an order.

### The short page

Under a firm's name the page is, as deployed, a short one (`macro/focusHtml.ts`), made to be
read in one pass. It is the same reading as the long page with the rest left off; nothing is
worked out for it that the reading did not already hold.

| What it carries | |
|---|---|
| Markets | The S&P 500 and the Nasdaq 100. No gold, no oil |
| Contracts | The next two hourly ladders and the next 15 minute contract of each market. Kalshi lists the 15 minute contract on the S&P 500 only |
| Rows | Four levels either side of the money |
| Columns | The level, Kalshi's bid and offer with size, the fair price with its band, Kalshi against the band after the fee at the size there |
| Under each ladder | One line for the hedge: how many contracts one micro future covers |
| Left off | Clean score, room to quote, Launch and the engine box, the count of runs, every later contract |

Five numbered steps at the top give the order the page is read in: the question, where the
index is now, what yes is worth, cheap or dear, the hedge. A ladder that is not graded is shown
and reads "not marked" with why in a few words on its line (within five minutes of settling, a
price too old, our delayed price behind Kalshi's own prices), and a reading with nothing graded
says why once at the top.
Kalshi words a 15 minute contract's level as a target price; the page says it as "or above"
like every other level.

**No number that means nothing** (since 10 December 2026). Two figures the page used to carry
read as something to do when they were not, and both are gone.

| Was | Why it meant nothing | Now |
|---|---|---|
| "Cheap" or "Dear" on any price past its band, with the cents and the contracts | The money is the gap times the size there. On the hourly and 15 minute ladders that size is often a few dozen contracts, so the mark was worth a few dollars at any speed | A price is marked only when the gap times the size there, after Kalshi's fee, is `MACRO_FOCUS_MIN_DOLLARS` or more (25 unless set), and the mark leads with those dollars: "Cheap, $42". A smaller one reads "outside the band, too small" with no figure. The strip at the top counts the marked ones with their dollars, and says how many smaller ones there are and what they come to together |
| A hedge on every row, in futures per 1,000 contracts bought | Against the sizes a row shows it is a fraction of one micro future, which cannot be traded | One line under each ladder: "One MES sold covers about 300 contracts bought at the row nearest the index, and more at any other row". The hedge itself is one position for the whole book, on the feed ("The hedge for a whole book") |

The floor of $25 is a placeholder and the page says so in its small print: no figure of ours
says where a firm's floor is. The feed is unchanged: `outside` still lists every price past the
band with its `dollarsAtSize`, for an engine to apply its own floor to.

Under the ladders, "With your engine" names the addresses a platform uses: the table for a
ladder on the feed, the hedge for a whole book, the fills address when it has a key, and the
manual. The page says of itself what its price is: it reads once a minute, off the index
itself in New York trading hours and off a future delayed about ten minutes at other hours,
with each market's own print time beside its price, so it shows the method and is not a price
to trade on. Before 10 December 2026 it said its futures prices were delayed about ten
minutes, which in New York hours was not what the reading used. It names no input to a fair
price, no supplier and no setting.

`CERIOUS_PAGE_VIEW=full` brings the long page and every other tab back
([btc-curve-report.md](btc-curve-report.md), "The focused view"). The operator's own page at
`/indexes` is never the short one.

## What the contracts settle on

Read from each contract's own rule on Kalshi on 29 November 2026.

| Market | Kalshi series | Settles on | Price read here | Offset |
|---|---|---|---|---|
| S&P 500 | `KXINXY` (year end), `KXINX` (4 PM), `KXINXU` (hourly), `KXINX15M` (15 minutes) | The index value at the stated time. Not a futures price | The index while New York is open; out of hours the near E-mini future, worked back to the settlement time by the financing between two futures months | Micro E-mini, $5 a point |
| Nasdaq 100 | `KXNASDAQ100Y`, `KXNASDAQ100`, `KXNASDAQ100U` | The index value at the stated time | The same, with the Nasdaq future | Micro E-mini Nasdaq, $2 a point |
| Gold | `KXGOLDMON`, `KXGOLDW`, `KXGOLDD`, `KXGOLDH` | The close of the one-minute candle of Pyth's 1-ounce gold index at the stated time. Not a futures price | The active COMEX gold future, moved by the gap measured between it and Kalshi's own settlements | Micro gold, $10 for each $1 |
| WTI oil | `KXWTI`, `KXWTIW` | The settlement price of ICE's WTI future for the month the contract names | The same month on NYMEX stands in for it | Micro WTI, $100 for each $1 |

**The S&P 500's 15-minute contract** (`KXINX15M`), read off Kalshi's public listing on
8 December 2026 (`GET https://api.elections.kalshi.com/trade-api/v2/markets?series_ticker=KXINX15M`).
One contract for each quarter hour from 9:45 AM to 4 PM New York: will the index finish the
window at or above where it started. The level is the close of the index's one-minute candle at
the start of the window, and is not set until then: a window that has not started is listed
with no level and is not priced. 549 had settled since 5 November 2026, with a median of about
29,000 contracts traded a window. It is priced like the hourly contract: the same index, the
same option quotes for that day's close, the same five minutes before settling with no grade.
With ten minutes of life at the most the band is wide, and that is the honest answer for it.

**The settlement rule, measured.** On 9 December 2026 the 195 hourly and 15-minute ladders
that had settled on 2, 3, 4, 7 and 8 December were set beside the index's own one-minute bars
(Yahoo Finance, `^GSPC` and `^NDX`):

- **S&P 500, 15 minutes.** Kalshi settled on the close of the one-minute bar that ends at the
  settlement time on 125 of 125 ladders, to the cent. The level of each contract was the close
  of the bar ending at its open, also 125 of 125.
- **S&P 500, hourly.** The same bar on 88% of 35 ladders to the cent, and within half a point
  on 97%.
- **Nasdaq 100, hourly.** The same bar to the cent on 20% only, with a median of 0.49 points
  between Kalshi's value and the bar. Kalshi's rule names its source as "For example, Google
  Finance", so the two are different prints of the same index. Half a point on 26,000 is
  0.002%.

Kalshi's own words, read from the API the same day (`rules_primary` and `rules_secondary`):
the hourly contract pays "if the S&P 500 index value on Dec 9, 2026 at 10am EST is above" the
level; the 15-minute one on "the close price of the 1-minute candlestick for the S&P 500". The
sources it names for the S&P 500, in order, are S&P Dow Jones Indices, Pyth Network (official
S&P 500 feeds), Bloomberg, WSJ, TradingView, Yahoo Finance and CNBC, and a market is settled 60
seconds after its result is set (`settlement_timer_seconds`). The contract terms are at
`https://assets.kalshi.com/contract_terms/INX.pdf`, `INX15M.pdf` and `NASDAQ100.pdf`. Not
confirmed: whether the Pyth feed Kalshi names can be read by anyone else. Pyth's public list
(2,044 feeds on 9 December 2026) has SPY, QQQ and a round-the-clock "US500" but no S&P 500 or
Nasdaq 100 index.

So the fair price is aimed at the right number: the last minute's close of the index itself.

**Series that are waited on.** On the same day Kalshi listed no market of any status, and no
event, in a Russell 2000 series (`KXRUTD`, `KXRUTW`, `KXRUTM`, `KXRUTA`, `KXRUT`) or in a
15-minute Nasdaq 100 series (`KXNDQ15M`). There is nothing to price. The service asks Kalshi
once an hour whether `KXRUTD`, `KXRUTW` or `KXNDQ15M` has opened (`NOT_LISTED` in
`contracts.ts`), says so on `/healthz` under `waitingOnKalshi`, and writes one log line when
one does. Nothing is priced until that contract's own rule has been read and a market added:
what it settles on decides which price it is set against.

Kalshi also lists 15-minute contracts on gold (`KXGOLD15M`) and oil (`KXWTI15M`), and they
trade far more than the S&P 500's. They are not priced here. The gold one settles on Pyth's
one-minute candle, and with a futures price about ten minutes old the band over fifteen minutes
would be wider than the contract is worth. The oil one settles on Pyth's oil index, which is not
the source the daily and weekly contracts settle on, so it needs its own measured gap first.

Where the price read is not the settlement source itself, the fair band carries an allowance
for the difference: 0.03% of the price for the indexes, 0.05% for oil, set by judgment and not
measured. Gold's is measured, below.

**Gold: the index is not the future.** Kalshi's gold contracts settle on an index of gold for
delivery now. A future is gold for delivery later, so it stands above the index by the cost
of holding gold until then. Measured from 77 of Kalshi's own settlements, 23 to 29 November
2026, each set beside the future at the same minute:

| Day | Index against the February future | Against December |
|---|---|---|
| 23 November | 0.815% under | 0.01% to 0.08% over |
| 24 November | 0.781% under | |
| 25 November | 0.769% under | |
| 26 November | 0.749% under | |
| 27 November | 0.721% under | |
| 29 November | 0.690% under (about $25) | 0.234% over |

Inside one day the settlements sit within 0.013% to 0.021% of each other, so the gap is steady
enough to measure and it closes as the future's month comes nearer. An earlier check here read
the active future as the index itself. That was wrong by about $25, 0.7% of the
price. The December future is nearer the index and is not used: it is in its delivery month,
thinly traded, and its gap changed sign inside the week.

How the gap is kept (`settlementGap.ts`):

- Each settled gold contract gives one sample: the value Kalshi settled on, divided by the
  future at the minute the candle closed. Kalshi's settled contracts are read through its
  public listing, one small request for each settlement, newest first. The future's
  one-minute prices come from the same source as the price.
- The gap is the middle of the newest 5 samples. With fewer than 3, or with any older than 4
  days, there is no gap and gold gets no fair price; the page says why. A sample more than 3%
  from the future is discarded as a wrong read.
- The gap closes in a straight line to nothing at the start of the future's own month. Each
  sample is brought to now along that line, and the value expected at settlement is the
  future now, times the gap as it will stand at settlement.
- The band widens by the widest any sample sits from the middle, plus half of how far the gap
  is expected to close by settlement. The straight line is a judgment: over the measured week
  the gap closed faster than that line (about 6.5% a year against 4.0%). The half is there
  for that.
- The active month is the nearest of February, April, June, August and December whose month
  starts more than 10 days away. A change of month starts the samples again.
- The samples are not kept on disk. After a restart they are read again, 13 requests in half
  a second on 30 November 2026.

Each gold ladder is still checked against where Kalshi's own prices put an even chance
(`kalshiMiddle`). When the two sit further apart than 0.1% of the price plus a tenth of one
standard move to settlement, the ladder is shown and not graded, and says so.

Checked on the hourly ladder that settled at 9 PM New York time on 29 November 2026, 27
readings a minute apart in the half hour before. Kalshi's own middle against the future's
price for the same minute, less the measured gap: $1.32 away in the middle of the readings,
$5.07 at the most. Against the raw future: $26.94 and $30.72. Kalshi settled on 3,671.70; the
future at that minute less the gap gave 3,673.69.

What this leaves open: the future is read about ten minutes late, and in that same half hour
gold fell about $15, so the page as built (late price, right gap) sat $6.29 from Kalshi's
middle in the middle of the readings and $17.26 at the most. The band widens with the price's
age and the check above shows such a ladder as not graded; a live futures price is what
removes it. Also: the minute prices have holes when trading is thin, and a settlement with no price
beside it gives no sample; after a closure longer than 4 days, or just after the month
changes, gold has no fair price until 3 settlements have been paired, a few hours.

## Sources

**Kalshi.** Its public listing, one request per series, GET only. The listing is served up to
15 seconds old, so the largest rows outside the band have their live order book read before
they are listed, and each row says which read it is.

**Market prices.** Yahoo Finance's public chart data, read under this program's own name: the
indexes as they print in New York hours, futures delayed about ten minutes. Each read carries
the time the price printed. It is a free source for a private first look and is not licensed
to pass on. A desk's own feed replaces it by answering the same question, a price and the time
it printed (`MACRO_PRICES_BASE` points the reader elsewhere).

**A price that is not a trade.** When a futures session starts, this source goes on giving the
last session's close as the price, under a time that keeps moving, while the new session's
high, low and volume fill in beside it. Measured at the Sunday open on 29 November 2026, the
first futures session the page ran through. Futures started at 6:00 PM New York time. The read
at 6:07 PM still carried Friday's time. The reads from 6:14 PM to 6:19 PM gave Friday's close
to the cent for every future, stamped ten minutes old: the E-mini S&P 500 as 7,308.25 under a
session low of 7,309.50, gold as 3,668.5 under a low of 3,675.7 (its first trade read was 3,695.10,
0.7% away), and oil as 83.08 inside a session range of 82.90 to 83.47. The read at 6:20 PM was
the first to carry a trade (7,311.50). Taken at its word the carried close is a fresh price:
the ladders were graded against Friday's close, and at 6:16 PM the deployed service's health
line counted 6 contracts outside their band.

A price is now refused when the source's own figures say it is not a trade of the session
(`carriedClose` in `prices.ts`): it lies outside the session's own low and high, which no
trade can, at any hour; or, in the first 45 minutes after the futures start at 6 PM New York
time, it equals the last close exactly while the session has traded at more than one price.
The second test is kept to that window because a market does trade back to its last close to
the tick, and a futures read refused in New York hours would cost the index ladders the carry
for that reading. A refused price
is named on the page as not read. The S&P 500 and the Nasdaq 100 then fall back to the index's
own last print, which carries its true time, so they are shown and not graded; gold and oil
have nothing to be set against and show Kalshi's books alone until the first trade comes
through. The cost: a reading lost in that window when a market really is at its last close to
the tick. Whether the same thing happens at the 6 PM start on a weekday has not been seen.

**Option quotes.** No free source answers a program: Cboe's delayed quote files answer a
browser only, and CME's site forbids scripts. The service does not pose as a browser. So option
quotes come from one of two settings, and without either the page shows Kalshi's ladders and
the market prices and no fair price:

- `MACRO_OPTIONS_TRADIER_TOKEN`: a Tradier API token. With the default
  `MACRO_OPTIONS_TRADIER_BASE` (`https://sandbox.tradier.com/v1`) the quotes are delayed 15
  minutes. The reader is written to Tradier's published format and tested against answers in
  that format. The deployed service has read Tradier's production base
  (`https://api.tradier.com/v1`) since 29 November 2026.
- `MACRO_OPTIONS_FEED_URL` (https) or `MACRO_OPTIONS_FEED_FILE`: quotes in a plain format a
  desk can produce from its own feed:

```json
{ "source": "who the quotes come from",
  "chains": [ { "symbol": "SPX", "expiry": "2026-12-31T21:00:00Z", "asOf": "2026-11-30T15:00:00Z",
                "rows": [[7400, "C", 151.2, 152.0], [7400, "P", 228.1, 229.3]] } ] }
```

A chain may carry `"morning": true` when its options settle on that morning's opening prices
(the third-Friday index options) and not at the 4 PM close. The Tradier reader sets it itself.
A ladder priced off such a chain says so under its heading.

**When a chain was quoted.** Each quote carries the time it was last changed. The chain is
taken as quoted at the middle one of its two-sided quotes, not the newest: one quote refreshed
a second ago does not make the rest current. And a stamp is not always a quote. Measured on
30 November 2026 at 7:45 AM New York time, before the option market opened: every one of the
1,010 two-sided Nasdaq 100 quotes carried the same 3:00 AM stamp and every oil-fund quote the
same 6:30 AM stamp, and in both the forward the prices implied was the last session's close
(26,712.64 against a close of 26,726.39 with the future at 27,036.75; 137.77 against a close
of 137.77). Those are the last session's quotes stamped in one batch by the feed. Read at
their stamp they were taken as fresh: the Nasdaq 100's swing at the money came out at 58% a
year, against the S&P 500's 31% on live quotes, because a weekend's worth of movement was
being fitted into thirteen hours. A chain whose stamps all sit within two seconds of each
other, more than half an hour old and outside option hours (9:30 AM to 4:15 PM New York), is
now taken as quoted at the last 4 PM close before its stamp (`quotedAt` in `options.ts`). The
cost: on a day the option market shut early the close is taken as 4 PM, since holidays are not
known.

The half hour is there because live quoting also stamps a whole chain inside a second, and it
left a hole that was measured the same morning. At 8:15 AM New York the feed stamped every
Nasdaq 100 quote again. For the next half hour that batch read as live: the swing at the money
went from 0.25 to 0.76 and 144 Nasdaq contracts were listed outside a band that was wrong
(Kalshi 6¢ to 10¢ against a "fair" 21¢ on one of them). What told the batch from live quoting
was size. Every one of its 1,010 two-sided quotes carried no size on either side. Every live
quote read at the same minute carried size on both: the S&P 500's 718 in its night session and
the gold fund's 164. The oil fund's 136, last stamped at 6:30 AM, carried none. So the Tradier
reader now counts how many two-sided quotes carry size on both sides, and a chain with size on
under half of them outside option hours is the last close's quotes at once, whatever its
stamps say. A source that sends no sizes is judged on its stamps alone, as before.

**How wide the quotes were.** S&P 500 options trade through the night and their quotes were
tight that morning (the swing at the money read 31.1% from the bids and 31.3% from the
offers). The gold fund's were being quoted, with fresh stamps, but several dollars wide: the
same swing read 17% from the bids and 44% to 49% from the offers on the nearest expiry. The
middle of a quote like that says little, and the swing read from them moved from 60.7% to
36.9% in forty minutes while the band claimed it was known to a few percent. Each read now
measures how far the width of the quotes leaves the swing unknown, as a share of it (the
lower quartile over the strikes within one standard move of the forward, never under a third
of the typical one), and that share is added to the band (below). It is stored with every
reading as `width`.

Underlyings asked for: `SPX`, `NDX`, `GLD` (gold) and `USO` (oil). Gold and oil take their swing
from options on the funds, carried over by distance from the money; USO holds several months,
so it can run under the front month's own swing. Options on the futures themselves would be
better and need a paid feed.

## The model

**Fair price.** The chance the market finishes above a level is the slope of the call price
against the strike at that level, with the option swing at each strike, so the lean of the
option market is in it. A bracket is the chance of finishing above its bottom less the chance
of finishing above its top. One swing figure for a whole market is not used: it misprices
levels away from the money by several cents.

**Reading the option quotes.** A fair price is a slope and a bracket is a change in slope, so
noise in the quotes is magnified twice. What is done with a chain
(`services/api/src/btcCurve/macro/options.ts`):

- The forward and the discount come from call minus put across the strikes near the money,
  each strike counting by how tight its two quotes are, so a wide quote does not move them. The
  interest rate that discount implies is kept between nothing and 10% a year.
- At each strike the swing is a blend of the put's and the call's, weighted by how tight each
  quote is and by which side of the money the strike is on. There is no strike where one side
  hands over to the other, so there is no step in the curve at the forward.
- A quote wider than 70% of its option's time value is dropped.
- The swings are smoothed with a local curve fit. How noisy the quotes are is measured from
  the quotes themselves: each strike is set against the curve its neighbours make without it.
  The window starts at 0.35 of one standard move and widens, up to 1.5, until that noise
  leaves the fair price at the money pinned to a quarter of a cent. A strike more than four
  times the measured noise off its neighbours' curve is left out.
- Between the smoothed points the curve is a cubic with no corners. A corner in the swing would
  be a jump in the fair price.
- The smoothed curve is then made to say something possible (`soundSwings`). The chance of
  finishing above a level can only fall as the level rises, which in option prices means the
  call price falls as the strike rises and bends upward. Working outward from the money, a
  strike that breaks that is moved to the nearest price that keeps it and its swing solved
  again. Where the break is more than 0.05 cents in the dollar and runs to the end of the
  curve, that end is cut off. Past the cut a contract gets no fair price, the same as past the
  last strike read. A made-up one is not given.
- The last strike kept has no fair price either: a slope needs the curve on both sides.

**Why the last two were added.** On 29 November 2026 the live page showed the Nasdaq 100 hourly
ladder for Monday 4 PM with "25,600 or above" at a fair price of 93.09 cents and "25,720 or
above" at 96.30, and the bracket between them at 0.0. A higher level cannot be the likelier
one. The swing curve had turned down over its last strikes on the low side (it peaked at 32.3%
near 25,640), where the quotes are thin. The curve was rebuilt from the stored rows and matched
the live fair prices to 0.09 cents. With the rule: 13 points cut from that end, the levels at
and under 25,720 get no fair price, the 12 places where the fair price rose with the level
(0.57 cents at the most from one row to the next) become none, and no other row moved by more than 0.01 cents.

What the rule does not reach: it makes the curve sound at the strikes. Between two strikes the
curve is read with a bend, so a dent deep enough at one strike can still leave a wrinkle between
it and the next. Smoothing takes out what quote noise would cause, the made-up-quote tests
above pass unchanged with the rule in, and none was seen on the rebuilt ladder. It has not been
watched on live option quotes through a session.

Tested on made-up quotes laid over a known curve, 40 sets each, before and after this reading
was rewritten (typical miss on a bracket, then the worst):

| Quotes | Before | After |
|---|---|---|
| Nasdaq 100, wide, one day out | 1.52¢, 6.42¢ | 0.29¢, 1.10¢ |
| Nasdaq 100, five days | 0.82¢, 5.31¢ | 0.40¢, 1.50¢ |
| Nasdaq 100, year end | 0.68¢, 3.75¢ | 0.41¢, 1.60¢ |
| Nasdaq 100, read after the close | 2.68¢, 11.63¢, and no curve at all on 30 of 40 sets | 0.16¢, 1.24¢ |
| S&P 500, read after the close | 1.52¢, 8.49¢ | 0.44¢, 2.53¢ |
| S&P 500, tight, one day out | 0.33¢, 1.15¢ | 0.29¢, 0.93¢ |
| S&P 500, year end | 0.26¢, 1.09¢ | 0.15¢, 0.50¢ |
| Gold fund | 0.65¢, 3.39¢ | 0.37¢, 2.31¢ |

"Read after the close" means one offer in four pulled three widths away and in-the-money quotes
three times as wide. The noise in these sets is an assumption (a quote's middle sits a fifth
of its width from the price, typically), not a measurement. Real Tradier quotes have not been
replayed through both versions.

Checked by hand on the S&P 500 options of 27 November 2026 for the year-end ladder: forward
7,321.24, swing at the money 19.28%, brackets from 6,400 to 8,200 at 2.7, 4.3, 7.2, 11.2, 17.1,
24.7, 20.0, 6.9 and 1.2 cents, and the whole ladder summing to 100.00. The rewritten reading
gives the same figures on those values, which are closing values with no bid and offer width.

**Time.** Markets do not move evenly through the day, and not the same way as each other. Time
left is counted on a clock measured for each market (`DAY_SHAPE` in `model.ts`): the squared
five-minute moves of the market's own future (ES, NQ, GC, CL on the public delayed chart data)
from 21 September to 30 November 2026, 61 trading days, by half hour of the New York day.
What it showed:

| | Share of a weekday's movement in the New York session | 9:30 to 10 AM, of the session | 8:00 to 9:30 AM, of the day |
|---|---|---|---|
| S&P 500 | 58% | 15% | 14% |
| Nasdaq 100 | 51% | 19% | 16% |
| Gold | 30% | 15% | 15% |
| Oil | 40% | 9% | 14% |

The clock before this one counted every session hour 8 and every other trading hour 1, for
all four markets. That put 76% of every market's day in the session, every session hour
alike, and 2% in the hour and a half before the open. Against the measurement it gave the
10 to 11 AM hourly contract a sixth of what was left of the day where the S&P 500 puts a
quarter there, and it gave gold's hourly contracts before the open so little of the day that
the day's options were out of reach and they had no fair price. An hour with the futures shut
still counts a tenth of an average overnight hour, which is a judgment. The measured clock is
one sample of sixty days and an average day: it does not know holidays, early closes, or
whether figures are due at 8:30 this morning. `MACRO_CLOCK=flat` goes back to the old clock.
Inside a half hour the clock runs evenly, with one exception since 10 December 2026: for the
two indexes the last ten minutes of the session carry half of its last half hour, as measured
(see "A swing built for minutes").
The swing is taken from the option
expiry whose life is nearest the contract's own. Options may run up to 128 times longer than
the contract, and up to 4 times shorter; past that no fair price is given.

**Hourly contracts.** There is no option expiry on the hour, so an hourly contract is set
against the options for that day's close. The limit of 128 keeps a fair price on it down to
five minutes before it settles, where it stops being graded anyway. The band widens with the
difference, so near its time the fair price is a guide and only a large gap stands outside it.
One month of options is still not stretched over a year.

**Fair band.** A Kalshi price is only listed when it is outside the whole band after the fee.
The band is the fair price worked out again with:

- the market price moved down and up by one standard move over the age of its print, plus the
  allowance for the settlement source;
- the swing 3% lower and higher, plus what the width of the option quotes leaves unknown
  (measured on each read, above: a fraction of a percent with the option market open, tens of
  percent on the wide quotes shown before it opens), plus 10% for each doubling between the
  life of the options read and the contract's own, plus 6% for each full trading day since the
  option quotes were made (by the square root of that time), 75% at the most. The 3%, 10% and
  6% are judgment figures, to be checked against the record;
- the cost of money: a buyer pays now for a dollar at settlement and a seller ties up the rest
  of the dollar until then. One interest rate is used for the whole reading, read off the
  longest-dated S&P 500 options with 30 days or more to run, or the Nasdaq 100's when there
  are none. Options with days to run cannot tell 3% from 6%. With no such options each ladder
  falls back on its own, kept between nothing and 10%. Nothing for a contract settling this
  week, several cents for one settling next year.

**Not graded.** A ladder is shown with its fair prices and not graded when:

- it is within five minutes of settling;
- its market price is older than 30 minutes (`MACRO_MAX_PRICE_AGE_SEC`), which covers nights
  with no print, weekends and holidays;
- in New York trading hours (9:30 AM to 4 PM on a weekday), its option quotes are older than
  45 minutes (`MACRO_MAX_OPTION_AGE_SEC`). The options are trading then, so old quotes mean the
  source has stopped. Out of those hours the last session's quotes are all there is, and the
  band widens with their age instead;
- it is set against a price that Kalshi's own prices disagree with (gold, above);
- its price is delayed and Kalshi's own prices have moved away from it (below).

**A delayed price the market has left behind.** The futures prices read here print about ten
minutes late. The band allows for one standard move over that age, and a market moves more
than one standard move in about one reading out of three. When it has, Kalshi's whole ladder
sits to one side of the fair prices and every contract near the money reads as outside its
band. None of them is: the fair prices are ten minutes old. Measured on 30 November 2026
around the New York open, readings two minutes apart: at 9:38 AM the oil price read was
84.79, printed at 9:28 AM, and Kalshi's contracts for the day's settlement put an even chance
at 84.18, 0.65% under. Eight oil contracts were listed as outside their band on that reading.
Ten minutes later the price read was 84.09 and Kalshi's even chance 84.11, and none was
listed. All 22 oil contracts listed between 9:14 AM and 9:52 AM were listed on readings where
the two sat 0.43% to 0.65% apart. Kalshi's prices were not wrong. They were ten minutes ahead
of the price read.

So for a price older than two minutes (`LEVEL_CHECK_AGE_SEC`), each ladder of levels is checked: where
Kalshi's own prices put an even chance (`kalshiMiddle`) against where the fair prices put it
(`fairMiddle`, the same level read off the fair prices). When the two sit further apart than
the band plus a tenth of one standard move to settlement, the ladder is shown and not graded,
and says so. One contract off on its own does not move Kalshi's middle, so it still stands
out. A price under two minutes old (the index itself in New York hours) is not checked: a
whole ladder to one side of a live price is a real disagreement, and is graded.

A ladder of brackets is not checked that way: its even chance is a sum of many middles, and
wide books on the cheap brackets pull that sum to one side (seen on the Nasdaq weekly ladder
on 30 November 2026, where the middles added up to 125).

Where Kalshi's books are too wide to say where it has the market, or the ladder is one of
brackets, the same question is asked
of the contracts that read as outside their bands: would one move of the whole market put
every one of them back inside, and push no other contract out? The move is tried at half a
standard move of the delay, then one, one and a half and two, up and down
(`LEVEL_SHIFT_MOVES`). When one fits, the ladder is shown and not graded, and says how far
and which way. Gold is included in this part. Measured at 9:58 AM New York time on 30
November 2026: seven gold contracts on the 11 AM ladder read as bids to sell to, 20 to 29
cents against fair prices of 2 to 7, on books 50 cents wide or more. The future read on that
reading was 3,646.80, printed at 9:48 AM. Its print for 9:58 AM, seen ten minutes later, was
3,677.10: $30.30 higher. Those bids were not high. Gold had risen. A contract off on its own beside tight books is not explained this way,
since the move that fits it pushes its neighbours out, and it stays marked. So does a price
no move of that size explains.

What this costs: on a ladder in that state nothing is listed, scored or given room until the
next print catches up, and on a ladder with under an hour to run a delayed price marks very
little, because ten minutes is a large part of what is left. What it does not fix: the fair prices on the page are still as old as
the price. The table (below) is what fixes that, and it is still given for such a ladder.

Gold gets no fair price at all while its gap is not measured (above).

A level past the last option strike that carries a two-sided quote gets no fair price, and
neither does one past where the curve was cut for not making sense as chances (above).

**Sizes.** Kalshi sizes can be a fraction of a contract. A price with less than one contract
behind it is shown dimmed and marked "no size". It is not listed as outside the band, not
scored, and not used to find where Kalshi's prices put the middle.

**Offset.** How much the fair price moves for one unit of the market, sized in micro futures for
1,000 contracts. It cancels the first move only: a yes-or-no contract's sensitivity changes
fast near its level and near its time.

**Fee.** Kalshi's taker fee, 7% × price × (1 − price), read per series.

## The feed for a partner's platform

A partner trades these numbers on its own platform, at its own speed, with its own keys, and
is not shown how they are made. Two things follow, and `src/btcCurve/macro/feed.ts` is both.

**Results only.** Under the brand's key the page, its two calls and the feed carry prices,
sizes, times and plain reasons. They carry no input to a fair price: not the swing, not which
option quotes it came from or when they were made, not the gap measured for gold, not the
carry, not an allowance, not a supplier's name. The page under the brand has its own short
"how to read this" that says what each figure means and not how it is worked out. The message
there is `version: 2` of `atticus.kalshi_fair`: version 1 with those inputs taken out and the
figures rounded to the hundredth of a cent (a bid to quote is rounded down and an offer up, so
the rounded price is still outside the band). Under `BTC_CURVE_TOKEN` everything is as it was,
version 1 included.

**A table, not a price.** A reading is made once a minute against a futures price that is
itself about ten minutes old on the free source. A platform that sees the future tick by tick
would get a fair price that was stale before it arrived. So a ladder is handed over as a table:
for each contract, the fair price and the two ends of its band at each of a row of futures
prices around where the future is now. The platform reads its own live futures price into the
table, in a straight line between the two nearest entries, and has the fair price for that
instant with no call to this service.

| | |
|---|---|
| Laid out against | The near quarterly future for the indexes (the index expected at settlement is that future carried back by the measured carry), the active COMEX month for gold (with the measured gap to Kalshi's index), the month the contract's own rule names for oil. The table names it in `table.future` |
| Reach | Four standard moves of the future over the age of our own price read plus the next quarter hour, either side, between 0.15% and 3% of the price |
| Entries | 21 to 81, an odd number, spaced a quarter of the contract's own standard move or finer, so a straight line between two is the curve to well under a cent (tested) |
| Rows | The 20 contracts either side of the money |
| Band | The same band as the page with one part left out: the allowance for the age of the price read. The partner's futures price is live, so that part does not apply. The swing allowance, the settlement-source allowance and the cost of money are all in |
| Good until | `table.validUntil`: a sixtieth of the time left to settlement, between 5 and 60 seconds from when it was worked out. The time left changes every fair price, and so do the next reading's inputs |
| No entry | `null` where the contract's level would be past what a fair price can be worked from with the future at that price. Outside the table, after `validUntil`, or beside a `null`, there is no fair price and none should be assumed |
| No table | A ladder that is not graded (price too old, inputs too old, within five minutes of settling, no fair price) is listed with its Kalshi books and `table: null`. What is not graded is not to be traded on. One exception: a ladder left ungraded because our delayed price has fallen behind the market (`graded: false`, with a reason that says so) keeps its table, since the table is read with the partner's live price |

**A reading has an end.** A cycle that fails leaves the last reading in place, and a table
worked from it would still carry the time it was asked for. A platform that pulls on a timer and
puts a trade button beside the result would go on trading old inputs under a new stamp. So a
reading is current for three of its own intervals and never less than three minutes. The list of
ladders says when that is (`goodUntil`), a table's `validUntil` is never later than it, and past
it the three calls for ladders (the list, a ladder, a contract) answer 503 with `lastReadingAt`
until a cycle succeeds again. The list of calls itself still answers, since it holds no price. The rule
for a platform is one line: past `goodUntil`, past `validUntil`, or on any answer other than 200,
nothing is current.

**A limit of calls.** 600 feed calls a minute under the right key; past that a 429 with a
`retry-after` header, counted on `/healthz` as `refusedOverTheLimit`. Reading every ladder each
time its table runs out is well under it. A caller without the key is not counted, so it cannot
use the limit up. The proxy in front of the service compresses an answer for a caller that asks
for it (`Accept-Encoding`): a 32 KB ladder came back as 7 KB, measured on production on
30 November 2026.

**The manual a partner is sent** is `services/api/src/btcCurve/partner/atticus-feed-manual.html`:
one file with no method in it. A test holds it to the feed both ways: a field it names that the
feed does not send fails, and so does a field the feed sends that it leaves out. The same test
checks the limits and reasons it quotes, the arithmetic of its worked example, that its example
fill is one the intake takes, and that no key is in the file. So a change to the feed's shape is
a change to the manual in the same commit.

The service hands it out at `<base>/manual?k=<the page key>` (`brandManual.ts`), which is the
partner's page link with `/manual` put in before the `?`. That is the way to open it: a copy
passed through a chat window or a preview can arrive cut off, or in a window that is not allowed
to print. The address answers only where the feed is on, only to the page key in the address,
and with headers that let the page call nowhere and sit in no frame. It lives under `src` because
`docs/**` does not redeploy the service.

To make the copy that is sent: open that address in a browser. A yellow panel at the top has a
box for the feed key, already filled from the address, and one for the fills key. A key in a box
appears in the "Your keys" box and in every example; a box left empty makes the manual say that
key is sent separately. "Save as PDF" prints the manual without the panel. Nothing typed is
stored or sent, and a reload puts the page back as it was opened. The file never holds a key,
and a saved copy with keys in it opens the feed for whoever holds it.

The page says so when something is wrong with the window it is in: a line where the status
should be when its script is not run, a red line when the print window does not open, and a red
line at the top when the copy has lost its first part.

The table is worked out when it is asked for, as of that moment, and kept for three seconds, so
an engine polling one ladder costs one table every three seconds and not one a call. Measured
on a local run against live data on 30 November 2026: a table took 12 ms on average to work out
and 39 ms at the worst over 29 ladders; a call that found one kept answered in about 1 ms; one
ladder's answer was 20 to 38 KB (the largest 128 KB); the list of every ladder was 65 KB.

| Call | Answer |
|---|---|
| `GET /cerious/feed` | What can be asked, in one answer (`atticus.feed`) |
| `GET /cerious/feed/indexes` | `atticus.kalshi_ladders`: when the list stops being current (`goodUntil`), each market's price read, one line per ladder (graded or why not, contracts priced, how many outside the band by at least `minPastBandCents` after the fee, which is the one rule the ladder count, a row's own `outside` and the list all use, the best clean score, Kalshi's spread near the money), and up to 60 rows outside their band as version 2 messages |
| `GET /cerious/feed/indexes/ladder?event=<Kalshi event>` | `atticus.kalshi_ladder`: the price read the message's fair prices were set against and when it printed (`reference`), the ladder's contracts with Kalshi's book, fair price, band, room to quote, clean score and offset, and for each contract in the table `fairAt`, `lowAt` and `highAt` |
| `GET /cerious/feed/indexes/contract?ticker=<Kalshi ticker>` | One contract as a version 2 message with its own row of the table |
| `GET /cerious/feed/pairs` | `atticus.btc_pairs`: the BTC contracts matched across Kalshi and Polymarket US, both ids, both books, and what holding both sides costs after both fees. At the top: `spotUsd` and `settleAvgUsd`, the published 60-second average both venues settle on; `indexUsd`, our estimate of the index to the second; `indexBasis`, `second` when it is that estimate and `average` when it could not be made and is the published average again; `indexAt`, the stamp of the index print they were read at; `goodUntil`, when the reading stops being current. Each tenor carries a `table` and each pair `modelAt` and `modelAtEnd`: our model's price of Yes against the index, read with the engine's own live index and clock ([btc-pairs.md](btc-pairs.md), "The model as a table against the index") |

The key goes in a header, `Authorization: Bearer <key>` or `x-api-key: <key>`, and is refused in
the address with a line that says what to change: a key in an address is written to every log
the request passes through. Anyone without the key gets the same plain 404 as an address that
does not exist. The key's end (`CERIOUS_PAGE_KEY_EXPIRES`) ends the feed with it. `/healthz`
counts the calls under `partner`, by path, naming no firm. The fills address beside the feed is
described in [btc-curve-report.md](btc-curve-report.md).

What the table does not do. It follows the futures price and the clock between readings, and
nothing else: a change in the option market between two readings is not in it until the next
one (five minutes at the most, `MACRO_OPTIONS_EVERY_SEC`). For the indexes it takes the future
for the index through the measured carry; a move in that relation inside a day is covered only
by the settlement-source allowance in the band. It has not yet been graded against settlements.

## The sheet, the rule sheets and the weekly grade

Three things built on 8 December 2026 for a platform that reads the feed into hardware. Each is
made to be changed by a setting and not by a rewrite, since the platform's own figures (how
many it holds, how often it reads, where it stops) are still to come.

### The sheet (`src/btcCurve/macro/sheet.ts`)

`GET <base>/feed/indexes/sheet` answers `atticus.kalshi_sheet`, version 1: the cleanest
contracts on this reading, ranked, each one whole in itself.

| | |
|---|---|
| How many | 10 contracts, 10 entries a table, 3 contracts a ladder at the most, unless asked otherwise: `?contracts=` (1 to 40), `?rows=` (3 to 81), `?perLadder=` (1 to 40). The defaults are `MACRO_SHEET_CONTRACTS`, `MACRO_SHEET_ROWS`, `MACRO_SHEET_PER_LADDER`. A count out of range is a 400 that says the range |
| Among | Since 9 December 2026: the S&P 500 and Nasdaq 100 contracts that settle in 15 minutes or on the hour, within 60 minutes of settling, unless asked otherwise: `?markets=sp500,nasdaq100`, `?kinds=fifteen,hourly`, `?within=60` (minutes, or `any`), with `MACRO_SHEET_MARKETS`, `MACRO_SHEET_KINDS` and `MACRO_SHEET_WITHIN_MIN` as the defaults. `markets=all`, `kinds=all` and `within=any` give every contract, as before. Those contracts settle in the New York session only, so out of it the sheet is empty and `short` says so. Before this date the default was every contract, and a year-end contract ranked cleanest |
| Which | Contracts on graded ladders with a clean score of 40 or more, by score, then size at the best price, then the sooner to settle. A sheet shorter than asked says why in `short` |
| The table | `fairAt`, `lowAt`, `highAt` at `table.from + i * table.step`, the same grid for every entry. Its reach is four standard moves of the future over the age of our price read plus two minutes: shorter than a ladder's table, because ten entries have to cover it |
| Reading error | `table.readErrorCents`: the most a straight line between two entries is off the true figure, measured at every midpoint and rounded up. `lowAt` and `highAt` are already moved out by it, so a price read off the table and found outside the band is outside the true band. More entries make it smaller |
| The offset | `offsetAt`: micro futures for each 1,000 contracts bought, at every entry (negative is sold). `offset` is the same figure at the price the reading was made on |
| Stop numbers | `rules`: the platform's own numbers for this contract, or blank, with `set: false` |
| Good until | `table.validUntil`, the same rule as a ladder's table, and the sheet's own `goodUntil` |

A table asked for with a fixed count is kept three seconds like any other, and sixteen
different askings are held at once at the most.

### The hedge for a whole book (`bookHedge` in `src/btcCurve/macro/feed.ts`)

`GET <base>/feed/indexes/hedge` answers `atticus.kalshi_book_hedge`, version 1, since
10 December 2026: the futures to hold against everything a platform holds, one number for each
market. A row's own offset is a fraction of a future at most sizes; the sum over a book is
what can be traded, and a book of contracts bought and sold nets most of it out.

| | |
|---|---|
| What is sent | `TICKER:QTY` with commas between, up to 200, in the header `x-positions` or as `?positions=`. `QTY` is contracts of Yes: above 0 bought, under 0 sold, a No bought is a Yes sold. A ticker named twice is added up. A list that cannot be read is a 400 that says how to write it |
| Kept | Nothing. The positions are read, answered and dropped: not stored, not logged, not cached. The header keeps them out of the address, which every log a request passes through writes down |
| `markets[].futures` | Micro futures (MES, MNQ) against every hedged position on that market, with the future where our reading has it (`table.center`). Under 0 is sold |
| `markets[].futuresAt` | The same at 21 futures prices, `table.from + i * table.step`, so the platform reads its own live price into it as it does into a ladder's table. One grid covers every ladder held on the market: from the lowest futures price any of their own tables reaches to the highest |
| `markets[].ladders` | The hedge split by ladder |
| Good until | `table.validUntil`: the soonest of the ladders in it, and never past the reading's own end |
| `unpriced` | Every position that is in no figure, with the reason: a contract not on the reading, a ladder with no fair price, one that is not graded (the delayed-price case keeps its hedge, as it keeps its table), one within five minutes of settling, a contract too far from the index for a fair price |

It is the sum of what each contract's own row of a table says (`offsetAt` on the sheet), so it
carries the same limits: it cancels the first move only, and it changes fastest near a
contract's level and near its settlement. Costs on the futures side are not counted. A test
holds it to the sum: two contracts of one ladder give, at every entry, the two single hedges
added.

### Stop numbers (`src/btcCurve/macro/rules.ts`)

The numbers at which a platform pulls its own order or its offsetting future. They are the
platform's, never ours: none is guessed, and one not given is blank everywhere it appears.
They are set in `MACRO_KILL_RULES`, one JSON object:

```json
{
  "default": { "pulls": "both" },
  "sp500": { "levels": "2 of 3" },
  "sp500.hourly": { "jump": "10 cents", "within": "250 us", "note": "from the call of 8 December" },
  "KXGOLDD": { "jump": "4 ticks", "within": "2 ms" }
}
```

| Field | Written as | Means |
|---|---|---|
| `jump` | `"10 cents"` or `"4 ticks"` | A move this large, in cents of the Kalshi price or ticks of the future |
| `within` | `"250 us"` (`ns`, `us`, `ms`, `s`) | inside this long |
| `levels` | `"2 of 3"` | With orders resting at three prices, pull the rest once two are taken |
| `pulls` | `order`, `offset` or `both` | What is pulled |
| `note` | up to 200 characters | Shown as text |

A key is `default`, a market (`sp500`, `nasdaq100`, `gold`, `oil`), a market and a kind
(`sp500.hourly`), or a Kalshi series (`KXINXU`). The narrowest one that names a field gives it.
A value that cannot be read is left out and counted on `/healthz` (`sheet.stopNumbersNotRead`);
the log says which key and field, and never the value. The times are carried as written, down
to the nanosecond: nothing here acts on them, so their size changes nothing in this service.

### The rule sheets (`src/btcCurve/macro/rulesHtml.ts`)

`/indexes/rules`, and `<base>/indexes/rules` under a brand's key: one sheet for each kind of
contract (13 on 8 December 2026), each on its own page when printed. A sheet says what the
contract is and what it settles on, which future its table is against, the offset, how the kind
stands on this reading, the feed's own six rules for when there is no fair price, and the stop
numbers as given or a blank line for each, with a line to sign. It is there to be marked up.

### The weekly grade (`src/btcCurve/macro/weekly.ts`)

`/indexes/grade`, `<base>/indexes/grade`, and `GET <base>/feed/indexes/grade`
(`atticus.kalshi_grade`, version 1). The same measurement as "Graded against the settlements"
below, over the last seven days, cut the three ways a trader can act on:

- **The contracts listed outside their band**, each taken once at the price listed when it was
  first listed and held to settlement after Kalshi's taker fee: all, to buy, to sell, by market,
  by the time left to the close when listed, and by the size listed at the price (under 100,
  100 to 499, 500 to 1,999, 2,000 or more). Paper: no order was placed.
- **The fair price against Kalshi's own middle price** on the same contracts, by squared error,
  by market, kind and time left, each line with what it is fair to say of it in words. Under 30
  ladders a line is a count and is given no reading.
- **The firm's own fills**, when any were sent to the fills address in those days: each held to
  settlement after the fee sent with it, by market, time left when filled and size filled.
  A fill is graded as it was sent: nothing here checks it against Kalshi's own record.
  Either side of either contract is read (a No fill is the other side of the Yes contract). A
  fill with no fee is counted with none and the page says how many. A fill on a ladder with no
  result yet, or on a contract no stored reading holds, is counted and not graded. Cents a
  contract is the mean over fills, each counted once whatever its size; the dollars are at the
  size filled.

It is built off the request and kept fifteen minutes: the first ask starts the read and answers
202, and an ask after that is served the kept grade while a new one is built. A fault reading
the fills is a note on the grade and costs it nothing.

Two cautions. The grade is seen by whoever holds the brand's key, and it is the measurement as
it is, the bad lines with the good. And every figure in it comes from Kalshi's prices and
settlements: Kalshi's data terms bar publishing or passing on figures made from its data without
its written agreement, so the grade is for the firm the feed is for and is not to be posted.

## The final hour

Built on 9 December 2026. What the page listed outside its band before this was mostly small
and slow: long-dated contracts, priced off option quotes minutes old. The contracts where speed
is worth something are the S&P 500 and Nasdaq 100 ones that settle in 15 minutes or on the
hour, in their final hour. Four parts point the service at them.

### A swing built for minutes (`src/btcCurve/macro/minutes.ts`)

For a contract of those two indexes that settles in 15 minutes or on the hour, within 60
minutes, in the New York session, the swing no longer comes from options that expire hours or
days later. It is measured from the index's own one-minute moves:

- each one-minute move squared, divided by that minute's share of the market's measured day
  (the same clock the option swing is stretched on), is one reading of the day's rate;
- the starting figure is the mean over up to five sessions before today (200 moves at the
  least), and today's minutes are mixed in with a half-life of 60 minutes, the starting figure
  counting as 60 minutes;
- one standard move to settlement is the square root of that rate times the clock left.

The curve is flat, so there is no lean in it, and the band takes a quarter of the swing either
way. The bars must be fresh within five minutes or the option swing is used as before.
`MACRO_MINUTE_SWING=off` puts every contract back on the option swing.

**Measured again on 10 December 2026**, on the indexes' own bars (public chart data), with
`npx tsx scripts/indexSwingCheck.ts`. The index's move from one minute to a later one is
divided by the standard move this gave at the time; a spread of 1.00 is exact. Errors are over
days. One-minute bars, 12 November to 9 December 2026, 19 sessions, both indexes:

| Minutes left | 1 | 5 | 10 | 15 | 30 | 60 |
|---|---|---|---|---|---|---|
| An end at every minute (14,272 moves each) | 1.01 ± 0.05 | 0.98 ± 0.05 | 1.00 ± 0.06 | 1.01 ± 0.07 | 1.00 ± 0.08 | 0.92 ± 0.08 |
| Ends on the hour only (260 moves each) | 0.96 ± 0.11 | 1.12 ± 0.10 | 1.03 ± 0.08 | 0.92 ± 0.07 | 0.83 ± 0.07 | 0.87 ± 0.08 |

- **The swing is right inside the last ten minutes.** The reading of 9 December (0.87 at 60
  minutes, 0.81 at 30, 0.96 at 15, 1.10 at 10, 1.24 at 5) was taken on 260 ends on the hour
  and read as "too narrow inside 10". With an end at every minute, fifty times the sample, it
  is 0.98 to 1.01 from 1 to 30 minutes left. Inside ten minutes the 260 are within one and a
  half of their own errors of 1.00. Nothing was changed for it.
- **The close was off, and is changed.** With the session's last half hour spread evenly, as
  it was, ends from 3:51 to 4 PM read 1.13 ± 0.09 with 1 minute left and 1.08 ± 0.10 with 5,
  and ends from 3:31 to 3:50 PM read 0.73 and 0.71: too narrow in the last ten minutes and too
  wide in the twenty before. On five-minute bars over 59 sessions (16 September to 9 December
  2026), 0.53 ± 0.07 of the squared moves of 3:30 to 4 PM fell in 3:50 to 4 PM on the S&P 500
  and 0.54 ± 0.07 on the Nasdaq 100, where an even spread gives 0.33. It held in both parts of
  the sample: 0.62 and 0.57 on the first 39 sessions, 0.48 and 0.52 on the last 20. 3:50 PM is
  when the exchanges publish the orders waiting for the close. The market clock now puts a
  half of that half hour in its last ten minutes (`CLOSE_LAST_TEN_SHARE` in `model.ts`); the
  half hour's total is not changed. With it, ends from 3:51 to 4 PM read 0.92 ± 0.07 and 0.93
  ± 0.09, and ends from 3:31 to 3:50 PM read 0.84 and 0.80. Both are under 1.00 on these 19
  sessions: the half hour as a whole ran quieter than the clock has it. That is not changed.
- **What it changes.** A contract settling at 4 PM is priced with a swing 1.22 times as wide
  with ten minutes or less to go (the square root of 0.5 over 0.33), 1.06 times with twenty,
  and the same with thirty or more. The 15-minute contract for 3:30 to 3:45 PM is priced 0.87
  times as wide, and the one for 3:45 to 4 PM 1.12 times at its start. Nothing that settles
  by 3:30 PM changes, and nothing for gold or oil, which were not measured.
- **Measured and left alone.** No other half hour is split: the last ten minutes of the half
  hours ending 11 AM to 3 PM carried 0.35 ± 0.02. The half hours that start on the hour are
  front-loaded (0.25 ± 0.03 in their last ten minutes), which matters only to a 15-minute
  contract.
- **Open: the half hours themselves.** With 30 and 45 minutes left, ends on the hour read
  0.83 ± 0.07 and 0.81 ± 0.05, more than twice their error under 1.00 (0.87 ± 0.08 at 60),
  where an end at every minute reads 1.00 at 30 and 0.95 at 45. So the swing is too wide for an hourly contract in the
  first half of its hour. The likely cause is the clock's own half hours (`DAY_SHAPE`, read
  off futures over 61 days to 30 November): over the 59 sessions to 9 December both the index
  and its future put 7% of the session's movement in 11:30 AM to noon and 4% in 1:30 to
  2 PM, where the clock has 10% and 5%, and 19% in 9:30 to 10 AM where the clock has 15.5%
  (S&P 500). That is a change to every price, not to the last ten minutes, and it is not made
  here.

It is not shown to be better than the option swing: each stored row carries both chances, and
the weekly grade, for the operator only, gives the squared error of each beside Kalshi's
middle price.

### The sheet

Points at these contracts by default. See "The sheet" above.

### Kalshi's order book by stream (`src/btcCurve/macro/stream.ts`)

With a Kalshi key set, the contracts of those ladders within 75 minutes of settling (six each
side of the money on an hourly ladder) are followed on Kalshi's WebSocket
(`wss://external-api-ws.kalshi.com/trade-api/ws/v2`, channels `orderbook_delta` and `trade`;
Kalshi's API documentation, read 9 December 2026). The stream keeps each book, and writes a
line when a best bid or offer changes, when a trade prints, and every ten seconds the cash
index price, to `stream-YYYY-MM-DD.jsonl`. It reconnects with a growing wait, and a message
out of order ends the connection and is written as a hole, so the replay never reads across
one. Kept 30 days, and no more than 100 MB a day: the books cannot be read again later, and
they wait on disk for the futures ticks of the same days. `/indexes/api/stream-day?day=` hands
a day's file out, to keep a copy of or to replay elsewhere.

The key is `KALSHI_API_KEY_ID` and `KALSHI_PRIVATE_KEY_PEM` (line breaks may be written `\n`).
A read-only key is enough and is the one to use: the stream only asks for public market data
and nothing in this service places an order. Without a key the service runs as before and
`/healthz` says the stream is off. `MACRO_STREAM=off` keeps it off with a key set.

Not yet run against Kalshi: the client is tested against a local stand-in that checks the
signature and speaks the documented messages. The first session with a key is its first live
run, and `/healthz` (`indexes.stream`) shows connects, holes and refusals.

### The replay (`src/btcCurve/macro/replay.ts`)

`/indexes/replay` and `/indexes/api/replay`, operator's key only. It runs the final hour (60
minutes to 1 minute before settling) of the last 15 New York trading days again
(`MACRO_REPLAY_DAYS`, 1 to 20), with the swing built for minutes worked from each day's own
bars, against two records:

- **Kalshi's public trade tape.** Every trade is priced: the fair price against the price
  traded, by squared error against the settlement, by kind and time left. A trade where the
  taker bought under the band or sold over it after the fee is taken once at that price and
  held to settlement, bought and sold apart. Only contracts with a fair price between 5 and 95
  cents are taken. Dollars are at 100 contracts a price at the most.
- **The recorded stream**, when there is one for those days. Each time a book or the index
  price changes the contract is priced again. A window opens when the best offer is under the
  band after the fee, or the best bid over it, and lasts until Kalshi's price on that side
  changes. A resting price is taken once: the index crossing back inside the band and out
  again is the same price, not a second one. For each window the replay gives how long in all
  the price was outside the band, how many contracts were on it, how many traded there, what
  taking it made, and **what opened it**: the index price moved and Kalshi's quote stayed
  where it was, or Kalshi's quote itself was put outside the band. The first kind is the one
  a faster engine is for.

**Could it still be taken.** For every window the replay asks whether the price was still
there, and still outside the band, 1 ms, 10 ms, 100 ms, 1 second and 10 seconds after it
opened. That is the question an engine's round trip answers: an order that takes that long to
reach Kalshi finds the price or does not. Kalshi stamps its book in milliseconds, so 1 ms is
the finest that can be read, and a window cut by a hole before one of those moments is not
counted for it.

**Orders left resting** (since 10 December 2026). Taking a price pays Kalshi's taker fee and
needs the price to be wrong by more than the band. The other way to trade the same fair price
is to leave orders at the band's edges and be taken. The stream is replayed that way too,
beside the takings, so the two can be compared on the same days:

| | |
|---|---|
| Where | A bid at the highest whole cent at least half a cent under the band, an offer at the lowest whole cent that far over it, 100 contracts each, on contracts with a fair price between 5 and 95 cents. None where it would cross Kalshi's own best price |
| When it fills | Only on something the record shows. A trade through the order's price fills it. A trade at its price fills it after the contracts ahead of it: none if the order improved Kalshi's best price, Kalshi's size at that price if it joined it. An order under Kalshi's best fills only when a trade goes through it. Kalshi's other side arriving at or through the order fills it up to that size |
| Moving it | The order follows the band, a whole cent at a time, and is moved at once, 100 ms late and 1 second late: three engines side by side. An order filled in full is not put back until its price changes |
| Held | To settlement, with and without the futures offset, as a taking is |
| What it reports | Orders placed, filled, contracts, the share that improved Kalshi's best price, the share filled by a trade going through, the middle wait to a fill, and cents a contract, all, bids and offers apart, and by kind |

What it assumes, and says on the page: no fee on a resting order (Kalshi's public listing
gives these series its plain fee type, which charges the side that takes; that is read off
the listing and not confirmed with Kalshi), nobody reacts to the order being there, nobody
ahead of it cancels, and the position is not capped. The first two flatter it. A slow engine's orders are the ones that get taken when the index has
moved and the order has not: that is what the three speeds are there to show.

**The same orders run as one book** (since 10 December 2026; `quote.ts`, `quoteLedger.ts`).
The rows above judge each order alone. A firm that quotes for a living holds a book: its
fills add up to a position, the position limits and leans what it quotes next, and one
futures position is held against all of it and paid for. The stream is replayed that way
too, for four engines: orders moved at once, 100 ms late and 1 second late, and one 100 ms
late that only ever joins Kalshi's best price.

| | |
|---|---|
| Position limit | 300 contracts either way on one contract. Orders are sized to stay inside it; an order already being cancelled or cut can still be filled, so a slow engine can pass it by less than one order |
| Ladder limit | A ladder that could lose $1,000 at its settlement (cash paid and taken in, and the worst settlement value for what is held) takes no new risk: only orders that reduce a position stay on it |
| Lean | Both prices move 1 cent for each 100 contracts held, towards getting rid of the position. The side that reduces it comes in as far as the fair price and no further |
| Joining only | One book never betters Kalshi's best price: it joins the best bid or offer, behind everyone already there, or sits further back. That is the cautious reading of a market that would react to a better price |
| The hedge | One position in micro futures for each market (MES at $5 a point, MNQ at $2), in whole contracts, moved once it is 0.75 of a contract from what the book wants |
| When a fill is hedged | From the first index price to come after the fill and after the engine's delay. Never at a price already known when it was filled: that price may be the move that caused the fill, and booking the hedge there would hide the loss of being picked off |
| What the futures cost | Half the future's spread on each contract moved (the spread measured where the price is a future's own quote, half a tick otherwise) and $0.62 in fees a contract a side. The fee is an estimate (exchange, regulator and a broker's commission) until a firm gives its own. Margin is not counted |
| What it reports | For each book: what Kalshi's contracts made, what the futures made, what moving them cost, the net, the net a day with its error over days, a ladder with the hedge of exactly its own size (no rounding, no cost) with its error over ladders, futures traded, the most held, and the most a ladder could have lost |

The limits and the lean are the replay's own round figures. They were not chosen off a
result, and a firm's own stop numbers replace them. Under ten days a book's dollars a day
are a count, not a result. Nobody reacts to our orders here either, Kalshi's own limits on
orders and positions are not modelled, and none of it is earnings: no order was placed.

The quoting itself (the fair price, the band, the offset, and the bid and offer by these
rules) is one file, `quote.ts`, that reads no clock, no file and no network: inputs in,
quotes out. The replay prices with it, and it is small enough to be written again in an
engine's own language and held to this one by a shared file of inputs and expected answers.

**A day is replayed once and kept.** The stream is replayed a day at a time. A day's replay
is kept under `<data dir>/replay` with a hash of everything it was worked from: the way a day
is replayed (`STREAM_DAY_VERSION`, its figures and the market clock), the recorded lines themselves, each
contract's terms and result, Kalshi's fees, the index's one-minute bars up to the end of that
day (a later day's bars change nothing in it), and the tick files held for it. The next replay reads the day back when that hash is the
same and replays it again when it is not, so a new tick file or a new price source replays
only the days it touches. A test holds a small day's replay to the version: changing how a
day is replayed without raising it fails there. A day's record is taken to end at its last
line.

**A line is replayed when it was written.** The record is in the order it was written, and
that is not always the order of its times: a change of size alone is held back up to a
second and then written with its own, older time. Nothing could have been done with a line
before it was written, so a line timed before the one ahead of it is replayed at that line's
time and priced off the price known then. Read at its own time it found no tick it was
allowed to use and fell back on the one-minute bar, up to a minute old: until version 3 of
the day's replay, such lines were priced that way.

**With the futures offset.** Every result is also given hedged: against a contract bought the
future is sold, against one sold it is bought, in the size that cancels the contract's move
for one index point at the moment the price is taken, and held to the settlement. A few days
that all went one way make selling look good and buying look bad; the offset takes part of
that direction out of each result. It is set once and not adjusted, so it falls behind as the
index moves and some of the lean is left.

The offset is put on at the first price to come after the taking: the next futures tick, or
the close of the minute under way where no tick is held. It is never put on at the price the
taking was judged on. That price is already past, and on a price a minute old it is the very
move that made the contract look cheap, so an offset booked there is paid for a move nobody
could have traded. Measured on 9 December 2026 over the 15 days below: booked at the judged
price the offset column read +14.70 cents a contract, and put on at the next price it read
+0.99, give or take 1.06. The first figure was never a result and is not used. Half the
future's spread is paid where it is known (a tick file with quotes); no futures fee or margin
is counted. A taking the settlement reached before any price came has no offset.

**Two errors.** Each result carries an error over ladders and one over days. Ladders of one
day share that day's market, so the one over days is usually the wider. The wider is the one
shown and the one a result is held to; under 30 ladders a line is a count, not a result.

**Kalshi's own book near the money.** Measured on the stream alone, so it needs no index
price and waits on nothing: over the final hour, while a contract has both a bid and an offer
and their middle is between 20 and 80 cents, the spread (middle and mean, weighted by how
long each stood), the contracts at the best bid and at the best offer, how many times a
minute a best price changes, and how long one pair of best prices stands before either
changes. The last is the time a faster engine has.

It also says what an older index price costs (the same comparison with the price 1, 3 and 10
minutes older, and first off a futures tick where there is one) and how the days leaned.

A ladder Kalshi settled more than 0.25% from the index's own last minute is left out and
listed. On 8 December 2026 that was `KXNASDAQ100U-26DEC08H1600`, settled on 26,454.18 with the
index near 26,691. Whether Kalshi corrects it is not known.

`npx tsx scripts/indexReplay.ts [days] [data dir] [--json]` prints the same replay from the
command line. A settled ladder is read once and kept 45 days under `<data dir>/replay`, and
so are each recorded day's replay and the index's one-minute bars, because the price source keeps a month of them and no
more: a day replayed once can be replayed again after the source has let it go. The first
read of a day takes a few minutes; the page answers at once and fills in when the read is
done. A long replay hands the service back to its own loops every 20 ms, so the readings and
the stream are not held up by it.

### A firm's futures ticks (`src/btcCurve/macro/ticks.ts`)

The fair price needs the index at the instant a Kalshi price stood. This service reads the
index once a minute, and every ten seconds while the stream records. Neither can say what a
price under a second old is worth. A firm with an exchange feed can, so the replay is built
to run on its ticks. Until a file is held, the page says so in its first section and the
prices under every result are named as stand-ins. **Nothing is tuned to a result worked off a
stand-in.**

**Sending a file.** `POST /indexes/api/ticks?k=<key>` with the file as the body, plain or
gzip, or `npx tsx scripts/indexTicks.ts <file> [data dir]` from the command line:

    curl -X POST --data-binary @es-2026-12-09.csv.gz "https://<host>/indexes/api/ticks?k=<key>"

The file is CSV with a first line naming the columns, or one JSON object a line. Columns are
found by name:

| What | Names taken | Notes |
|---|---|---|
| Time | `ts_event`, `exchange_time`, `transact_time`, `timestamp`, `time`, `datetime`, `ts`, then `ts_recv` | The exchange's own time is taken before the time received. Epoch seconds, milliseconds, microseconds or nanoseconds, or a written time with its zone. A time written with no zone is refused unless `assume=utc` or `assume=newyork` says which it is |
| Symbol | `symbol`, `raw_symbol`, `instrument`, `contract`, `ticker` | `ES` or `NQ` with or without a month (`ESZ6`, `ES.c.0`, `MES`), or `SPX`, `NDX` for the index itself. With no symbol column, `market=sp500` or `nasdaq100` and `source=future` or `index` say what the file holds |
| Quote | `bid` and `ask` (`bid_px_00`, `ask_px_00`, `bid_price`, `best_bid`, ...) | A row with both is a quote |
| Trade | `price` (`last`, `trade_price`, `px`), and `size`, `side` where there are any | A row with a `type` or `action` of `T`, `trade` or `fill`, or with no bid and offer, is a trade. `side` is the side that took: `B` or `buy`, `A`, `S` or `sell` |

What is kept, per day and market: every change of the best bid or offer price and every
trade, to the microsecond, from 9:00 AM to 4:15 PM New York. A quote that repeats the last
bid and offer is dropped; nothing else is thinned. Where a file holds two contract months,
the one with the most rows that day is kept. A price of a hundred million or more is read as
billionths. One day and one market a file is best: a file is read a line at a time, but its
kept rows are held in memory until it is written, 6 million at the most.

**Checked before it is kept.** Each day is set beside the index's own one-minute bars: the
middle gap between the two in percent, and how closely the file's minute moves follow the
index's (1 is the same). A day more than 5% from the index (another market, or prices in
another unit) or whose moves do not follow it (times in another zone) is refused with the
reason; `force=1` keeps it all the same. The check cannot see a clock that is seconds off.
The answer lists what was kept and what was refused, and `GET /indexes/api/ticks` lists what
is held. Files are kept 45 days under `<data dir>/ticks`.

**From a future to the index.** Kalshi settles on the index, not the future. The gap between
them is carry, which moves by nothing in an hour, and its middle over a short stretch is taken
off every tick. Where the index's own ticks are held for the day it is measured against them
(the last 60, each no more than 5 seconds old); where they are not, at the close of each
one-minute index bar (the last fifteen). What neither can see is the index printing a second
or two behind the future. The index is known from a future only to half the future's own
spread, so the band is that much wider either way.

**Three kinds of tick, best first** (since 10 December 2026). A file is a `future` (a firm's
ES or NQ), an `index` (SPX or NDX itself) or an `etf` (trades of SPY or QQQ, the funds that
track them). The replay uses the best kind held for a day, in that order, and
`--ticks=future|index|etf` on the script holds it to one. The page and the script say which
was under every result.

The index and the fund can be read without a firm's feed, from the option source already
connected:

    MACRO_OPTIONS_TRADIER_TOKEN=... npx tsx scripts/indexTradierTicks.ts <YYYY-MM-DD> [data dir] [--symbols=SPX,NDX,SPY,QQQ] [--force]

A day still trading is read as far as it has got.

| Measured on 10 December 2026 | |
|---|---|
| The index | SPX and NDX once a second, stamped in milliseconds, 24,299 and 24,285 prices a day from 9:30 AM to 4:15 PM New York |
| The funds | Every trade: 200,000 to 340,000 a day each for SPY and QQQ |
| How far back | About the last five or six trading days. On 10 December the earliest day given was 2 December. A day not read in that time is gone, so the files read are kept apart |
| Cost | 68 requests and about a minute for a day of all four; about 2 MB kept |
| Not confirmed | Whether the time on an index price is when the index was published or when the source received it. Whether the source's terms allow showing its prices to anyone else: here they are an input on the operator's side only |

**The fund is a check, not the price of choice.** Measured on 9 December 2026: the fund's
trades brought to the index sat a middle 0.22 points from the S&P 500 tick of the same moment
(1.28 for the Nasdaq 100), and no nearer to the index 1 to 5 seconds later, so no lead was
seen. The index itself moves a middle 0.11 points a second (0.47 for the Nasdaq 100). A fund
print more than 0.02% from the middle of the nine before it is left out (1,667 of 291,108 SPY
prints that day, 5,329 of 261,327 QQQ). So the one-second index is the better of the two, and
a better price than that needs the future.

**What changes with a file.** On the days it covers, the trade tape and the stream are priced
off the newest tick no more than a minute old; every result says how often a tick, the
recorded index or the minute bar was under it. The stream is priced again at every tick, so a
window opens at the instant the future moves, to the microsecond of the firm's own stamp.

**The trade trigger.** A fill is the first news a firm gets that the future moved, and a
trade on the public feed is the same news a moment later. When a file holds both quotes and
trades, the stream is replayed twice: once with the fair price moving on every change of the
future's best bid and offer, once moving only when the future trades. The two are set side by
side, all windows and the ones the index opened, with how many could still be taken after
each delay. It says what reacting to trades gives up or gains against reacting to quotes. The
firm's own fills, with the time its system received each, would be a third pair of rows; no
fill has been sent.

Everything here is paper, and every figure is made from Kalshi's data and the firm's, so it
is for the operator and is not to be posted or passed on.

**Measured on 9 December 2026** over the 15 New York trading days from 18 November to 8
December 2026, off the trade tape only (no stream was recorded on those days and no tick file
is held, so every fair price is off a one-minute bar up to a minute old): 324,245 trades, 30.4
million contracts, in the final hour of 527 ladders. 528 of 600 ladders looked for had
settled, and one was left out.

- Taking every trade outside the band made +1.12 cents a contract, give or take 1.27, on
  25,868 trades over 522 ladders. With the futures offset on, +0.99, give or take 1.06.
  Neither can be told from nothing.
- Bought made -8.71 cents (give or take 2.52) and sold +8.41 (2.72); with the offset -3.98
  (2.06) and +4.67 (1.78). The days leaned down: in contracts that pay above a level the mean
  price traded was 51.0 cents and 46.0% paid, which on its own makes selling look good and
  buying look bad. The offset takes about half of that out.
- The fair price was further from the settlement than the price traded: squared error 0.1936
  against 0.1831, a difference of +0.0104, give or take 0.0013. By kind: Nasdaq 100 hourly
  +0.0014 (give or take 0.0016), not told apart; S&P 500 hourly +0.0067 (0.0015) and S&P 500
  15 minute +0.0134 (0.0019), where the price traded was clearly closer.
- An older price costs. S&P 500 15 minute: +0.0134 with the index price up to a minute old,
  +0.0321 at 1 to 2 minutes, +0.0550 at 3 to 4, +0.0909 at 10 to 11. S&P 500 hourly: +0.0067,
  +0.0167, +0.0284, +0.0576. Nasdaq 100 hourly: +0.0014, +0.0081, +0.0211, +0.0374.

So with an index price up to a minute old there is no edge shown on these contracts, with or
without the offset, and the fair price gets worse fast as its price ages. What a price under a
second old is worth cannot be read off the tape. It needs the recorded stream and the futures
ticks of the same days, and neither is held yet. The five days from 2 to 8 December, read
first on their own, gave +2.15 cents a contract (give or take 2.36) and +0.78 with the offset
(1.76): the same answer.

**Measured on 10 December 2026, with the index a second old** (operator only, like every
figure here). The six New York days from 2 to 9 December 2026, off the trade tape, every fair
price off the index's own one-second tick: 130,016 trades, 13.7 million contracts, in the
final hour of 233 ladders (234 of 240 had settled, one left out).

- **The fair price is now as close to the settlement as the price traded.** Squared error
  0.1767 against 0.1760, a difference of +0.0007, give or take 0.0018: not told apart. By
  kind: Nasdaq 100 hourly -0.0060 (give or take 0.0022), where the fair price was closer;
  S&P 500 hourly -0.0019 (0.0027) and S&P 500 15 minute +0.0031 (0.0027), not told apart.
- **What the age of the price costs, on the same trades.** A second old: -0.0060, -0.0019,
  +0.0031 (Nasdaq 100 hourly, S&P 500 hourly, S&P 500 15 minute). Up to a minute old:
  +0.0018, +0.0059, +0.0146. Ten minutes old: +0.0533, +0.0768, +0.1030. A minute-old price
  is clearly worse than the market's; a second-old one is level with it.
- **Taking every trade outside the band still shows nothing.** 12,382 takings on 216 ladders
  made +1.15 cents a contract, give or take 4.29; with the futures offset +1.65, give or take
  2.37. Bought -10.08 (5.77) and sold +8.80 (5.87), with the offset -5.71 (3.43) and +6.67
  (3.95): the days leaned down (mean price 52.3 cents, 45.8% paid). By kind with the offset:
  Nasdaq 100 hourly +7.51 (3.85) on 565 takings, S&P 500 hourly +4.98 (3.64), S&P 500 15
  minute -0.45 (3.63).
- **One day is not a result.** 9 December alone read +5.24 cents (give or take 7.76) and
  +8.60 with the offset (2.72). Over the six days that is +1.65, give or take 2.37.

So a price a second old removes the handicap the minute bar had, and on the public tape that
buys parity, not an edge. The tape cannot say more: it does not show how long a price stood
or what a resting order would have been filled at. The recorded stream does, and a future's
ticks would price it finer than a second.

**The first recorded stream, taking against resting** (operator only). 9 December 2026, priced
off the index a second old, run on 10 December. The record holds 13:46 to 17:58 UTC only: the
day's limit of 100 MB (`MACRO_STREAM_MAX_MB_A_DAY`) was reached at 1:58 PM New York, so 23 of
the day's 39 ladders are in it and nothing from 2 PM to the close. One part day, so no error
over days exists and every error below is too narrow.

| | Filled or taken | Cents a contract | With the futures offset |
|---|---|---|---|
| Taking, every window | 5,990 | -1.82, give or take 4.30 | -0.88, give or take 3.31 |
| Taking, windows the index opened | 1,126 | +0.49 (4.45) | +0.79 (2.17) |
| Resting, moved at once | 11,610 | +18.25 (7.68) | +8.69 (5.33) |
| Resting, moved 100 ms late | 8,717 | +20.82 (5.63) | +11.18 (4.27) |
| Resting, moved 1 s late | 2,830 | +17.60 (6.65) | +9.68 (4.99) |

- Taking shows nothing. The windows the index opened held 40 contracts at the middle one and
  stood 0.36 seconds; 73% were still there after 100 ms and 28% after a second.
- Resting reads positive and is not a result. The gain is all on the offers (+12.73 with the
  offset) and the bids lose (-4.58), and a slower engine did as well as a fast one, which is
  not what a gain earned by speed looks like. The assumptions (no fee, nobody reacts, no cap
  on position) all flatter it.
- The price's age decides the sign. The same day and orders priced off the index as recorded
  every ten seconds: taking -10.98 with the offset, resting moved at once -8.64.

It needs whole days and more of them. Until `MACRO_STREAM_MAX_MB_A_DAY` is raised the record
stops in the early afternoon of every busy day, before the hours the contracts trade most.

### The operator's view (`src/btcCurve/macro/desk.ts`, `deskHtml.ts`)

`/indexes/desk`, operator's key only. Three screens over the S&P 500 and Nasdaq 100 contracts
that settle in 15 minutes or on the hour, linked from the line of pages at the top of every
operator page and from the Indexes page. Each screen is its own address, so it can be
bookmarked. Under a firm's name every address here answers 404.

**Now** (`/indexes/desk`). What the service holds at this moment. Six tiles: whether the New
York session is open (9:30 AM to 4 PM on weekdays; holidays are not known to this clock), how
old the reading is, whether Kalshi's book stream is recording, the index price under the fair
prices for each market with its age, and whether a futures tick file is held. Under them, the
ladders in their final hour, soonest first, each with the contracts either side of the money
(bid, offer, size, fair price, band), and above them the Kalshi prices outside the band after
the fee. With the session shut it says so and names the next ladder to settle. A price
flagged here is a lead, not a result, and the screen says so: the reading is up to a minute
old. The screen reads what is held and starts nothing: it never starts a replay. The part
that changes is also at `/indexes/desk/now` and the page swaps it in every 15 seconds,
keeping open whatever ladder was open.

**Record** (`/indexes/desk/record`). The replay of the section above, laid out to be read.
First whether the price under the fair price was a futures tick or the stand-in, then one
line for each kind of contract: prices taken, how many a day, how long a price stood (from
the stream; "needs the stream" until one has recorded those days), cents a contract with its
error, the same with the futures offset, dollars at 100 contracts a price, and one word for
how the line reads. That word is "clear gain" or "clear loss" only when the figure is more
than twice the wider error from nothing on 30 ladders or more **and** the figure with the
offset agrees; otherwise "not clear", or "too few ladders". The rest is folded away: by day,
by time left, bought and sold, the fair price against the price traded, what an older price
costs, ladders left out, the tick files, the stream, the orders left resting, the same orders
quoted as one book, the trade trigger. The two folds on our own orders need the stream, and
each one's line says what it found: orders filled, or what the book made or lost a day.

Under that, every price taken as a list: New York time, contract, kind, side, price, fair
price and band, contracts, time left, whether it paid, cents after the fee, and the same with
the offset. A column heading sorts by it; day, kind and side filter it; it pages 50 at a
time. With a stream recorded the list can be switched to the windows on the stream, which
adds how long each stood, what opened it, and how much traded there. The mean of whatever
the filters leave is shown and, when anything is filtered, labelled a count and not a result:
a slice picked after the fact proves nothing. **Download** gives every matching row as a CSV
file, not the page on screen. The page works without its script (every sort, filter and page
is an address); the script only swaps the list in place.

    GET /indexes/api/desk/trades?k=<key>&sort=cents&dir=asc&side=buy&day=2026-12-08&limit=50&offset=0
    GET /indexes/api/desk/trades.csv?k=<key>&kind=S%26P+500%2C+hourly

`source` is `tape` (the default) or `stream`; `sort` is one of `at`, `cents`, `hedgedCents`,
`contracts`, `secondsLeft`, `priceCents`, `seconds`; `limit` is 500 at the most. While the
replay is being read both answer 202.

For this the service's replay keeps up to 60,000 prices taken in each list instead of 200.
`/indexes/api/replay` still carries the newest 200 and says `listIsAll: false` when there
were more.

**Rules** (`/indexes/desk/rules`). The numbers the code runs on, read from the code: what is
watched and what each settles on; how near Kalshi's settlement values were to the close of
the index's one-minute bar, for each kind of contract, on the days replayed (measured, and
shown once Record has been opened); when a price is taken; which price is under a fair price
and in what order; the futures offset; how a result is judged; the stop numbers as set, with
a blank left blank; and the settings in force.

## The record

Written under `<BTC_CURVE_DATA_DIR>/indexes` in day files, kept and compressed by the same rules
as the service's other files (`MACRO_RETAIN_DAYS`, else `BTC_CURVE_RETAIN_DAYS`):

- `ladders-YYYY-MM-DD.jsonl`: every five minutes, for each ladder the rows around the money
  with Kalshi bid, offer and sizes, the fair price and band, the price and option read they
  were set against, and the rows outside the band. About 30 KB a line on 29 November 2026,
  so about 8 MB a day before compression.
- `episodes-YYYY-MM-DD.jsonl`: every run of two readings or more in which one contract stood
  outside its band on one side, with how long it lasted, the most it was outside by and the
  least size on the book. This is what says whether an order could have reached it.
- `settled.jsonl`: Kalshi's own result for each ladder that has settled, one line a ladder,
  read once (see below). It is small and is not a day file, so it is kept.
- `stream-YYYY-MM-DD.jsonl`: with a Kalshi key set, the best bid and offer of the index
  contracts in their final hour as they change, the trades, and the cash index price every ten
  seconds. Kept 30 days and capped at 100 MB a day (`MACRO_STREAM_RETAIN_DAYS`,
  `MACRO_STREAM_MAX_MB_A_DAY`).
- `replay/`: settled ladders with the trades of their final hour and the index's one-minute
  bars, read once for the replay and removed after 45 days.
- `ticks/`: a firm's futures tick files, one a day and market, as sent to `/indexes/api/ticks`.
  Removed after 45 days.

### Graded against the settlements

`src/btcCurve/macro/grade.ts` marks the stored fair prices against what Kalshi settled, and the
edge scorecard (`/scorecard`, `docs/btc-curve-report.md`) shows it. This is the test of the
fair price: nothing else on the page says whether it is any good.

Each stored ladder line carries `g` (1 when that reading graded the ladder, 0 when it showed it
and did not) and `fee` (Kalshi's fee coefficient for the series). For every ladder past its
close the grader asks Kalshi's public listing once for the result of each contract
(`GET /markets?event_ticker=...&status=settled`), ten minutes after the close at the earliest,
one request at a time, and keeps the answer in `settled.jsonl`. It holds no key and places no
order. Then, over the rows that had a fair price on a reading that graded their ladder:

- **Squared error.** The mean of (price − result)², result 1 for a contract that paid and 0 for
  one that did not, for the fair price and for Kalshi's own middle price on the same rows.
  Lower is better. The difference of the two is the plain answer to "was the fair price closer
  than the market". Only rows where Kalshi's book is 10¢ wide or less are compared. Measured
  before the open on 30 November 2026, the hourly ladders past the next one stood about 10 bid,
  90 offered; the middle of a book like that is not a price, and set against it any fair price
  looks good.
- **Share of the gap.** Where the fair price and Kalshi's middle disagreed, how much of the
  disagreement the settlement gave to the fair price: Σ(fair − mid)(result − mid) over
  Σ(fair − mid)². 1 means the settlements sided fully with the fair price, 0 means Kalshi's
  price was right and the gap was noise.
- **Calibration.** In buckets of the fair price, how often the contracts paid, beside the mean
  fair price and Kalshi's mean middle.
- **The list.** Every contract the page listed outside its band, taken once at the listed
  price when it was first listed (again only after a stored reading that did not list it), held
  to the settlement, after Kalshi's taker fee: cents a contract and how often it made money.
  Paper only, and it assumes the listed price was still there.

All of it is also given by market, by the kind of ladder, by the time left to the close and by
the day the ladder settled.

**How sure.** The rows of a ladder share one settlement and readings five minutes apart are
nearly the same reading, so every error is worked out over ladders, not rows. Ladders that
settle the same day still lean on the same market move, so the true error is wider than the
one shown. Under 30 ladders the page gives the figures and says they are a count, not a
result. After that it reads the share of the gap only as far as two errors allow.

**Limits.** Lines stored before 30 November 2026 do not say what was graded; for those it is
worked out from the ages on the line, and the page says how many. Lines are five minutes apart,
so a contract listed and gone between two of them is not in the list. The list is one contract
a trade at the listed price: it is not a count of fills. Fills need a trader's own record.

### The cash index against Kalshi's hourlies: measured, and closed as an opportunity

A separate question from the fair price above: does a plain reading of the cash index, with no
options in it, lead Kalshi's hourly book on the S&P 500 (`KXINXU`) and the Nasdaq 100
(`KXNASDAQ100U`)? It was first seen on the Nasdaq hourlies on 4 November to 2 December 2026
(20 days, one-minute index bars), and tested on 2 December on every day the public data
reaches: 5 October to 2 December 2026, 42 trading days, 22 of them not looked at before. The
model is a normal around the cash index at the last hour's realized movement. The index is
Yahoo's public five-minute bars, so each reading is up to five minutes old (one-minute bars
are served for about 29 days only). Kalshi's side is its public one-minute book and its public
trades. Results are after Kalshi's taker fee, 0.07 x P x (1 - P), held to settlement, with
errors across trading days. Nothing here was a live trade.

**Against the quoted book, one contract a reading.** Taking Kalshi's quote when the model
stood 3 cents or more beyond it:

| | Readings | After the fee | t |
|---|---|---|---|
| Nasdaq, all 42 days | 228,314 | +4.02 cents | +2.5 |
| Nasdaq, the 22 days not tested before | 113,010 | +4.06 cents | +1.7 |
| Nasdaq, the 20 days it was found on | 115,304 | +3.99 cents | +1.9 |
| Nasdaq, the less likely side only | 169,477 | +8.71 cents | +4.2 |
| Nasdaq, the likelier side only | 58,837 | -9.49 cents | -5.9 |
| Nasdaq, index reading 10 to 15 minutes old | 305,643 | +1.30 cents | +1.8 |
| S&P, all 42 days | 272,520 | +0.39 cents | -0.0 |

So on the Nasdaq the quoted book does trail the index, the result held on days it was not
found on, and it is all on the less likely side (buying the side priced under 50). On the S&P
there is nothing: Kalshi's own middle price forecast the settlement better than the model did
(squared error 0.1666 against 0.1699), where on the Nasdaq the model was slightly ahead (0.2168
against Kalshi's 0.2181).

**Against the trades that happened.** The quoted book is one contract deep in this test. What
the takers who traded on the model's side by 3 cents or more were paid, on Kalshi's own tape:

| Nasdaq, 42 days | Trades | Contracts | Result after fees | A contract |
|---|---|---|---|---|
| Every taker (the control) | 75,537 | 31,757,860 | -$65,987 | -0.21 cents |
| On the model's side by 3 cents or more | 17,121 | 12,381,837 | -$412,762 (fees $182,713) | -3.33 cents |
| of which trades of 10,000 contracts and over | 270 | 10,413,208 | -$372,513 | -3.58 cents |
| of which trades of under 100 contracts | 14,280 | 161,358 | -$3,129 | -1.94 cents |
| Against the model by 3 cents or more | 43,523 | 12,943,938 | +$453,725 | +3.51 cents |

Counted one contract a trade, the same trades on their less likely side made 7.67 cents (t
+2.7 across days) and on their likelier side lost 6.56 (t -3.6). On the S&P, takers on the
model's side by 3 cents or more made 1.35 cents a contract (t +0.8), and one contract a trade
lost 1.38 (t -2.1).

**Verdict.** Closed as an opportunity at real size. The lead is measured and real on the
Nasdaq at one contract on the less likely side, and the money that actually traded on the
model's side lost: the size is not there at the quoted price, and the large trades on that
side paid for it. No money goes to it and no page or feed carries it. What would reopen it:
fills of our own at small size on the less likely side that hold up across 20 trading days or
more, against a live index and not a bar five minutes old. The test was a one-off run on
public data and its script is not in the repository; these figures are its record.

## Settings

| Setting | Default | What it does |
|---|---|---|
| `BTC_CURVE_INDEXES` | on | `off` or `0` runs the service without the page |
| `MACRO_OPTIONS_TRADIER_TOKEN` | unset | Tradier token for option quotes. Set it in the dashboard, never in git |
| `MACRO_OPTIONS_TRADIER_BASE` | `https://sandbox.tradier.com/v1` | The production base gives live quotes on an account that has them |
| `MACRO_OPTIONS_FEED_URL` / `MACRO_OPTIONS_FEED_FILE` | unset | Option quotes in the format above |
| `MACRO_INTERVAL_SEC` | 60 | Seconds between readings (20 at the least) |
| `MACRO_OPTIONS_EVERY_SEC` | 300 | Seconds between reads of the option source |
| `MACRO_OPTIONS_MAX_AGE_HOURS` | 96 | Option quotes older than this give no fair price |
| `MACRO_MAX_PRICE_AGE_SEC` | 1800 | A market price older than this is shown and not graded against |
| `MACRO_MAX_OPTION_AGE_SEC` | 2700 | In New York trading hours, option quotes older than this are shown and not graded against (300 at the least) |
| `MACRO_CLOCK` | measured | `flat` counts time on the one flat clock used before 30 November 2026 instead of each market's measured day |
| `MACRO_LAUNCH_URL` | unset | The engine address the page's Launch starts with. The reader can change it on the page |
| `MACRO_LAUNCH_MODE` | `send` | `send` posts the contract to the engine; `open` opens the reader's page with it in the address |
| `MACRO_MIN_PAST_BAND_CENTS` | 0.5 | How far outside the band, after the fee, a price must be to be listed |
| `MACRO_FOCUS_MIN_DOLLARS` | 25 | On the short page, what a price outside its band must be worth at the size there, after the fee, to be marked. A placeholder until a firm gives its own |
| `MACRO_STORE_EVERY_SEC` | 300 | Seconds between stored ladder lines |
| `MACRO_DATA_DIR`, `MACRO_RETAIN_DAYS`, `MACRO_DISK_BUDGET_MB` | under the curve data dir | Where the record sits and how long it is kept |
| `MACRO_PRICES_BASE` | Yahoo's chart host | Another host answering the same price question |
| `MACRO_SHEET_CONTRACTS`, `MACRO_SHEET_ROWS`, `MACRO_SHEET_PER_LADDER` | 10, 10, 3 | What the sheet holds when the caller does not say: contracts (1 to 40), entries in each table (3 to 81), contracts from one ladder at the most |
| `MACRO_SHEET_MARKETS`, `MACRO_SHEET_KINDS` | every one | What the sheet ranks among when the caller does not say: markets (`sp500`, `nasdaq100`, `gold`, `oil`) and kinds (`fifteen`, `hourly`, `daily`, `weekly`, `monthly`, `yearly`), with commas between |
| `MACRO_SHEET_WITHIN_MIN` | 60 | The sheet ranks contracts within this many minutes of settling when the caller does not say; `any` for no limit. With none of the three sheet settings given the sheet is pointed at the S&P 500 and Nasdaq 100 contracts that settle in 15 minutes or on the hour |
| `MACRO_MINUTE_SWING` | on | `off` prices every contract off the option swing, as before 9 December 2026 |
| `KALSHI_API_KEY_ID`, `KALSHI_PRIVATE_KEY_PEM` | unset | A Kalshi key for the order book stream. A read-only key is enough. Set them in the dashboard, never in git. Unset, there is no stream |
| `MACRO_STREAM` | on with a key | `off` keeps the stream off with a key set |
| `MACRO_STREAM_ROWS`, `MACRO_STREAM_PRICE_EVERY_SEC` | 6, 10 | Contracts followed each side of the money on a ladder; seconds between index prices written beside the books (0 for none) |
| `MACRO_STREAM_RETAIN_DAYS`, `MACRO_STREAM_MAX_MB_A_DAY` | 30, 100 | How long the stream's files are kept, and the most written in one UTC day |
| `MACRO_REPLAY_DAYS` | 15 | New York trading days the replay runs over (1 to 20) |
| `MACRO_KILL_RULES` | unset | A platform's own stop numbers, as JSON. See "Stop numbers". Unset, every one is blank |
| `CERIOUS_PAGE_KEY_EXPIRES` | unset | When the key of the pages under the Cerious name stops, as a time with its zone (`2026-11-30T21:00:00Z` or `2026-11-30T16:00:00-05:00`). See [btc-curve-report.md](btc-curve-report.md) |
| `CERIOUS_PAGE_VIEW` | unset (the short page) | What a reader under the Cerious name sees. Unset, or anything but `full`: the short page for the S&P 500 and the Nasdaq 100, and the other tabs lead to it. `full`: every tab and the long page. See "The short page" |
| `CERIOUS_FILLS_KEY` | unset | The key of `POST /cerious/fills`, the one address that takes anything in. Unset, that address does not exist. See [btc-curve-report.md](btc-curve-report.md) |

Load on the service: about fifteen Kalshi requests and ten price requests a minute, up to eight
order book reads when rows stand out, and one option read per market every five minutes.

## What it does not do

- It places no order and recommends none. Everything it reads is public market data, GET only.
- It does not count fees or margin on the futures side, the cost of crossing the futures
  spread, order-level fee rounding, or interest an account earns on its Kalshi balance. Size is
  the size at the best price only.
- It has not been watched through a New York session yet: it was built over a weekend with
  every market shut, so the grading against live prices is tested on made-up books and not yet
  seen live.
- The allowances in the band (settlement source, swing, age of the option quotes), the limits
  on option life, the clean score's weights and its floor of 40 are judgment figures. The
  stored record is what will say whether they are too wide or too narrow.
- The steep part of the Nasdaq 100 swing curve sat exactly at the forward on 29 November 2026
  (the swing fell about 12 hundredths of a point for each 10 index points there, against 7 a
  little below and 3 a little above). That could be the market's own lean or a mark left where
  puts hand over to calls. It cannot be told from stored rows; it needs the option quotes of a
  live session.
- A futures price is checked against the session's own low, high and last close, which catches
  the last close given as a trade. A price that is stale in some other way, with figures that
  agree with each other, is taken at its word. A desk's own feed removes the question.
- Room to quote counts no maker fee and is not a measure of what a resting order earns.
- Who has opened the page is not counted. One key shared by several readers cannot tell them
  apart; a key for each reader, with a count of its use, is what a charge per use would need.
- It does not compare Kalshi against itself (a bracket ladder against the threshold ladder for
  the same settlement time). That needs no option quotes and is a possible next step.

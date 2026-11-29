# Kalshi against futures and options: S&P 500, Nasdaq 100, gold, oil

A read-only page on the BTC curve service. For each of Kalshi's contracts on the S&P 500, the
Nasdaq 100, gold and WTI oil it shows the Kalshi price and the size at that price, a fair price
worked out from the futures price and from option quotes at each level, the gap after Kalshi's
fee, and the futures position that offsets the contract. It keeps a record from the first
reading.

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
| `/indexes/api/report` | `BTC_CURVE_TOKEN` | The whole reading: every ladder, every row |
| `/indexes/api/outside` | `BTC_CURVE_TOKEN` | The rows outside their fair band after the fee |
| `/indexes/api/row?ticker=` | `BTC_CURVE_TOKEN` | One contract: Kalshi price and size, fair price and band, the offset |
| `/indexes/api/episodes` | `BTC_CURVE_TOKEN` | Every run outside the band that has ended, and the ones still going |
| `/cerious/indexes` | `CERIOUS_PAGE_KEY` | The same page under the Cerious name, with no setting names |
| `/cerious/indexes/api/outside`, `/cerious/indexes/api/row?ticker=` | `CERIOUS_PAGE_KEY` | The two calls an engine may make; the rest of the API is not opened to the brand's key |

`/healthz` carries an `indexes` line: ladders per market, whether each price and each option
read answered, rows outside the band, and the data folder. `BTC_CURVE_INDEXES=off` runs the
service without the page.

The row call's answer has `type: "atticus.kalshi_fair"` and `version: 1`. Fields are only ever
added.

## What the contracts settle on

Read from each contract's own rule on Kalshi on 29 November 2026.

| Market | Kalshi series | Settles on | Price read here | Offset |
|---|---|---|---|---|
| S&P 500 | `KXINXY` (year end), `KXINX` (4 PM), `KXINXU` (hourly) | The index value at the stated time. Not a futures price | The index while New York is open; out of hours the near E-mini future, worked back to the settlement time by the financing between two futures months | Micro E-mini, $5 a point |
| Nasdaq 100 | `KXNASDAQ100Y`, `KXNASDAQ100`, `KXNASDAQ100U` | The index value at the stated time | The same, with the Nasdaq future | Micro E-mini Nasdaq, $2 a point |
| Gold | `KXGOLDMON`, `KXGOLDW`, `KXGOLDD`, `KXGOLDH` | Pyth's 1-ounce gold index at the stated time | The active COMEX gold future stands in for it | Micro gold, $10 for each $1 |
| WTI oil | `KXWTI`, `KXWTIW` | The settlement price of ICE's WTI future for the month the contract names | The same month on NYMEX stands in for it | Micro WTI, $100 for each $1 |

Where the price read is not the settlement source itself, the fair band carries an allowance
for the difference: 0.03% of the price for the indexes, 0.1% for gold, 0.05% for oil. Those are
set by judgment, not measured.

## Sources

**Kalshi.** Its public listing, one request per series, GET only. The listing is served up to
15 seconds old, so the largest rows outside the band have their live order book read before
they are listed, and each row says which read it is.

**Market prices.** Yahoo Finance's public chart data, read under this program's own name: the
indexes as they print in New York hours, futures delayed about ten minutes. Each read carries
the time the price printed. It is a free source for a private first look and is not licensed
to pass on. A desk's own feed replaces it by answering the same question, a price and the time
it printed (`MACRO_PRICES_BASE` points the reader elsewhere).

**Option quotes.** No free source answers a program: Cboe's delayed quote files answer a
browser only, and CME's site forbids scripts. The service does not pose as a browser. So option
quotes come from one of two settings, and without either the page shows Kalshi's ladders and
the market prices and no fair price:

- `MACRO_OPTIONS_TRADIER_TOKEN`: a Tradier API token. With the default
  `MACRO_OPTIONS_TRADIER_BASE` (`https://sandbox.tradier.com/v1`) the quotes are delayed 15
  minutes. The reader is written to Tradier's published format and tested against answers in
  that format. **It has not been run against a live token.**
- `MACRO_OPTIONS_FEED_URL` (https) or `MACRO_OPTIONS_FEED_FILE`: quotes in a plain format a
  desk can produce from its own feed:

```json
{ "source": "who the quotes come from",
  "chains": [ { "symbol": "SPX", "expiry": "2026-12-31T21:00:00Z", "asOf": "2026-11-30T15:00:00Z",
                "rows": [[7400, "C", 151.2, 152.0], [7400, "P", 228.1, 229.3]] } ] }
```

Underlyings asked for: `SPX`, `NDX`, `GLD` (gold) and `USO` (oil). Gold and oil take their swing
from options on the funds, carried over by distance from the money; USO holds several months,
so it can run under the front month's own swing. Options on the futures themselves would be
better and need a paid feed.

## The model

**Fair price.** The chance the market finishes above a level is the slope of the call price
against the strike at that level, with the option swing at each strike, so the lean of the
option market is in it. A bracket is the chance of finishing above its bottom less the chance
of finishing above its top. The forward and the discount come from call minus put across the
strikes; the swing at each strike from the out-of-the-money side; the curve is smoothed across
strikes so noise between neighbours does not reach the slope. One swing figure for a whole
market is not used: it misprices levels away from the money by several cents.

Checked by hand on the S&P 500 options of 27 November 2026 for the year-end ladder: forward
7,321.24, swing at the money 19.28%, brackets from 6,400 to 8,200 at 2.7, 4.3, 7.2, 11.2, 17.1,
24.7, 20.0, 6.9 and 1.2 cents, and the whole ladder summing to 100.00.

**Time.** Markets do not move evenly through the week. Time left is counted on a market clock:
an hour of the New York session counts 8, an hour of electronic trading outside it 1, an hour
with the futures shut 0.1. The clock does not know holidays. The swing is taken from the option
expiry whose life is nearest the contract's own, up to four times longer or shorter; past that
no fair price is given.

**Fair band.** A Kalshi price is only listed when it is outside the whole band after the fee.
The band is the fair price worked out again with:

- the market price moved down and up by one standard move over the age of its print, plus the
  allowance for the settlement source;
- the swing 3% lower and higher, plus 10% for each doubling between the life of the options
  read and the contract's own (judgment figures, to be checked against the record);
- the cost of money: a buyer pays now for a dollar at settlement and a seller ties up the rest
  of the dollar until then, at the rate the option prices imply. Nothing for a contract
  settling this week, several cents for one settling next year.

**Not graded.** A ladder is shown with its fair prices and not graded when its market price is
older than 30 minutes (`MACRO_MAX_PRICE_AGE_SEC`), which covers nights with no print, weekends
and holidays, or when it is within five minutes of settling. A level past the last option
strike that carries a two-sided quote gets no fair price.

**Offset.** How much the fair price moves for one unit of the market, sized in micro futures for
1,000 contracts. It cancels the first move only: a yes-or-no contract's sensitivity changes
fast near its level and near its time.

**Fee.** Kalshi's taker fee, 7% × price × (1 − price), read per series.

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
| `MACRO_MIN_PAST_BAND_CENTS` | 0.5 | How far outside the band, after the fee, a price must be to be listed |
| `MACRO_STORE_EVERY_SEC` | 300 | Seconds between stored ladder lines |
| `MACRO_DATA_DIR`, `MACRO_RETAIN_DAYS`, `MACRO_DISK_BUDGET_MB` | under the curve data dir | Where the record sits and how long it is kept |
| `MACRO_PRICES_BASE` | Yahoo's chart host | Another host answering the same price question |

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
- The allowances in the band (settlement source, swing) are judgment figures. The stored record
  is what will say whether they are too wide or too narrow.
- It does not compare Kalshi against itself (a bracket ladder against the threshold ladder for
  the same settlement time). That needs no option quotes and is a possible next step.

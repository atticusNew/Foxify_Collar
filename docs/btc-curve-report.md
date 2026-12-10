# BTC curve report

A standalone, read-only page: Bitcoin strike ladders on the two CFTC-regulated event venues
(Kalshi, Polymarket US) side by side against the distribution the listed option market implies
(Deribit), with the settlement index (CF Benchmarks BRTI) as the hedge reference. It is the
"first pass" deliverable for a counterparty who wants to see the curve, the gaps, the cost of
latency and a static-versus-dynamic hedge comparison before any code or endpoint changes hands.

Service: `services/api/scripts/btcCurveReportService.ts` · modules: `services/api/src/btcCurve/**`
· tests: `services/api/tests/btcCurve.test.ts` · Render: `atticus-btc-curve` in
`render-event-demos.yaml` (region singapore, 3 GB disk).

## What the page shows

1. **The curve.** Year-end 2026 is the one tenor both venues list as the same contract today:
   28 buckets of $5,000 ("Bitcoin price at the end of 2026"), the same index (BRTI), the same
   instant (Jan 1 2027 05:00 UTC). The settlement statistic differs: Kalshi takes the simple
   average of the last 60 one-second prints, Polymarket US the 20% trimmed mean of the same 60
   (the venues' one-touch ladders both use the trimmed mean). Each bucket: Kalshi bid/ask
   (sub-penny), Polymarket US bid/ask (whole cents), the option-implied probability, Kalshi −
   Poly, each venue − model, and any executable cross net of both venues' taker fees with the
   dollars available at the resting depth. Two notes total it: the executable crosses summed at
   resting depth (the venue-to-venue arb, capped by the thinner book), and each venue's
   resting bids above option-implied value, summed at the venue's own bid depth after taker fee
   and a half-cent wing allowance (the options market as referee, not a hedge venue). The one-touch ladders ("how high / how low this
   year") follow with a model caveat. Polymarket-US-only ladders are listed after.
2. **The hourly ladder** (Kalshi KXBTCD, 120 strikes $100 apart) against the smile from the
   nearest Deribit expiry, with the vol each side is pricing the hour at: a lognormal
   (forward, σ) fit to the ladder's two-sided mids, the Deribit at-the-money mark IV, and the
   index's realised vol over the last hour from one-minute returns. On the first live evening
   the ladder fit at ~72% against ~45% listed and ~62% realised: the venue's makers charge a
   vol premium on the hour, which is what the "Kalshi − model" column shows and what a hedged
   writer collects in §5. "The hourly ladder" is the KXBTCD event closing within 90 minutes;
   the series also lists tomorrow's 5 PM ET contract a day ahead and that one is never used as
   the hourly. Polymarket US lists the same intraday families in production (series
   `btc-strike-hourly`, strikes $100 apart, no 5 PM ET hour; `btc-strike-daily`, 5 PM ET, $250
   apart, none on Fridays; `btc-strike-weekly`, Friday 5 PM ET; and `btc-range-*` twins), all
   settling on BRTI, so the hourly and daily tables carry a Polymarket US column whenever its
   ladder shares the Kalshi close. Until Nov 9 2026 the reader read only the first 200 series
   and missed these (they sit on the second page) and did not parse the production
   `ASSET_PRICE_MARKET_TYPE_ABOVE_BELOW` label; both fixed. Polymarket-US-only ladders (the
   range twins, the weekly) show their two-sided strikes under §1.
3. **Gaps over time.** Per bucket, Kalshi mid − Poly mid across the history window (sparkline,
   mean |gap|, max, last). Persistent gaps are quoting differences; flicker is latency. The four
   numbers count every point in the window. The drawing is 160 px wide, so past 240 points it
   keeps each run of points as its lowest and its highest (`seriesEvery` in the data says how
   long a run is); a one-minute spike is still drawn.
4. **What being late costs.** |Δ BRTI| over 1/5/15/60 s from one-second prints over the last
   hour (median, p90, worst), priced on a $1 at-the-money digital of the hourly and the year-end
   tenor via the option-implied digital delta.
5. **Static vs dynamic hedge.** For every hourly ladder seen with 20 minutes to 2 hours left,
   one $1 ATM digital is sold at the venue mid and carried to settlement two ways from the same
   snapshots: a listed call spread bought at the offer and sold back at the bid on the first
   snapshot after the close, and an option-implied delta in spot rebalanced each snapshot at
   2 bps with no cap near the close. Settlement is the simple BRTI 60-second average Kalshi uses.
   In-flight events with a longer horizon (from before the 90-minute rule) are dropped on load.
1b. **Bucket boundaries in vol.** Under §1: each venue's range mids summed above each $5,000 line,
   normalised by the venue's own sum of mids, inverted to vol on the venue's own 50% point (so level
   and shape are kept apart), with a band from the same sum over bids and asks, Deribit's vol at the
   line, listed-vs-band, skew per source, raw tail mass per source (no normalisation), and flags
   for tails fatter than any lognormal and for lines where 0¢-bid buckets dominate a venue's raw
   sum. A 0¢-bid bucket is read as zero mass.
5b. **Strike by strike, in vol.** Under §2: each venue's bid and ask on the hourly and the 5 PM ET
   daily ladder inverted to the vol that reproduces it as a digital on the ladder's own 50¢ centre,
   beside Deribit's vol at that strike; listed-vs-band, skew (below minus above centre) for both,
   and each mid's residual against a one-vol fit. One table per venue quoting the ladder (Kalshi
   today; Polymarket US when its short-dated ladders leave preprod). Strikes within a quarter of a
   standard deviation of the centre are blank (no vega).
6. **Lock in on the daily ladder.** Holder-side terms (floor, cap, credit, upside given up) per
   strike of Kalshi's 5 PM ET daily contract (KXBTCD, 80 strikes $250 apart; the hourly is used
   only when no daily is listed), priced leg-for-leg off OKX option books with the same pricer as
   the public BTC demo. Writer economics (take, legs cost) are omitted unless
   `BTC_CURVE_SHOW_TAKE=1`.

## Data

| Source | Endpoint | Used for |
| --- | --- | --- |
| Kalshi public API | `/markets?series_ticker=` (KXBTCY, KXBTCMAXY, KXBTCMINY, KXBTCD), `/markets/{t}/orderbook`, `/series/{t}` | ladders, depth, fee multiplier |
| Polymarket US Retail API (no key) | `/v1/series`, `/v1/events?seriesId=`, `/v1/markets/{slug}/book`, `/v1/asset-prices/history` | ladders (typed `assetPriceTerms`), depth, `feeCoefficient`, BRTI 1-second candles |
| Deribit public | `/public/get_book_summary_by_currency?currency=BTC&kind=option`, `/public/get_index_price` | smile per expiry, spot fallback |
| OKX public | instruments, `/market/books` | hedge legs for §6 |

Fee formula on both venues: `Θ · C · p · (1 − p)` with the market's own coefficient (Kalshi
`round up(M × 0.07 × C × P × (1−P))`, KXBTCY has `fee_multiplier 0`, KXBTCD and the touch
series 1; Polymarket US publishes `feeCoefficient` per market, 0.095 on the year-end ladders
today, which is its Tier 1 taker rate; Tier 4 is 0.0695 and rounding is to the nearest cent).
The page shows per-contract fees unrounded and says so.

Bucket keys normalise thresholds to the inclusive side so "strictly above 149,999.99" (Kalshi)
and "at or above 150,000" (Polymarket US) are the same key, `above:150000`.

## Model

Smile per expiry from the out-of-the-money side's mark IV, linear in log-moneyness, flat wings;
Black-76, zero rate. The forward is the expiry's own (Deribit `underlying_price`, which carries the
term basis; shown as a strip above §1) for buckets settling more than a day out, and the BRTI
reading itself for buckets settling within a day: the carry is under a basis point there, the
contract settles on BRTI, and the option forward is read seconds apart from the index and wanders
±5 bps around it cycle to cycle, which near an hourly close is several points of probability at
the money. The replay's delta uses the same spot it marks P&L in. `P(S_T > K) = −∂C/∂K` numerically so the skew is
in the digital; a range is the difference of two. The difference step is capped at a fifth of
one standard deviation of the terminal move, so minutes before an hourly close (when the digital
is nearly a step) the quotient does not smear it; without the cap a $101-in-the-money digital
with four minutes left read 71% instead of 76%. Touch probabilities use the reflection
principle with the smile's IV at the barrier. The year-end option expiry (Dec 25 08:00 UTC) is
six days before the venue settlement; the smile's IV is kept and the bucket's own time to
settlement is used.

## Storage and ops

One JSONL file per UTC day in `BTC_CURVE_DATA_DIR` (`snapshots-YYYY-MM-DD.jsonl`, options and
quotes as tuples), `replay-state.json` for in-flight hedge replays, `replays.jsonl` for settled
ones, `collecting-since.txt`. The in-memory history window is 72 hours of compact mids.

**Memory.** The service runs in 512 MB and a day of snapshots is over 200 MB raw, so three rules
hold, each with a test in `tests/btcBootMemory.test.ts`:

- A day file is only ever read as a stream, a line at a time. On start the service answers
  `/healthz` at once, reloads the window (about a minute on the starter plan), then starts its
  cycles. `/healthz` says `reload: "in progress"` until then, and `memoryMb` at any time.
- The history holds one block of numbers per ladder, not an object per bucket, and lets go of a
  ladder's rows one hour after the ladder settles. No view can ask for a settled ladder. The
  day files keep everything.
- The gap series the page and `/api/report` build are bounded (rule 3 above).

Measured 11 November 2026 on three gzipped days plus today of real snapshots (about 216 KB a
line, 3,651 points), inside a 512 MB, half-CPU limit: before, the process was killed during the
reload every time, and with no limit the history alone took 368 MB of a 259 MB heap allowance.
After: reload in 54 s, 210 MB at rest, 259 MB at the peak with the page opened five times.

**Every day is kept.** Nothing is deleted unless `BTC_CURVE_RETAIN_DAYS` is set to a whole number
of days; then day files older than that go, hourly. A window of N days keeps the current day and
the N whole days before it, so no line younger than N days is deleted (before 11 November 2026
it kept N minus 1 whole days). Unset, empty, `0`, `all` and `none` keep
everything. A value that cannot be read (`abc`, `-3`, `2.5`) also keeps everything, and `/healthz`
and the start-up log line say so. The pairs files under `pairs/` follow the same setting unless
`BTC_PAIRS_RETAIN_DAYS` is set.

**Closed days are gzipped.** One hour after a UTC day ends its file is compressed to
`snapshots-YYYY-MM-DD.jsonl.gz`, one file per hourly pass, off the collecting cycle. The copy is
written to a temp name, read back and compared with the original (bytes, line count, sha256)
before it is renamed and the original removed. A pass that fails leaves the original and tries
again an hour later. The boot reload reads both forms; when both exist for a day it reads the
`.jsonl`. The current UTC day is never compressed.

**Size, measured 11 November 2026** on the real service: one snapshot is about 215 KB raw and
31 KB gzipped; at one a minute that is about 310 MB a day raw and 45 MB a day gzipped. One pairs
cycle is about 3.9 KB raw; at one every 10 seconds that is about 34 MB a day raw and 2 MB
gzipped. Together: about 345 MB a day raw, 47 MB gzipped. A 3 GB disk would be full in under 9
days without the gzip step; with it, it holds the current day raw plus about 55 closed days. A
year is about 17 GB. A day-sized snapshot file (312 MB) took about 6 seconds to compress and
verify, with the event loop never held more than 7 ms; a day-sized pairs file (34 MB) took
about 0.3 seconds.

**The disk guard.** `/healthz` carries a `data` block: `bytes` under the data dir, `dayFiles`
(`plain`, `gz`), `oldestDay`, `newestDay`, `retention` (`all` or `N days`), `recording`, and
`compression` (days still waiting, the last one done). With `BTC_CURVE_DISK_BUDGET_MB` set it adds
`budget` (`mb`, `usedPct`) and, past 80%, `warning` in plain words. The budget never deletes
anything: raise the disk or set a window. If a write fails (a full disk) the cycle goes on, the
page keeps serving from memory, and `data.recording` is `false` with `data.notRecording` saying
what failed and why; `data.writesLost` keeps the count after writing resumes. A write that failed
part way leaves a fragment at the end of the day file; the next line is started on a line of its
own, so the fragment is one unreadable line and the line after it is whole. The since marker
(`collecting-since.txt`) is written again each cycle until it lands. A full disk also stops the
gzip of a closed day, because the compressed copy needs room before the original can go:
`data.compression.lastError` says so every pass, and it resumes on the first pass with room.
Nothing frees that room by itself; raise the disk or set a window.

Endpoints: `/` (page, auto-refresh), `/api/report` (the page's data), `/api/latest` (full
snapshot), `/api/replays`, `/healthz`. With `BTC_CURVE_TOKEN` set, everything but `/healthz`
needs `?k=<token>`. Without it, or with a token that was changed since, the report, `/pairs`,
`/sports` and `/scorecard` answer a short Atticus page ("Access link expired", with the contact address) and their
JSON paths the same sentence in JSON, both with status 401 and nothing of the data
(`src/btcCurve/accessPage.ts`). Every other path stays a plain 404.

Local run:

```
cd services/api
BTC_CURVE_PORT=8860 BTC_CURVE_DATA_DIR=/tmp/btc-curve npx tsx scripts/btcCurveReportService.ts
```

**Two more pages in this process.** `/pairs` is the BTC pairs page (`docs/btc-pairs.md`;
`BTC_CURVE_PAIRS=0` turns it off) and `/sports` is the sports venues page
(`docs/sports-venues-report.md`; `BTC_CURVE_SPORTS=off` turns it off). Both sit behind the same
`?k=<token>`, each page links to the other two with the key, and `/healthz` carries a `pairs`
and a `sports` block. The sports part runs behind a boundary: if it cannot start or a sports
request fails, `sports.mountError` on `/healthz` says so and the curve and pairs pages are not
affected. It reloads after the curve's own reload, never beside it.

**The edge scorecard.** `/scorecard` puts the two replays this service can run on one page
(`src/btcCurve/scorecard.ts`, `scorecardHtml.ts`): the BTC pairs replay over the stored cycles
(`docs/btc-pairs.md`, "The replay") and the sports crossings replay over the stored snapshots
(`docs/sports-venues-report.md`, "The crossings replay"). Each runs at its default rule over the
last 7 UTC days (`?days=` from 1 to 14), the pairs at lags of 0, 10, 30 and 60 seconds and the
crossings at 0, 60, 120 and 300, because the cycles are 10 seconds apart and the snapshots a
minute. For each path the page gives the signals and the hours of stored books they came from,
a rate a day once there is an hour or more, and per lag:

- the delay that was really replayed (the median and the longest, to the first stored reading
  at or after the delay asked for), because the books are stored at intervals and the delay
  asked for is only the least;
- how many were still there, gone and not known, with the not known as a share of the signals
  beside the share still there of those known, because a high share over few known outcomes
  says little;
- dollars at the fixed size, and the same orders sent anyway.

The sums at the whole size on the book are not in the table. They are one sentence under it
that calls them a ceiling: that size was seen at one instant, a first order moves the price
for the rest, and one large trade can be most of the sum.

Under each table the same signals are cut by what a trader can know when a signal fires, at one
delay (10 seconds for the pairs, a minute for the crossings). The pairs: by contract, by the age
of the older of the two reads, by which venue's read was the older, and by the time left to the
close. The crossings: before the start against in play, and by the two venues of the pair,
with one line adding up every pair with a Kalshi leg and one adding up every pair with no
Novig leg.

Below the replays it gives the index, gold and oil fair prices graded against Kalshi's
settlements (`docs/index-ladders.md`, "Graded against the settlements"), the sports board's own
tally of how often a venue other than Kalshi had the cheapest price for one side (one order,
so no delay is replayed), and a list of the paths that have no replay behind them, which carry
no figure. Nothing on it is an estimate: a path that cannot be read is named with the reason
and no number.

It is paper only. It reads the day files, loads no credential and sends no order. The one
thing it asks of a venue is Kalshi's public result for each index ladder that has settled,
once, kept in `settled.jsonl` beside the index day files. The card is built off the request:
the first view starts the read and gets a page that says how far it is and reloads itself, the
card is kept 15 minutes, and a later view is served the kept card while a new one is read. One
read runs at a time, and a read that fails is not started again for a minute. `/api/scorecard`
is the same as JSON: 200 with the card, 202 while it is being read, 400 for days it cannot
read. It opens under `BTC_CURVE_TOKEN` only: no reader's key and no brand key opens it, and the
pages under another firm's name do not link to it. `BTC_CURVE_SCORECARD=off` (or `0`) turns it
off; it is also off when `/pairs`, `/sports` and `/indexes` all are. `/healthz` says
`scorecard: "on"` or `"off"`.

Memory with all three, measured 11 November 2026 in a 512 MB, half CPU group (full curve window
of 3,518 points, 24 hours of sports snapshots for 43 games reloaded from three gzipped days plus
today, all loops polling, every page and JSON route opened in 15 rounds): 305 MB at the peak,
about 250 MB at rest, nothing killed. A second run that also gzipped a closed curve day and a
closed sports day right after the reload peaked at 321 MB, 45 MB of it file cache. The sports
page holds 24 hours of history here (`SPORTS_VENUES_WINDOW_HOURS`); with 72 the first run
peaked at 394 MB. Those runs were before ProphetX was added to the sports page; it adds one
history cell per game it lists per snapshot (18 of 43 games on 11 November), a few MB over 24
hours by size, not measured in the 512 MB group. Crypto.com, added after it, lists every game on
the board: one more cell per game per snapshot, about 10 MB over 24 hours by size, and a list of
each league's games kept between cycles (under 1 MB); also not measured in the 512 MB group.

Disk with all three: the sports snapshots add about 85 MB a day raw and 13 MB gzipped at 43 games
with ProphetX on 18 of them and Crypto.com on all 43 (a snapshot measured at 59 KB, 30% more than
before Crypto.com), on top of about 345 MB raw and 47 MB gzipped for the curve and pairs. The
3 GB disk holds the current day raw plus about 42 closed days, against about 55 without sports.

## Under another firm's name

The pairs page, this page, the sports board and the index, gold and oil page can be shown under another firm's name, in its
colours with its mark, on this same service: no second service, no second reader of the venues,
nothing computed twice. The first is Cerious Systems, at `/cerious`.

| Address | What it is |
|---|---|
| `/cerious` | A short overview drawn from the three reports: one row per BTC tenor at the strike whose two sides cost least across the two books, the venues against listed options, and the same game priced on every venue |
| `/cerious/pairs` | The BTC pairs page, with Launch. Of the pairs API only the two calls the page itself makes are answered (`/fragment`, `/api/pair`) |
| `/cerious/curve` | This page without §6 (Lock in on the ladder) |
| `/cerious/sports` | The sports board without §5 (a holder on each venue), the replay or the lock |
| `/cerious/indexes` | Kalshi's S&P 500, Nasdaq 100, gold and oil contracts against futures and options ([index-ladders.md](index-ladders.md)), laid out like the pairs page with the cleanest contract marked and one Launch per ladder, with two calls for an engine (`/api/outside`, `/api/row`) |

| `/cerious/feed`, `/cerious/feed/indexes...`, `/cerious/feed/pairs` | What the firm's own platform reads, as JSON, with the key in a header and not in the address ([index-ladders.md](index-ladders.md), "The feed for a partner's platform") |
| `/cerious/fills` | The firm's own fills, sent after the fact, under a key of their own (`CERIOUS_FILLS_KEY`) |

### The focused view

As deployed, a reader under the firm's name sees one page: `/cerious/indexes`, cut down to the
S&P 500 and the Nasdaq 100 and to the contracts that settle on the hour or in 15 minutes
([index-ladders.md](index-ladders.md), "The short page"). The overview and the three other tabs
(`/cerious`, `/cerious/pairs`, `/cerious/curve`, `/cerious/sports`) answer with a redirect to
it, keeping the key and `embed=1`, and the shell carries that one tab. The feed, the fills, the
manual, the rule sheets and the grade are the same in both views.

| `CERIOUS_PAGE_VIEW` | What the pages show |
|---|---|
| unset, or anything but `full` | The focused view |
| `full` | Every tab in the table above, and the long index page |

The setting is read when the service starts, so changing it is one redeploy. `/healthz` says
which is on as `brandView` (`focus` or `full`). A service running without the index part has
no page to focus on, so there the view is the full one whatever the setting says.

Every page needs `?k=<CERIOUS_PAGE_KEY>`. The key follows the rules of the pages made for one
reader: 16 characters or more, equal to no other key of this service, and it opens nothing else;
`BTC_CURVE_TOKEN` does not open `/cerious`. Unset, the addresses read like ones that do not
exist, and `/healthz` says `brandPage: "off: its key is not set"` (it names no firm, since it
needs no key).

The key can be given an end: `CERIOUS_PAGE_KEY_EXPIRES`, a time with its zone
(`2026-11-30T21:00:00Z`, or `2026-11-30T16:00:00-05:00` for 4 PM in New York in winter). It
can only take away. From that time the right key gets status 410 and one line, "This link has
expired", on every address under `/cerious`, with no name, mark or market data on it; a wrong
key still gets the plain 404, so the end tells a stranger nothing. A page left open reloads
itself to that line at its next refresh. A time that cannot be read (no zone, no time, words)
turns the pages off and `/healthz` says so: a mistyped end is never a link with no end.
`/healthz` reads `on until <time>` before the end and `off: its key expired <time>` after.
The setting is read when the service starts, so adding or changing it is one redeploy; the end
itself needs none. Checked on a local run on 29 November 2026: a page open in a browser across
the end turned to the expired line within one refresh, with no restart.

`&embed=1` gives the page for a frame inside the firm's own product: the bar with the mark is
left out, the tabs and the credit stay, and the tabs carry `embed=1` with them. The
service sends no header that forbids framing on these addresses. The key is in the frame's
address, so everyone who uses that product can read it: it should be treated as shared with
them, and changed in the dashboard to cut the address off.

**The feed and the fills** (`src/btcCurve/brandFeed.ts`). A page a person opens has no way to
carry a key but its address. A program has, so the feed takes the same key in a header
(`Authorization: Bearer <key>` or `x-api-key: <key>`) and refuses it in the address, in words,
so a program that puts it there is told what to change. It leaves out what the pages leave out
(Lock in, the replays, the scorecard, anything made for another reader) and every input to a
fair price.

`POST /cerious/fills` is the only address on this service that takes anything in, so it is
narrow on purpose. It has a key of its own, `CERIOUS_FILLS_KEY`, which opens that one address
and nothing else; the brand's key does not open it; it may equal no other key of the service;
unset, the address does not exist. The body is `{"fills":[...]}`, each fill
`{ id, ticker, side: "buy"|"sell", contract: "yes"|"no" (yes when left out), priceCents, qty,
at, feeCents (optional), quoteAt (optional: the reading or the table the order was priced
from) }`. Every field is checked and nothing else in the body is kept. An `id` seen before is
counted and not written twice, also across a restart (the ids of the last three days are read
back), so a sender that is unsure may send again. Limits: 64 KB a body, 200 fills a call, 120
calls a minute. The answer says what became of every fill: `accepted`, `duplicates`, and
`rejected` with the place in the list and the reason. `GET /cerious/fills` under the same key
gives the count accepted today. Each fill is one line in `partner/fills-<day>.jsonl` under the
data folder, kept by the same rules as the other day files. `GET /api/partner-fills?day=` under
`BTC_CURVE_TOKEN` reads a day back. `/healthz` carries the counts under `partner`.

This service never holds a key to the firm's trading account and places no order. The fills
are a record sent after the fact, so that what was shown can be set against what was filled.
Scoring them against the fair price at `quoteAt` and against settlement is not built yet.

What is under the firm's name is the shell only (`src/btcCurve/brand.ts`): a stylesheet placed
after each page's own, the mark, the tabs, the credit and a foot. The credit is "Analytics by"
followed by the Atticus lockup (the word with the finch, the same inlined SVG the access page
carries) beside the tabs, and the words "Analytics by Atticus" at the foot. It is not a
setting. The look is the stylesheet the firm sent on 23 November 2026 (its research desk), taken
by value: its ground, panels, three inks, hairlines, its blue, red, green and gold, Inter at
13px with tabular figures, small labels without capitals. The sheet itself is not loaded, and
neither are the font files it names on the firm's own host: Inter shows where the reader's
machine has it, Segoe UI or the system face where it does not. The mark is still the one read
off the firm's public site that day, inlined (`src/btcCurve/brandCeriousLogo.ts`), to be
replaced by the file the firm sends. So the page loads nothing from anywhere. A second firm is a
second entry beside `CERIOUS` and a second key.

## What it does not do

It does not trade, hold keys, or see an account. It does not read Polymarket US's authenticated
or institutional APIs. It does not use CME futures as the hedge reference: CME market data is
licensed, so spot BRTI is the hedge mark and Deribit's dated future stands in for the term basis.
On an hourly digital the delta notional is ~$50–150 per $1 of contract, so 5 bp of intra-hour
basis is 2–7¢ of zero-mean tracking error that §5 does not carry. The static spread is unwound at
the first snapshot after settlement (up to ~2½ minutes late); the delta is flattened at the
settlement value. Deribit's inverse (BTC-settled) premium is converted at spot each snapshot; the
dropped second-order term is well under a cent.

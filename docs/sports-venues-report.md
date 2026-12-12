# Sports venues report

A read-only page: the same game's winner market on the five US event venues a
CFTC-only trader can use (Kalshi, Polymarket US, Novig, ProphetX, Crypto.com) side by side, after each
venue's taker fee, for every NFL, NBA and NHL game within three days. It shows where the other side of a
position is cheapest and by how much, what the venues disagree on, what can be locked across
them in dollars, and how the gaps behave over time, pre-game and in play. Nothing on it is a
model. Every number is a venue's price, its published fee, or a difference of them.

Where it lives: `/sports` on the `atticus-btc-curve` Render service (same process, same key, no
second service; see "On the BTC curve service" below). Modules: `services/api/src/sportsVenues/**`
(`collector.ts` is the cycle and the routes) · tests: `services/api/tests/sportsVenues.test.ts`,
`sportsProphetX.test.ts`, `sportsCryptocom.test.ts`, `sportsHolder.test.ts`, `sportsMount.test.ts`, `sportsTapeReplay.test.ts`, `sportsProspectPage.test.ts` · `services/api/scripts/sportsVenuesReportService.ts` serves the same thing
on its own port for a local run. Reader's guide: `docs/sports-venues-study-guide.md`.

The Lock in material (the replay on Crypto.com's real trades, and the lock on a position you
name) is not under this page's key in production. It is served as a page made for one reader,
at its own address under its own key, and the full tables are under an internal key: "Pages
with a key of their own" below. Run on its own port, the
script still serves `/replay` and `/lock` beside the board.

## What the page shows

The strip: as of, games on the board, snapshots in the window. The key: Reference (what the venues
show on their own) and Engine (what reading every venue's book for the same game at once adds).
Six tiles computed from the data: games with a choice of venue; the tightest book by venue (games
tightest of games listed, so a venue that lists fewer games is not penalised or flattered); the
cheapest other side now (sides routed off Kalshi, mean saving per $1); the same over the window
(share of readings each venue was cheapest, in play split out); executable crosses after fees;
the venue furthest off the consensus.

**§1 The board** (Reference + Engine). One game, two rows. Per venue: bid / ask on that team's
"wins" contract, depth at the best level in $1 shares, and the fee as it applies now (Novig: "fee
3.0%" before tip-off and "fee 6.0%" in play since 1 December 2026; ProphetX: "fee 2% of winnings" on NFL and NBA, "fee 3.5%" on NHL; Crypto.com: "fee 2¢ a contract"). Consensus: each venue's two mids scaled to sum to 100, averaged over the
venues two-sided on the game. One gap column per venue: its scaled mid minus that mean. Last
column, for a holder of this side: the other side's all-in ask (ask plus fee) on every venue, the
cheapest named, the saving against Kalshi's own other side, and the depth at that level. The game
header carries each venue's both-sides cost over 100¢ (its spread plus fees), the tightest, and
the best cross when one exists.

**§2 Executable crosses, in dollars** (Engine). Buy the away side on venue X and the home side on
venue Y at all-in asks; when the two add to less than 100¢ the difference is locked whichever team
wins. Size is the smaller of the two best levels; dollars is edge × size. Over the window: in how
many snapshots a cross was open and the widest one.

**§3 The hedger's view of the venues** (Engine). Per venue: games listed and two-sided, mean
both-sides cost, games where it was the tightest, sides on which it quotes the other side, sides
on which it is the cheapest, the mean saving vs Kalshi's own when it is, and its mean distance
from the consensus. Kalshi is the reference (saving 0 by construction). Over the window: the share
of readings each venue was cheapest and the mean saving when it was not Kalshi, with the in-play
readings split out. A reading is one side of one game in one snapshot where two or more venues
quoted the other side. A coverage line states when a venue lists fewer games than the board.

**§4 Gaps over time** (Reference). Kalshi's mid minus each other venue's mid on the away side, per
game, every snapshot in the window (the home side is the mirror). Strip: mean |gap| per venue
pair, widest game, how many games sit 1¢ or more apart on average (persistent, so a quoting
difference rather than latency). The full table with sparklines is folded.

**§5 A holder on each venue** (Engine). Someone holds one side of a game on a venue and wants
out. One row per venue as the holder's venue, before the start and in play, with a by-league
fold: readings (sides with a bid, and how many more had none), the cost of selling on that
venue's own book against the consensus, its spread, how often its bid holds 100, 1,000 and 10,000
contracts, how often another venue's other side is cheaper and by how much, and how often a bid
better than its own book would still lock after every fee. Unlike §2 to §4 this is counted over
every snapshot since the count began, not only the window (`holder.ts`).

**Notes and limits** and the footer (sources, health per venue this cycle).

## Data

Kalshi (spine): `GET /markets?series_ticker=KX{NFL,NBA,NHL}GAME&status=open`, one market per team;
the ticker carries league, away and home codes and the ET game date (and a start time on NHL
tickers). A game is on the board when both teams' markets are open and the date is today or within
`SPORTS_VENUES_HORIZON_DAYS`. Depth from `GET /markets/{ticker}/orderbook`. Fee coefficient from the
series (`fee_multiplier` × 0.07), taker.

Polymarket US: `GET https://gateway.polymarket.us/v1/events?slug={league}-{away}-{home}-{date}` with the
venue's own abbreviations tried first (`POLY_US_CODES` in `readers.ts`: gs, no, ny, pho, sa; la,
nas, sj, uta, veg, was, mon, cgy), then the template aliases. The market whose `sportsMarketType`
ends in `_full_game_winner`; the long side must be one of the two teams by abbreviation, the other
side is 1 minus it with sizes carried across. Book from `GET /v1/markets/{slug}/book`. Fee the
market's `feeCoefficient` (0.095 at Tier 1). `gameStartTime` gives the start.

Novig: `GET https://api.novig.com/v3/public/catalog/markets?league={NBA,NFL,NHL}&marketType=MONEY`,
unsigned. Outcomes are the two clubs by code with the best bid and size on each; a bid on one is
the ask on the other. Contracts pay 1¢, so size is `qty / 100` in $1 shares. Fee: each market's own
`fee.preGame.coefficient` before `startsTs` and `fee.live.coefficient` after (`0.03` and `0.06` on
a game line since 1 December 2026; a `null` phase is not charged). The flat `fee.charged` is not
used to decide a pre-game fee: Novig's docs say it reads `WHEN_LIVE` on markets that charge
before the start. A rule the reader cannot make out is counted as charged. Matched to the Kalshi game by both clubs' codes and the ET date of `startsTs`. Novig lists
the day's games, so its coverage is a subset of the board.

ProphetX (`prophetx.ts`; host `https://www.prophetx.co`, `PROPHETX_PUBLIC_HOST` overrides): the
unsigned reads its own website makes.
`GET /trade/public/api/v1/tournaments/{132 NBA, 31 NFL, 234 NHL}/events` lists a league's events
with the two clubs and the start; an event is matched to the Kalshi game by both clubs (full name,
or the venue's abbreviation where it is one of the template's codes) and the ET date of
`scheduled`, and exactly one event must match. The list's tournament name is checked against the
league, so an id that comes to mean something else shows nothing instead of the wrong games.
`GET /partner/v2/public/get_multiple_markets?event_ids=...&market_types=moneyline` returns, for
the market whose type and subtype are both `moneyline` (the two-way winner; on NHL that includes
overtime, and the regulation-only `moneyline_3_way` is not read), up to five levels per club:
American `odds` and `value`, the dollars a taker can still put on at those odds. Price =
`100/(odds+100)` for positive odds, `-odds/(100-odds)` for negative; contracts at the level =
`value / price`; the best level is the lowest price with at least $1 left (the venue's minimum
order), same odds summed. The odds offered on a club are its ask; its bid is 1 minus the other
club's ask, sizes carried across, the same way the Polymarket US and Novig books are read.
Fee, two models, both read each cycle and neither assumed:
`POST /fre/v1/fees/estimate` (taker, at 50¢ and at 25¢ for each event) names the model. NHL is
maker/taker: `0.035 · p · (1 − p)` per contract at the trade, the Kalshi shape, so it is carried
as a coefficient. NFL and NBA are commission: nothing at the trade and the percentage from
`GET /commission/public/commissions?event_ids=...&sub_types=moneyline` (2) of a market's net
winnings at settlement. The venue's fee schedule states the same two rules. A game whose fee
answer is not one of those two shapes is left off and `/healthz` says how many; if that is every
game the venue is shown as not answering. ProphetX lists the nearest games (18 of the 43 on the
board on 11 November 2026), so its coverage is a subset of the board, like Novig's.

Crypto.com (`cryptocom.ts`; host `https://api.crypto.com/fcm/v1/public`, `CRYPTOCOM_PUBLIC_HOST`
overrides): the public market-data API of its US exchange (North American Derivatives Exchange,
trading as Crypto.com | Derivatives North America and OG). It is the book behind OG and behind
any broker that introduces customers to that exchange, so it is also the book such a holder
sells into. `GET /get-events?series_symbol={NBA,NFL,NHL}{year}&limit=1000` lists a league's events;
the year before, this year and the next are asked (a series that does not exist answers 400 and is
asked again after 15 minutes), games only (`PREDICT_EVENT_TYPE` "Game"), kept for 5 minutes. An
event is matched to the Kalshi game by both clubs' full names (`AWAY_PARTICIPANT`,
`HOME_PARTICIPANT`, in either order; all 94 club names equal the templates' on 11 November 2026)
and the ET date of `EVENT_DATE`, and exactly one must match.
`GET /get-instruments?event_symbol=...&limit=1000` lists every contract on the game (20 to 900,
props included), paged by cursor; the winner pair is the two with `PREDICT_CONTRACT_TYPE`
"Moneyline" and `PREDICT_PERIOD_TYPE` "Full-Game", one per club by `PARTICIPANT`, of one
`PREDICT_MARKET_ID`. That read is made once per game and the two symbols kept for the life of the
process; a game whose pair is not up yet is asked again after 15 minutes. Each cycle then costs
`GET /get-book?instrument_name=...&depth=1` twice per game: each club has its own $1 contract and
its own book, as on Kalshi, prices to the cent, sizes in contracts to two decimals. The first
cycle after a boot took 9 s for 43 games and the later ones under 2 s. Fee, from the exchange's
fee schedule (effective 1 August 2026): the customer of a broker pays $0.02 per contract to open
and $0.02 to close before expiry, nothing at settlement; "based on the technology" of the broker
the fee can instead be `0.07 · p · (1 − p)`, which is never more than 2¢. Which one a given
broker's customers pay is not public: the page counts the flat 2¢ and
`SPORTS_VENUES_CRYPTOCOM_FEE=weighted` switches it. A broker's own commission is not counted.
Settlement is the official result with overtime and the shootout counted; a game not completed
within 48 hours of its scheduled start settles at the prior week's average price, which no other
venue here does. Crypto.com listed all 43 games on the board on 11 November 2026, with a book
1¢ wide and tens of thousands of contracts at the best level on the day's games.

All five are public, unauthenticated reads. No key is loaded; nothing here can place an order.
ProphetX's are its website's own endpoints, not a documented public API: the venue can change or
close them without notice, and the page then shows ProphetX as not answering and carries on with
the others. The documented route is the aggregator DATA key the event service holds; it is
not loaded on this service.

## Arithmetic

Taker fee per $1 at price p (cents): `c · (p/100) · (1 − p/100) · 100`. All-in ask = ask + fee;
all-in bid = bid − fee. Per-order rounding (Kalshi rounds a fee up to the cent) ignored.

A fee on winnings (ProphetX NFL and NBA, g = 0.02) is counted in full on the buy, as if the
contract wins: all-in ask = ask + g · (100 − ask). That is the most it can cost, and it is what a
lock needs (the leg that wins pays it). All-in bid = bid − g · bid. One simplification: the venue
charges g on a market's net winnings, so buying into a new position pays it only on a win and
closing an existing one pays it on the net of both trades; the page prices every trade as a new
one.

A fixed fee per contract (Crypto.com, f = 2¢): all-in ask = ask + f, all-in bid = bid − f,
whatever the price. It is charged on a sale before expiry and not at settlement, so a holder who
waits for the result pays it once and one who sells pays it twice.

Consensus for a side = mean over venues two-sided on the game of `mid_side / (mid_away + mid_home) · 100`.
With two venues it is their midpoint and the two gaps are symmetric; with more it is a mean. It is
the venues' own agreement, not a sharp line.

Both-sides cost (the game header, §3) = all-in ask(away) + all-in ask(home) − 100.

Cross = buy away on X at all-in ask + buy home on Y at all-in ask, X ≠ Y, sum < 100; edge = 100 −
sum; size = min of the two best-level sizes; dollars = edge × size / 100.

Cheapest other side for a holder of side s = min over venues of the all-in ask of ¬s; saving =
Kalshi's all-in ask of ¬s minus that (0 when Kalshi is cheapest). Readings over the window are
recomputed from the stored books with the fee stored with each reading, so Novig's pre-game and
live rates are both honoured historically, and so are ProphetX's fee on winnings and
Crypto.com's fixed fee. One stretch is stored wrong: from 1 December 2026, when Novig began
charging 0.03 before the start, until the corrected reader went live (the change of 2 December
2026), Novig's pre-game readings were stored with no fee. Figures that include those readings (the window, the
crossings replay, the running holder count) show Novig up to 0.75¢ a contract cheaper than it
was on them.

The holder's view (§5), per reading (one side s of one game in one snapshot, counted while the
consensus on s is between 5¢ and 95¢), for venue H as the holder's venue, with the fees stored
with the snapshot:
sale cost = consensus(s) − (H's bid on s − H's fee to sell at it);
saving = H's own all-in ask on ¬s − the cheapest all-in ask on ¬s on any venue, counted when
another venue is cheaper (a tie is not a saving);
room = 100 − that cheapest all-in ask − H's bid on s − H's fee to buy at that bid: what is left
if someone takes the holder's contract at H's bid, pays H's fee on it and buys the other side on
the cheapest venue. Above zero a bid better than H's own book locks after every fee, and the
room is the most it can add, to be split between the holder and whoever makes the bid. Before
the start and in play are split by the venue-published start; a game with only a date counts as
before the start.

## The crossings replay

The question it answers from the stored snapshots: when one team on one venue and the other
team on another cost less than $1 a pair after both fees, how much of that is still there for
someone who arrives N seconds later? Paper only: it reads the day files and calls no venue. The
exact semantics are in the header of `services/api/src/sportsVenues/crossReplay.ts`, and
`services/api/tests/sportsCrossReplay.test.ts` works each case by hand. It is the sports twin
of the BTC pairs replay (`docs/btc-pairs.md`, "The replay") and uses the same words.

**The rule.** `edge`: the least cross that is a signal, cents under $1 a pair after both
venues' fees at the size traded (default 1). `size`: the least size at the best level of both
asks (default 10). `trade`: the size traded (default: the same). `lag`: seconds from signal to
fill, a list (default 60). `span`: the two books of a cross may be read no further apart than
this, seconds (default 15). `phase`: `before`, `live` (default both). `tolerance`: how late past
one interval the fill snapshot may be (default 30).

**The trade.** The away side at one venue's best ask and the home side at another venue's best
ask, the same arithmetic as the page's crosses, with each leg's fee for the whole order rounded
up to the next whole cent: `c·p·(1−p)` a contract (Kalshi, Polymarket US, Novig in play), a
share of the winnings counted in full as if that leg wins (ProphetX), or a fixed amount a
contract (Crypto.com). Money is integer milli-cents; every rounding goes against the trader, so
the replay's edge is never above the board's.

**Signal.** The first stored snapshot at which the rule holds for a game, on that snapshot's
reads alone: both venues answered, their reads no further apart than `span`, the size on both
asks, the edge at the size traded at least `edge`, the game in a phase the rule names. Kalshi
is read first and the other venues together after it, so a cross with Kalshi is as far apart
as Kalshi's read time plus the other venue's, and a cross between two other venues as far apart
as the slower of the two.

**Fill.** The first stored snapshot at or after signal time plus lag. Lag 0 is the signal
snapshot itself: an upper bound nobody achieves. Then, on the same two venues the same way
round:

| At the fill snapshot | Outcome |
| --- | --- |
| no stored snapshot within lag plus one interval plus the tolerance (a gap, or the data ends) | `unknown` |
| a venue did not answer, the game or a leg is not there, or the two reads are too far apart | `unknown` |
| the best level holds less than the size traded | `gone` (size); no "sent anyway" figure, the depth below is not stored |
| edge at the size traded is zero or more | `captured`, at the fill snapshot's edge |
| edge below zero | `gone` (edge), nothing captured; "sent anyway" carries the negative edge |

`unknown` is never counted as captured, as gone, or as zero.

**One trade per game at a time**, on the widest cross that meets the rule. After a signal there
is no new one on that game until a stored snapshot that can be judged shows no such cross, or
the game is no longer on the board. A venue that did not answer and a stretch with no stored
snapshot do not re-arm it.

**What comes back**, per lag, for all games and split by phase, league and venue pair: signals,
captured, gone (edge, size), unknown (no snapshot, no read, slow read), captured total, median
and worst captured edge, sent anyway, the share of known outcomes that survived the lag, the
seconds from signal to fill, and the captured trades priced again at the whole of the thinner
best level ("at the size on the book", with the largest single trade and the money paid for
both legs); days covered, snapshots replayed, lines skipped; a row per day; the rule; and
`assumptions`.

**What it does not model**, and says so in `assumptions`: both legs are assumed to fill
together; a snapshot is stored about once a minute, so a lag is resolved only to the next
stored snapshot and a cross that opens and closes between two is never seen; the Polymarket US
public book is a cached copy up to about 30 seconds old and its age is not stored with a
sports snapshot; nothing below the best level; the money for both legs stays put on two venues
until the game settles and that cost is not priced; whether one trader can hold an account on
both venues is not checked; and a cross locks only if both venues settle the game the same way
(postponed, cut short, tied), which is not compared.

**Command line**, no caps, plain or gzipped days:

```
npx tsx services/api/scripts/sportsCrossReplay.ts --dir /var/data/btc-curve \
  --from 2026-11-18 --to 2026-11-24 --edge 1 --size 10 --lag 0,60,120,300
```

`--dir` may be the sports snapshot dir or the curve data dir that holds `sports/`. `--json`
prints the same as JSON, `--trades 20` lists the first trades per lag, `--days 7` takes the
last seven UTC days, `--interval` is the collector's interval if it was not 60. A request it
cannot read is refused with exit code 2.

**Route.** `GET /api/crossings` (on the curve service `/sports/api/crossings`) takes the same
names as query parameters plus `days` (default 1: today, UTC). One request reads at most 7
days, 4 lags, lags up to 3600 seconds and 12,000 stored snapshots, takes at most 60 seconds,
and runs one at a time; over a cap, or with a parameter it cannot read or does not know, it
answers 400 with `{ ok: false, refused: true, error }` in plain words (429 while another
replay runs). It is read-only and gives the event loop back every 8 lines. A day of snapshots
is about 115 MB before gzip; seven such days replayed at four lags took 8.4 seconds and 26 MB
on a development machine (25 November 2026, files of 1,372 snapshots of 58 games each).

## Lock in on the trade tape

Crypto.com's exchange publishes every trade on a contract: the time, the size, the price, and
whether the taker bought or sold. A taker's buy on a club's winner contract is a real position
someone opened, through whichever broker or app sends orders to that exchange. The service keeps
that tape for every game on the board and, once a game is over, follows each position to the
result and works out what a lock (the holder's own sale of part of it) would have been at bids
that were really there. No position is simulated. Code: `tape.ts` (the record), `tapeReplay.ts`
(the replay, a pure function of one game's file), `lockMath.ts` (the arithmetic, whole
micro-dollars), `lockNow.ts`, `replayHtml.ts`, and for the reader's page `audiences.ts` and
`prospectHtml.ts`.

**What counts as a position.** Every taker buy at 5¢ to 95¢, taken as held to the result. The
tape has no account on it: one person's three buys are three positions, a buy that closed a
short counts, and a holder who sold by hand is still followed to the end. It is the whole
exchange, not one broker's customers.

**A bid that was really there.** A lock is priced only at the best bid of the book as the
collector read it that minute (with its size), or at a taker's sale on the tape (someone sold
that many at that price then). Never from a buy, and only between 5¢ and 95¢.

**Before the start.** A position opened before the scheduled start, locked at the last bid of
the hour before it, in the product's three sizes: Max upside sells 40%, Balanced 60%, Max floor
80% (`SALE_SHARE_PERCENT` in `eventCollar/crossVenue/memberSale.ts`). The sale's cash after the
fee is the floor; the cap adds $1 on each contract kept.

**In play.** Every position, from the scheduled start or from when it was opened, whichever is
later. Each option is taken at the first bid that makes it possible, which is a rule and not
hindsight:

| Option | Rule |
| --- | --- |
| Max upside, half back | sell 40% the first time that returns 50% of the stake or more |
| Stake back, 20% or more rides | sell the fewest contracts whose cash covers the whole stake, the first time that is 80% of the position or less |
| Stake back, 40% or more rides | the same, at 60% or less |
| Stake back, 60% or more rides | the same, at 40% or less |

The first two happen at the same bid (a quarter above what was paid, after both fees): two
choices at one moment.

"The stake" a sale returns is what the holder was charged: the price and the fee to open, up to
a whole cent (`stakeCharged`). The sale's cash is paid down to a whole cent, so the cents back
are never fewer than the cents paid, even on a ticket of a fraction of a contract.

**Ahead at some point.** A position counts as ahead if any bid after it was opened would have
sold all of it for more than it cost with both fees. The replay counts those, and those whose
side then lost with what they had paid.

**How long the chance lasted.** For each in-play lock, the minutes from the bid it was taken at
to the next bid seen below what the option needs, or to the last bid between 5¢ and 95¢ when
none was. Summed per option, with the count that lasted ten minutes or more.

**What comes after the first lock** (`NEXT_OPTIONS`). The same positions under rules a holder
could set once, in advance. Each is taken at the first bid that meets it, in play, so none uses
hindsight:

| Rule | What it does |
| --- | --- |
| Loss limit at half the stake (`live_limit50`) | sells everything the first time the whole position is worth 50% of the stake or less (`limitNet`) |
| Loss limit at a third (`live_limit33`) | the same, at 33% |
| Stake back, or the loss limit at half (`live_back_or_limit`) | whichever comes first: stake back with 20% or more riding, or the limit |
| Stake back, on the way down (`live_back_slip`) | stake back, not taken while the bid is rising: at the first bid 5% (`SLIP_PERCENT`) or more under the best seen since it became possible, if it is still possible there, else the next time it is (`slipIndex`) |
| Stake and a half back (`live_plus50`) | sells the fewest contracts whose cash covers 150% of the stake, the first time that is 80% or less (`backSold`, `backNet`) |
| Everything (`live_all`) | sells the whole position at the first bid at which stake back is possible |

"Finish at $0 under a rule" is the positions that lost less the ones the rule had already sold
for (`open.lost - tally.lost`). A loss limit never returns its level: a falling price moves in
steps, so the sale is at the first bid at or under it, and a position whose price falls under
5¢ in one step is not reached. No rule makes holders money as a group, since every sale is at
the market's price less the fee. The counts hold from night to night; the dollar columns
follow which sides won.

**How the chance ended.** On each stake-back tally: `heldUnder2` and `heldUnder5` (a lower bid
followed within two and five minutes), `gone5` and `gone20` (no later bid in range was high
enough: the chance was gone for good five and twenty minutes after it came). `OpenTally.noBack`
counts positions bought at a price from which no bid up to 95¢ returns the stake with a fifth
of the position left: stake back is never a choice for them.

`REPLAY_VERSION` is 3 with these. A stored replay or DKeX record of an earlier version is not
read: the tape's is worked out again from the games' files on start-up, and the DKeX record is
rebuilt by `scripts/sportsDkexBuild.ts`.

**Tickets told.** Per game, one real position that took stake back and lost and one that took
it and won: cost $20 to $100, bought at 25¢ to 75¢, the one nearest $50. The same for the loss
limit at half (`kind: "limit"`), only among positions whose stake had not been able to come
back before the limit was reached. The report lists them latest game first; `backStories` and
`limitStories` split them.

**The result** is read from the tape once a game is over (four and a half hours after its start
and half an hour with no trade): the side whose last trade printed at 97¢ or more while the
other's was at 50¢ or less, or whose opponent's last trade printed at 3¢ or less while its own
was at 50¢ or more (on a thin game only the loser's contract prints after the whistle). A game
with no such result 30 hours after its start is closed, listed, and not counted.

**The replay page** (`/replay` on its own port, `/lockin` under the internal key in production): the strip and six tiles; §1 the positions by league; §2 before
the start; §3 in play; §4 what it adds in orders (every lock is a sell order on the exchange's
book that would not otherwise be placed; shown for every holder who could and scaled to 10 in
100); §5 what comes after the first lock (the rules above on retail tickets, and how the
stake-back chance ended); §6 the same for stakes of $500 or less, by league, and game by game. "Kept less given
up" is what losers kept minus what winners gave up: over enough games it tends to the fees and
the spread, and over a few nights it swings with which sides won.

**Lock in now** (`/lock` on its own port; the same card is on the reader's page): pick a game and side, a number of contracts and the price
paid (blank: the ask now). It shows the floor, the cash now and the cap for each option at the
bid on Crypto.com's book this minute. Before the start: the three sizes. In play the choices
are worked out for the position and named by what comes back: stake back first, the nearest
real choice under it (half the stake; a quarter when neither the stake nor half can come back),
the highest real one over it (twice the stake, else a stake and a half) when stake back is
there, and everything ("Take it all", or "Take what is left" when that is less than was paid).
A choice is real when it sells 80% of the position or less. The quote also carries `plan`
(`planOf`): the bid at which a stake back set in advance would be taken, and the bid at which a
loss limit at half would close the position. Stake back is shown whenever it leaves
something riding. The replay counts it only once it sells 80% or less, so a card that sells
more says so and gives the bid at which the replay would count it; when stake back cannot be
shown, the page gives the bid at which it appears and the bid at which it is counted. Quotes only.

**A lock at a moment of a finished game** (`lockPast`, `pastMoments`): the same card on a closed
game's own file, at a bid that was there then (a book reading, or a taker's sale with the size
of that sale), with how the side finished beside each option. The moments offered are the last
bid of each five minutes, from an hour before the start. With no price given the position is
taken at the last buy on the tape before the start; with no moment given, at the first bid in
play that returns the stake from 80% or less.

### Pages with a key of their own

`audiences.ts` lists the pages that have their own address and their own key, read from the
environment. Ten entries:

| Address | Key | For | What it serves |
| --- | --- | --- | --- |
| `/prospect` | `PROSPECT_PAGE_KEY` | one reader outside the company | one page: results, held back as below |
| `/lockin` | `LOCK_IN_INTERNAL_KEY` | the company | `/lockin` every replay table and the method, `/lockin/lock` the lock card with its order, `/lockin/brief` the meeting brief, `/lockin/api` the report as JSON |
| `/draftkings` | `DRAFTKINGS_PAGE_KEY` | DraftKings | one page: the same replay on DKeX's public daily files, held back the same way ("DraftKings' exchange, from its daily files" below) |
| `/novig` | `NOVIG_PAGE_KEY` | Novig | one page: the same replay on Novig's public daily trade files, held back the same way ("Novig's exchange, from its daily trade files" below) |
| `/first/novig` | `NOVIG_FIRST_KEY` | Novig, before a meeting | a first look: a short page, and a card at `/first/novig/card` ("First looks" below) |
| `/first/draftkings` | `DRAFTKINGS_FIRST_KEY` | DraftKings, before a meeting | the same, of DKeX |
| `/first/cryptocom` | `CRYPTOCOM_FIRST_KEY` | no one reader: Crypto.com's exchange, or a platform that sends its orders to it | the same, of the tape kept on the service |
| `/robinhood` | `ROBINHOOD_PAGE_KEY` | Robinhood | one page: the same replay on the public daily files of Rothera, the exchange Robinhood owns with Susquehanna, held back the same way ("Rothera, from its public daily files" below) |
| `/first/robinhood` | `ROBINHOOD_FIRST_KEY` | Robinhood, before a meeting | the same first look, of Rothera |
| `/first/kalshi` | `KALSHI_FIRST_KEY` | Kalshi, before a meeting | the same first look, of Kalshi's own public trade data ("Kalshi, from its public trade data" below). A first look only: there is no full page for Kalshi |
| `/underdog` | `UNDERDOG_PAGE_KEY` | Underdog | one page: the same replay on the public daily files of UDX, the exchange Underdog runs, held back the same way ("UDX, from its public daily files" below) |
| `/first/underdog` | `UNDERDOG_FIRST_KEY` | Underdog, before a meeting | the same first look, of UDX |

**The meeting brief** (`/lockin/brief`, `brief.ts` and `briefHtml.ts`) is the founder's own
preparation page and is never sent. `brief.ts` takes the retail tallies of the replay (tickets
of $500 or less, stake back in play) and works out three things: a rate per 1,000 tickets, each
league's rate per game carried to its regular season (`SEASON_GAMES`: NBA 1,230, NHL 1,344, NFL
272), and a case for one platform from three stated assumptions (its share of the exchange's
retail tickets, how many of 100 customers who could lock do, and the exchange's volume against
today's). `CASES` holds bear (1%, 3, 1x), base (3%, 10, 2x) and bull (10%, 25, 4x); a fourth is
read from `?share=&adoption=&growth=`. A league with fewer than `MIN_GAMES` (8) games is shown
and left out of every season total and case, and the page says so at its top. No price for our
own fee is printed anywhere on it. Section 9 of the brief is the next version: every rule above
in one table on retail tickets, how to say each, what each is on the exchange (a stake back set
in advance is a resting order; a loss limit is a stop that the exchange or the platform has to
trigger), and what is kept back before an NDA.

- An entry is on only when its key is set, is 16 characters or more, and is not `BTC_CURVE_TOKEN`,
  `SPORTS_VENUES_TOKEN` or another entry's key. Otherwise every address under it answers 404,
  and `/healthz` says why under `sports.audiencePages` (by position, without a name: `/healthz`
  needs no key).
- A key opens its own entry and nothing else. The service's own key opens neither. The host
  checks these addresses before its own key.
- The internal key is never given to a reader.
- Neither refreshes itself except the internal lock card. Answers carry
  `Referrer-Policy: no-referrer`, since the key is in the address.

**What the reader's page shows** (`prospectHtml.ts`), retail-size tickets ($500 or less) first:
where customers are lost (finished at $0; of those, ahead at some point); what Lock in is for
the customer and that nobody takes the other side; two real tickets off the tape, and the lock
as a customer would see it for any game and moment; the replay's three main rows; what comes
after the button (a loss limit with a real ticket it closed, the share of retail tickets that
finish at $0 today, with stake back, and with stake back and the limit; how short the chance is;
choices that fit the ticket); a calculator
(how many lock in 100, the reader's share of the exchange, what the reader earns per contract: three
boxes that scale counts already on the page, for five rules including the two new ones); one line on the depth behind the exchange's best
price; what a pilot would answer; notes and limits. It is one address: no tables behind it, no
JSON, no link off it.

**What the reader's page holds back, on purpose.** It shows results, not how they are produced.

- It says what a lock gives the customer (cash now, the total if their side wins, the share of
  the stake back), and that it is done on the exchange from the customer's own account with
  nobody on the other side. It does not say what order does it, how that order is sized, or at
  what threshold. The words "sell", "sale", "sold" and "bid" are not on it, nor the tiers'
  percentages. Each figure is defined by what the customer ends up with ("the whole stake back
  with a fifth of the position or more still riding"), which is enough to check it.
- The next version is held to the same rule. A loss limit and a lock set in advance are said by
  what the customer ends up with. A level the customer picks is theirs to see (half of what was
  paid; a price in cents on their own ticket). What order rests on the book, what watches the
  price, the way-down rule and its 5%, and which choice is shown first when are not on the
  page. `tests/sportsLockNext.test.ts` fails if they appear.
- It names no other venue and says nothing of comparing or covering across venues. Of the
  holder count it is given one figure: how often the exchange's own best price had 1,000
  contracts or more behind it.
- It says the source is the exchange's public trade tape. It does not name the feed, say how or
  how often it is read, how a result is read, or that games are being recorded.
- It does not describe what Atticus does in the flow or how it is paid.
- It names the reader ("Prospect", from the entry's `short`; "Prospect Markets" on the title
  line and the footer) and never calls it a broker or addresses it as "you". "Broker" is the
  licence of one of its subsidiaries, not what it calls itself, and the word reads as a third
  party. It does not say how the reader is paid on an order, which is not public: a lock is
  "one more order", and what it earns per contract is a box the reader fills in.

None of that is denied if asked. The page does not volunteer it. `tests/sportsProspectPage.test.ts`
fails if those words come back. Anything added to the page should pass the same test: does the
reader need it to believe a number, or does it only tell them how to make the number themselves?

"Guide" walks seven stops with a short note at each for what the number means to the reader; "Show
all notes" opens every note at once; "Print or save as PDF" prints the page as it stands, notes
included when they are open. The only script on the page is that and the calculator.

A page for another reader is a new "broker" entry in `audiences.ts` (its `name`, its `short`)
and a key. The words of `prospectHtml.ts` are written for a company whose customers trade on
Crypto.com's exchange through it. A reader that is itself the exchange (its own book, its own
fee) needs its own page and figures from its own trades.

**Layout.** The page carries its own style over the shared one: text held to a readable line,
the five headline figures large, numbered sections, the lock's four choices two by two, and a
print style that fits a letter page (five pages). Check a change at desktop width, at phone
width and in print.

**The record.** `<data dir>/tape/<event>.tape.jsonl`, one file per game, append-only: a header
(the game, its start, the two contracts), one line per trade as the venue gave it, then, when
the game is closed, the book's best bid from every snapshot in the window and the result. A
closed file is never written again. `tape/replay.json` is derived (each closed game's replay)
and is worked out again when missing, unreadable, or made under another fee. About 200 KB a
game. Games close to their start or in play are read every cycle; the others every 20 minutes.

**Games shipped with the code.** `src/sportsVenues/tapeSeed/` holds the games captured before
the service kept the tape (9 to 11 November 2026: 16 NBA, 14 NHL, 1 NFL; trades only, so their
locks are priced at takers' sales). On start-up any of them not already on the disk is copied
there. Their results were checked against the same games' settled markets on Kalshi.

**Wire facts** (read 12 November 2026). `GET /get-trades?instrument_name=&count=150&start_ts=1[&end_ts=]`,
newest first, 150 at most. `start_ts` must be sent: without it the venue looks back 24 hours
from `end_ts` (or from now) and answers a short page although older trades exist. The trade id
is the match time in nanoseconds. Both contracts of a finished game were still readable 40
hours after its start; for games four days old one of the two was gone, so a tape is collected
while the game is listed and cannot be rebuilt later.

**Limits.** Not a count of how many holders would lock, nor of what a lock does to whether they
come back: the first needs the product in front of them, the second a broker's account data. A
large ticket would walk the book; the page's fold leaves tickets over $500 out. A broker's own
commission is not public and is not counted.

## The standing engine

A rule a customer sets once on a ticket, watched for them: stake back when the price allows
it, and a loss limit that closes the ticket before it rides to $0. `standing.ts` is the rule,
`standingEngine.ts` the service around it, `bookWatch.ts` the price feed and the fine record,
`standingHtml.ts` its internal page (`/lockin/engine`).

**Who does what.** The engine decides and never trades. It holds no account, no login and no
money, and it sends no order. The partner (a broker's app, or the exchange) holds the
customer's account and sends every order the way it sends any other.

- *Stake back* is an ordinary resting sell order. The partner places it when the customer
  sets the rule, at the price and size the engine answers with (`mode: "rest"`). Nothing
  watches it; the exchange fills it. A partner that cannot rest an order asks for
  `"stakeBack": "signal"` and the engine says when instead.
- *The loss limit* is watched. When the best bid, after the fee, leaves the whole position
  worth the level or less, the engine sends the partner one signal: sell this many now, at no
  less than this price, and cancel the resting order first (it holds the contracts). The
  partner sends the order and answers with what filled.
- *An exchange* with a stop order of its own needs neither: it holds the level itself, and
  takes the levels and the record behind them from `POST /quote`.

The rule is the replay's rule. `step()` takes one bid and one instruction and says what it
calls for; the replay's "stake back or the loss limit, whichever comes first" is the same
function over a finished game's bids (`runOnPoints`). `tests/sportsStanding.test.ts` holds
them to the same tickets, the same contracts and the same money on every game shipped with
the code. Only bids between 5¢ and 95¢ count, and only once the game has started.

**The one setting** is a hold (`holdSec` per partner, 0 unless set): the bid must stay at or
under the level that long before a close is signalled, and the close is at the price of that
moment. 0 is what the replay counts. The fine record is what a hold is to be tuned on. It is
the partner's setting, one for all its customers, and never a question for the customer. The
internal page calls it "Wait before closing" and offers none, 1 minute or 5 minutes over a
finished game, since the record of a finished game has a price about once a minute; with a
wait chosen it sets what no wait would have done beside the run.

**What is never done twice.** A signal is one decision with one id.

| What happened | What the engine does |
| --- | --- |
| The partner's address did not take it | Tries again under the same id at 2, 5 and 15 seconds. The partner acts on an id once. |
| Still not taken | The signal is closed as unanswered and the instruction watches again. A new bid that meets the rule is a new signal with a new id. Five signals with no fill stop the instruction. |
| Taken (HTTP 200), no fill in the answer | It counts as received. Nothing is raised again. The fill is reported on `POST /signals/<id>/result`; with none in ten minutes the instruction stops. |
| The partner reads its signals (`GET /signals`) | Read is received: listed until its fill is reported, never raised again. One never read in two minutes is closed and the instruction watches again. |
| Filled in full | The instruction is done. |
| Filled in part | The instruction stops, to be set again on what is left. The engine works on the position it was told. |
| Nothing filled, or `{"rejected": "...", "retry": true}` | The instruction watches again. |
| `{"rejected": "..."}` | The instruction stops. |
| The service restarts with a signal on its way to an address | It may have arrived: it counts as received. One a partner reads for itself, not yet read, is closed and its instruction watches again. |

A partner must still check, before it sends, that the ticket is open and holds the contracts.
After "still not taken" the engine cannot know whether the partner acted.

A loss limit is not set on a ticket whose price is already at or under the level (it would
close at once, well under what the customer was shown): the answer says so.

**A partner's calls.** `/standing/v1`, JSON, the partner's key in `authorization: Bearer <key>`
or `x-api-key`. A key in the address is refused: addresses end up in logs.

| Call | What it does |
| --- | --- |
| `GET /` | Who the key belongs to, how signals reach them, the levels a limit can have, the range of a most to lose, the feed. |
| `GET /contracts` | The contracts the engine can watch: game, side, start. |
| `POST /quote` `{contract, contracts, paidCents}` or `{contracts, paidCents, priceCents}` | The lock card's numbers, the price stake back is taken at, and the three limit levels each with the record of tickets bought near that price. |
| `POST /instructions` `{ticket, contract, contracts, paidCents, stakeBack, lossLimit}` | Sets the rule. `stakeBack`: `true`, `"rest"` or `"signal"`. `lossLimit`: `true` (half), `33`, `50` or `67`. Answers 201 with the order to rest and the level. The same `ticket` set again replaces the first. |
| `POST /instructions` `{ticket, contract, contracts, paidCents, protect: true}` | The same, with what fits the ticket chosen for it. Stake back wherever a price up to 95¢ can return the stake; a loss limit at half on a ticket bought at 20¢ or more, or at any price when stake back is out of reach. The answer carries `picked`: what was set and why, in a sentence. `stakeBack` may still name the mode. |
| `maxLossCents` or `maxLossPercent`, on either form | The most the customer will lose on the ticket, 10% to 90% of what it cost, in place of `lossLimit`. The limit is put at the lowest whole-cent price that still leaves the stake less that amount, so a close at that price loses the amount or a little less. A price that jumps past it loses more. Refused in words when that price is not under the price paid (the fee to open and to close already costs that much) or is under 5¢. |
| `GET /instructions/<id>` | Its state and its signals. |
| `POST /instructions/<id>/done` `{why}` | `stake_back_filled`, `cancelled` or `sold`. |
| `GET /signals` | The signals not yet answered. |
| `POST /signals/<id>/result` `{filled, priceCents}` or `{rejected, retry?}` | What the order did. |

The signal, POSTed to the partner's `signalUrl` with `x-atticus-signal: <id>` and
`x-atticus-signature: sha256=<HMAC-SHA256 of the body with the partner's secret>`:

```json
{ "signal": "sg_...", "instruction": "in_...", "ticket": "T-1001",
  "contract": "NX.F.OPT.NHL-00004-261115-M.O.1.1.20270731", "action": "close",
  "order": { "side": "sell", "contracts": "100.00", "minPriceCents": 26, "timeInForce": "immediate" },
  "cancelResting": true,
  "seen": { "bidCents": 28, "bidContracts": 2500, "at": "2026-11-16T03:11:01.784Z" },
  "sentAt": "2026-11-16T03:11:01.785Z" }
```

`minPriceCents` is 2¢ under the bid seen and never under 5¢. The answer is HTTP 200 with
`{"filled": "100.00", "priceCents": 27}` or `{"rejected": "why"}`, or 200 with nothing and the
fill on the result call later. The body says what to sell and what was seen. It says nothing
of how the level was reached.

Partners are `SPORTS_STANDING_PARTNERS`, a JSON list set in the dashboard:
`[{"id":"acme","key":"<24+ chars>","signalUrl":"https://...","secret":"<24+ chars>","holdSec":0,"backMode":"rest"}]`.
`signalUrl` must be https and needs a `secret`; without one the partner reads `GET /signals`.
Unset, or wrong in any entry, the partner API is off and `/healthz` says why under
`sports.standing.partnerApi`. No key or secret is ever on `/healthz` or a page.

**The internal page** (`/lockin/engine`) shows the feed, what is being watched and every
signal, sets a demonstration instruction on a game on the board, and runs a rule over any
finished game on the record or one of DraftKings' latest (see "A rule run over its finished
games"). The demonstration's partner is simulated: when a rule is met the
"fill" is the bid that was seen, up to its size, and nothing is sent anywhere. The games to
pick from are the board's, and the board is read once a minute starting with Kalshi's list of
games: in a minute where that read does not answer the board is empty, the page says so, and
the contracts already known stay known, so games in play go on being read and kept and a rule
can still be set by a partner. Where 50 games
back it, a rule set or run there is followed by its ticket's own record: of 100 retail tickets
bought near that price, how many fell to the limit and how many of those went on to win.

**The price feed** is one interface (`PriceSource`: `start`, `stop`, `watch`, `health`), so it
can be replaced without touching the engine.

- *Today:* `PolledBooks` reads Crypto.com's public book (`GET /get-book?instrument_name=&depth=1`,
  no key) for every contract with an instruction on it and both contracts of every game in
  play, every `SPORTS_STANDING_POLL_SEC` (3), six side by side. A refusal (HTTP 429) or a pass
  where nothing answers doubles the wait, up to a minute; a clean pass halves it back. HTTP
  400 is the exchange saying the contract is gone: its instructions stop. Sixteen contracts
  were read in about 0.2 seconds a pass with no refusal (15 November 2026).
- *With customers' money:* the exchange's own price stream, through the partner's connection
  or a key the exchange gives. The public stream at `wss://stream.crypto.com/fcm/v1/market`
  opens without a key, but every channel name tried for these contracts was refused
  ("Unrecognized channel"), so the stream waits for the exchange's own documentation. FIX
  market data is the same thing by another wire, to be used only if that is what the exchange
  gives its members. Either is a second `PriceSource`.
- *What the pace is worth* is not measured yet. One evening (15 November 2026, 49 minutes of
  8 games in play) shows why. Read every 3, 10, 30 or 60 seconds, a close landed between 1¢
  and 3¢ under its level on average, and which pace came out best changed when one overtime
  goal was added to the count. That goal took Florida to win from 46¢ to 7¢ between two
  readings three seconds apart: a ticket with a limit at 47¢ had closed at 47¢ two minutes
  before, and tickets with limits near 21¢ closed at 7¢. So the larger cost is the jump, not
  the pace, and whether a faster feed sees a price in between is what the exchange's stream
  will show. The fine record is kept so that both are measured over many games.

**The fine record.** `<data dir>/fine/<event>.fine.jsonl`: for every game in play (from its
start to five hours after), a line each time the best bid or ask of either side changes:
`["f", "a"|"h", ms, bid, bidSize, ask, askSize]`, prices in hundredths of a cent, sizes in
hundredths of a contract. It is not read by the replay, so no published figure moves because
of it. Files not written for `SPORTS_STANDING_FINE_KEEP_DAYS` (30) are removed. About 0.3 MB
a game. It is what a hold time, the 2¢ under the bid, and the cost of a slower feed are to be
measured on.

**The engine's own record.** `<data dir>/standing/state.json` (what is being watched: read
back on start-up) and `standing/log-<day>.jsonl`: every `set`, `signal`, `sent`, `answer`,
`unanswered` and `ended` with its time, the bid seen and its size, the level, the fill and how
long the partner took. That is the pilot's own data on how the rule behaved.

**What it does not do.** It has sent no order and no partner is connected. It does not check
that a customer agreed to the rule: that is the partner's, with the customer's consent to the
partner. It does not know a ticket was sold by hand unless the partner says so (`done`).

## DraftKings' exchange, from its daily files

DraftKings Predictions trades on DraftKings' own exchange, DKeX (Railbird Exchange, a CFTC
contract market). It has no public trade feed, but like every contract market it publishes
daily files, with no key, a day after the trading day:

| File | Address under `railbirdexchange.com/reports/` | What is read from it |
| --- | --- | --- |
| Time & Sales | `time-and-sales/manifest.json` | every trade: minute, contract, price in dollars, size. No side |
| Daily Market | `daily-market/manifest.json` | each contract's maturity, which is the game's start plus thirty days |
| Daily Settlement | `daily-settlement/manifest.json` | the result: $1.00 or $0.00 (a $0.50 settlement is a void and the game is left out) |

`dkex.ts` reads the rows and keeps only contracts on a team to win a game (`-WIN-FG-` in the
symbol), assembles a game from its two contracts, and turns it into the same capsule the
Crypto.com tape replay takes, so `tapeReplay.ts` is used unchanged. `dkexRecord.ts` holds the
fee and the record's shape. `scripts/sportsDkexBuild.ts` downloads the files (some 200 MB a day,
streamed; the kept rows are cached at a few MB a day), replays every finished game and writes
`src/sportsVenues/dkexSeed/record.json` (about 390 KB: the tallies, a few told tickets and the
prices of the latest games, below). **The service only reads that record.** It downloads nothing and writes nothing for
this page, so the page does not move until the record is rebuilt and deployed.

**Updating it: a button.** The workflow "Update the DraftKings page"
(`.github/workflows/draftkings-update.yml`; GitHub, Actions, Run workflow) runs the builder,
runs the lane's tests with the new record, and commits the record alone to the deploy branch.
The record is on no other service's deploy list, so only `atticus-btc-curve` redeploys. Its
summary says in words whether the page was updated, there was nothing new, or it failed. It
commits without a pull request, on purpose: one derived data file, gated by the tests. It has
no schedule; the file says how to add one.

The builder itself, for a run by hand:

```
npx tsx services/api/scripts/sportsDkexBuild.ts        # then commit dkexSeed/record.json
```

Three rules keep an update from doing harm:

- A rebuild from the same files changes nothing (a record equal but for its build date is not
  written), so a run with no new day commits nothing and deploys nothing.
- A day the exchange has only partly published is skipped and named. The three files do not
  come out together.
- A record that ends earlier, starts later, reads fewer days or counts fewer games than the
  one in place is refused (`dkexStepsBack`; `--force` overrides). That is what would happen if
  the exchange dropped old days from its list.

A run with nothing kept from before reads the whole season: 11.2 GB in 468 files on 14 November
2026, about a minute and a half on a fast line, and the record it builds is the same to the
byte (but for its date) as one built a day at a time.

`/healthz` carries the record's last day as `sports.dkexThrough`.

**Which way a trade went.** The files do not say whether a trade was a buy or a sale. It is read
from the price (`sideOfPrints`): within a minute the higher of two prices a cent apart is the
buy; otherwise the other contract of the game decides (the two sum to about $1); otherwise the
last move in price. Two rules keep the count on the low side:

- A trade read as a sale is recorded one cent lower (`DKEX_SALE_UNDER`), and a lock is only
  priced on those. So every lock is one cent under a price that really traded.
- A trade read as a buy is a ticket at its own price. A buy misread as a sale is not followed.

Measured on the Crypto.com tapes, which do publish the side, by stripping it and reading the
tape DKeX's way (58 finished games, 14 November 2026): a trade read as a buy is one 96% of the
time or more; tickets counted came out 12% under the true count; the share of retail tickets
that could take their whole stake back 3 points under (48.4% read, 51.7% true); the cash the
lock returns to losing tickets 4 points under; the share of losing tickets that had been ahead
at some point 2 points over (it is the one figure that reads high, and the page's notes say
so). `tests/sportsDkex.test.ts` holds the same comparison on the 31 seed tapes as bounds.

**Fees.** 2¢ a contract to buy and again on the lock, at every price (`DKEX_FEE`). DraftKings'
own schedule is 2¢ between 30¢ and 94¢ and less outside, so this counts the most a customer
pays.

**Limits, beyond those of the tape replay.** Every member's trades are in the files, market
makers' among them, and nothing says which are customers'. Game winners are about 9% of the
exchange's contracts; combos are 72% and are not covered. No order book is published, so the
page says nothing of the size behind a price. Times are to the minute.

**The page** (`draftkingsHtml.ts`) is the Prospect page's twin with what applies to an exchange
that is also the broker: the two told tickets come from DKeX's own file; the lock card is
worked out at a price typed in (`lockAtPrice` in `lockNow.ts`), since there is no live book to
read; section 6 is what comes after the button, with the loss limit and the share of tickets
that finish at $0 league by league, and "within five minutes" where the tape's page says two,
since the files' times are to the minute; section 7 counts orders and contracts on DKeX with a
box for what DraftKings earns per contract; there is no depth line. It holds back the same
things as the Prospect page.

**A rule run over its finished games.** The record also keeps games with their prices, so
that the standing engine's rule can be run over one (`runs` in the record; `dkexRunOf`,
`dkexRunSide` in `dkexRecord.ts`): the latest 6 finished games of each league that started within
14 days of the latest game of all and have at least 20 prices in play on each side, so a
league out of season drops off the list. A price is a trade read as a sale from the start on, a cent under, 5¢ to 95¢, in the
file's order, with its minute from the start; a price repeated within its minute is kept once,
which changes nothing a rule does (a test runs every ticket both ways). Beside them is the
last price paid on each side before the start, which is what the ticket is bought at when no
price is given. About 40 KB for 30 games. `standingRun.ts` is the run itself, the same sum for
a game of our own record and one of DKeX's: a ticket bought before the start, stake back by
signal and a loss limit set a millisecond before it, the first action the rule calls for, the
fill at the price that was there, and how the ticket ended with and without it.

It is shown twice. On the internal engine page the games are in section 2's list under
"DraftKings, from its daily files" (`run=dk:<event>|away`), with the wait on offer and a note
that nothing of DKeX's can be watched live. On the page made for DraftKings it is "Try it on
one of DKeX's latest games" in section 6 (`g`, `gn`, `gp`, `gb`, `gl` in the address): no
wait, and told in that page's words, by what the holder had. A record written before games
were kept has no `runs` and is still read; both pages then show nothing of this. The update
button needs no change: the games are in the one file it commits, and they move forward with
every day read.

On the page made for Prospect the same run is "Try it on a finished game" in section 5 (`sg`,
`sn`, `sp`, `sm`, `su` in the address), over our own record of Crypto.com's games. There the
customer picks no rule. The run asks for `protect`, so what fits the ticket is chosen for it:
stake back wherever it can be reached, a loss limit at half from 20¢ paid, the limit alone
where the stake cannot come back. The one box is the most to lose on the ticket, in dollars or
in percent of what was paid, and the limit is put there. The card opens by a fixed rule, as
that page's two tickets are picked: the latest game whose losing team was bought between 25¢
and 75¢ just before the start. It is told in that page's words, cash back and what is still to
win, never the order or its size. The most to lose is per ticket. A limit across all of a
customer's open tickets is not built: the engine is told one ticket at a time and does not
know which tickets are one customer's.

## First looks

`firstLookHtml.ts`. A first look is what is sent to a reader who has not been met: a short page
and a card. There is one for each exchange with a replay: Novig, DKeX, Rothera, Kalshi and UDX from
the records shipped with the code, Crypto.com's exchange from the tape kept on the service.

| Address | What it is |
| --- | --- |
| `/first/<exchange>?k=<its key>` | the page: five short sections and the notes |
| `/first/<exchange>/card?k=<its key>` | the card, 1200 by 630: the exchange, the games and tickets counted, and three numbers. A screenshot of it at that size is the image to send |

**What it gives.** Results only, from `firstFigures()`:

| Figure | From the replay |
| --- | --- |
| Retail tickets that finished at $0 | `openTallyOf(all, small).lost` over `.n` |
| Of those, ahead at some point | `.lostAheadEver` over `.lost` |
| Finish at $0 with Lock in | `.lost` less the losers of `live_back_or_limit`, over `.n` |
| Kept by customers whose team lost | `live_back_or_limit`'s `lostCash` |
| Orders and contracts for every 10 in 100 | a tenth of its `n` and `sold` |
| What it costs the winners | its `won` and `wonGaveUp` |

**What it holds back.** The full pages name the choices a customer is given and the rules a
customer can set. A first look names none of them: `FIRST_LOOK_HELD` lists the words, and
`tests/sportsFirstLook.test.ts` holds every view to it. It has no ticket stories, no card to
price a position, no finished game to run, no calculator, no script and no link to another
page. It describes the one thing shown in public, cash taken off an open position with the rest
left riding, and says plainly that Lock in is more than that and that the figures count all of
it on every retail ticket. That sentence is what keeps the "with Lock in" figures honest: no
single button gives them.

**Why its own key and its own address.** A reader given `/first/novig` must not reach `/novig`
by changing the address, and a reader given `/novig` loses nothing by not having the first
look. So each first look is an entry of its own in `audiences.ts`, under `/first` and not under
the full page's address (where the full page's key would be the one asked for), and no key
opens two pages.

**Crypto.com's.** It is made for no one reader, so it says "Prepared by Atticus" and names no
platform. Its figures move with the tape: a card made today is not the card of next week.

## Novig's exchange, from its daily trade files

`/novig?k=<NOVIG_PAGE_KEY>`: the page made for Novig. The DraftKings page's twin, on Novig's
own trades. Three leagues, the NBA, NHL and NFL, and markets on a team to win a game only.

**Two sources.**

| What | Where | Key |
| --- | --- | --- |
| Every trade | `data.novig.com/reporting/trade-data/<day>/trades.csv`, one file for each Eastern day; `index.json` lists the days | none, public |
| Each game's teams, scheduled start and result | `api.novig.com/v3/history/markets/{id}` and `/v3/history/events/{id}` | Novig API key, read only |

The trade files carry ids only. The names and the result of a settled market are only in the
history, which needs a key. What the history answered is kept in
`src/sportsVenues/novigSeed/games.jsonl` (a line a market: ids, "Away @ Home", start, settled,
the two outcomes and which won). It holds nothing of the account and no key. With that file in
place the record is rebuilt from the public files alone.

**How a trade is read** (`novig.ts`, its header). Nobody sells on Novig. Every order buys an
outcome, and a taker who buys one team at 62¢ is matched with makers who buy the other at 38¢.
Each trade is in the file once for the taker and once for each maker.

- A taker's buy of a team is a ticket: that many contracts, at that price, at that moment.
  The makers' rows are not tickets.
- A holder gets out by buying the other team. So a taker's buy of the OTHER team at q is a
  price this team could really have been sold at, 1 - q, for those contracts at that moment.
  These are the only sale prices used. There is no cent taken off, as there is on DKeX,
  because here the file says which side took the price.
- A trade of less than $1 is not read, as a ticket or as a price. A quarter of the trades on
  these markets are about a quarter of a contract each, 10 to 20 cents, the same size at the
  same price many times a second for hours before a game. They are 25% of the trades and
  0.04% of the money. Counted as tickets they were six in ten of the NHL's tickets in the week
  of 8 November and made its loss rate read 76%. Without them it reads 52%.
- The fee is not in the files. Novig charges the taker 0.06 x P x (1 - P) a contract in play.
  Before the start it charged nothing through 30 November 2026 and charges 0.03 x P x (1 - P)
  from 1 December 2026. The replay counts the in-play rate on every trade, so a ticket bought
  before the start is counted as costing more than it did: up to 1.5¢ a contract through
  November, up to 0.75¢ after.

A game is counted once its market settled inside the days read, so all of its trades are in
them. `capsuleOfNovig` turns a game into the capsule the tape replay takes, so `tapeReplay.ts`
is used unchanged.

**The record.** `scripts/sportsNovigBuild.ts` downloads the day files (streamed; the kept rows
are cached), asks the history for any market not yet in the games file (only with
`NOVIG_KEY_ID` and `NOVIG_API_PRIVATE_KEY_PEM` in the environment, the names they have in Cursor's secrets; GET only, on those two paths),
replays every finished game and writes `src/sportsVenues/novigSeed/record.json`. **The service
only reads that record.** It calls Novig for nothing on this page and holds no Novig key.

```
npx tsx services/api/scripts/sportsNovigBuild.ts             # with the key: new games too
npx tsx services/api/scripts/sportsNovigBuild.ts --offline   # from the cache and the games file
```

Then commit `novigSeed/record.json` and `novigSeed/games.jsonl`. There is no button for this
one yet: a workflow would need Novig's key as a GitHub secret. Without the key the builder
still runs and leaves out the games it has no result for, and says how many.

**Checked.** In play, tickets bought at a price win about as often as the price says, over the
whole season: bought at 20¢ to 29¢, 22% won; at 40¢ to 49¢, 44%; at 60¢ to 69¢, 68%; at 80¢ to
89¢, 88%. That is what a right reading of the side and the result gives; read the wrong way
round the four would be 78%, 56%, 32% and 12%. One told ticket was traced by hand to its two
rows in the day's file.

**Limits, beyond those of the tape replay.** Every trader's trades are in the files, market
makers' among them, and nothing says which are customers'. Runs of one size at one price a
few seconds apart for days ($10 each) are in the files and are counted: nothing sets them
apart from customers. A holder getting out and a new customer on the other team are the same
row, and both are counted as tickets. Game winners in these leagues are 8% of the exchange's
contracts; combos are 46% and are not covered. No order book is published, so a ticket larger
than the trade it is priced at would need more at that price than the files show.

**The page** (`novigHtml.ts`) has the DraftKings page's eight sections and uses its helpers
(`draftkingsHtml.ts`: the card, the run over a finished game, the calculator and its script),
in Novig's words. The calculator's last box starts at 1¢ a contract. It says nothing about
whether Novig's app has a cash-out of its own. It holds back the same things as the Prospect
page, and the word "taker" is not on it.

## Rothera, from its public daily files

`/robinhood?k=<ROBINHOOD_PAGE_KEY>`: the page made for Robinhood. The DraftKings page's twin,
on the trades of Rothera, the exchange Robinhood owns with Susquehanna and sends its customers'
sports orders to. Four leagues, MLB, the NFL, the NBA and the NHL, and contracts on a team to
win a game only.

**Two sources, neither with a key.**

| What | Where |
| --- | --- |
| Every trade: time, contract, price, size | `publicfiles.rotheramarkets.com/exchange/outbound/trade_data/trades_eod_<day>.csv` (packed as `.csv.gz` from late August) |
| Every listed contract each day: volume, the settlement price, the contracts delivered | `publicfiles.rotheramarkets.com/clearing/outbound/mkt_eod_<day>.csv` |
| Each game's start, its clubs' names and its result | ESPN's public scoreboard, one league and one day at a time |

A contract is `{LEAGUE}GAME-{yy}{MON}{d}{AWAY}{HOME}-{CLUB}`, with a 1 or 2 after the clubs for
the games of a doubleheader. A contract has settled on the day its row shows contracts
delivered: at $1 it won, at $0 it lost, at 50¢ the game was a tie or void.

**What the files do not say, and what is done about each** (`rothera.ts`, its header).

- **Which way a trade went.** Read from the price with `sideOfPrints`, the reading made for
  DKeX. Rothera's book is wider than DKeX's: of the trades whose price and the other contract's
  last price add to more than $1, 95.6% add to no more than $1.03 (the record keeps the count
  in `pairs`). So a trade read as a sale is counted three cents under its price
  (`ROTHERA_SALE_UNDER`), where DKeX's is counted one cent under. If the reading is wrong and
  the trade was a buy, the price counted is still at or under the bid of a book up to three
  cents wide.
- **How far that reading is off.** `ROTHERA_READING`, measured on the 31 tapes in `tapeSeed`,
  which do publish the side, read the way Rothera is read: tickets counted 11% under the true
  count, the share that could take the whole stake back 3 points under, the cash the lock
  returns to losing tickets 8 points under, the share of losing tickets that had been ahead 2
  points under, the cash a loss limit at half returns 3 points over. The page gives these
  figures in its notes, and `tests/sportsRothera.test.ts` measures them again on every run.
- **The start, the names, who was at home.** The symbol gives the Eastern day and the two
  clubs' codes, away first. The schedule is matched on the league, the day and the two codes
  (`scheduleMatch`; the codes that differ are in `SCHEDULE_CODE`). The day either side is tried
  for the NFL only, for a game played abroad. Two games of the same pair in a day with no
  number on the symbol is no match. The start used is the scheduled one.
- **A check on the result.** A game is counted only when the schedule has it as final with the
  same winner the exchange paid on. Through 18 November 2026 three games are left out for
  this and five for having no one game on the schedule.
- **The fee.** `ROTHERA_FEE` is a flat 2¢ a contract, on the purchase and again on the lock:
  Robinhood's commission is no more than 1¢ a contract and it gives the exchange's fee as up to
  1¢. Rothera's filed schedule charges nothing, so most tickets are counted as costing more
  than they did.
- **The book.** None is published, so a lock is priced only at a trade read as a sale.
- **Who traded.** Every member. Nothing says which trades are Robinhood's customers'.

College football is listed on the exchange and left out: its club codes are the exchange's own
and could not be matched to a schedule with certainty.

**The record.** `scripts/sportsRotheraBuild.ts` reads the index of each folder, downloads the
day files it does not have (streamed; the game rows are cached), asks the schedule about every
settled game not yet in `src/sportsVenues/rotheraSeed/games.jsonl`, replays every game and
writes `src/sportsVenues/rotheraSeed/record.json`. **The service only reads that record.** It
calls neither the exchange nor the schedule.

```
npx tsx services/api/scripts/sportsRotheraBuild.ts             # new days and new games
npx tsx services/api/scripts/sportsRotheraBuild.ts --offline   # from the cache and the games file
```

Then commit `rotheraSeed/record.json` and `rotheraSeed/games.jsonl`. No key is needed, so a
daily workflow like DraftKings' (`.github/workflows/draftkings-update.yml`) could do this; none
is set up yet. A rebuild that reads fewer days or counts fewer games than the record in place
is refused (`rotheraStepsBack`).

**Limits, beyond those of the tape replay.** Game winners in these four leagues are 65% of the
contracts traded on the exchange in the days read; the rest (college football, spreads, totals,
season winners and other markets) is not covered. A game that started late is read as in play
from its scheduled start. A ticket larger than the trade it is priced at would need more at
that price than the files show.

**The page** (`robinhoodHtml.ts`) has the DraftKings page's eight sections and uses its helpers
(`draftkingsHtml.ts`), in Robinhood's words. A told ticket's lock is given as the trade's price
and the price counted three cents under it. The calculator's last box starts at 1¢ a contract,
the most Robinhood's commission comes to. It names no other exchange and no other reader, and
holds back the same things as the Prospect page.

## UDX, from its public daily files

`/underdog?k=<UNDERDOG_PAGE_KEY>`: the page made for Underdog, and `/first/underdog?k=<UNDERDOG_FIRST_KEY>`
(with `/first/underdog/card`): its first look. The Robinhood page's twin, on the trades of UDX,
the exchange Underdog runs. Six leagues: the NFL, college football, MLB, the NBA, the NHL and
the WNBA, and contracts on a team to win a whole game only.

**The source.** No key, no account, GET only. A list of the files is at
`cftc-public-reports.underdogfantasy.com/manifest.json`, two a day, each one JSON list of flat
rows (plain and `.gz`).

| What | In the list as |
| --- | --- |
| Every trade: contract, time to the nanosecond on the Eastern clock, price in whole cents, contracts to a hundredth | `reports.trade_data[]` |
| Every listed contract each day: the contracts traded in the day and the open interest at its end | `reports.market_data[]` |
| Each game's start, its clubs' names and its result | ESPN's public scoreboard, one league and one day at a time (the reader made for Rothera; college football is asked for twice, once for each division) |

A game is the two winner contracts of one event:
`UDX{LEAGUE}GAMEWIN_{AWAY}{HOME}{yy}{MON}{dd}[{HHMM}]_{CLUB}`, the day and the scheduled start
Eastern. College football is `NCAAMFB`. The time sets the two games of a doubleheader apart.

**What the files do not say, and what is done about each** (`underdog.ts`, its header).

- **Who won.** The market file has no result. The winner is the schedule's, and nothing in the
  files can bear it out: a game's last trade is often before its end. A game is counted once
  the schedule has it as final and the market file shows both its contracts paid out, so that
  none of its trades is in a file not yet read. The market file lists a contract on a day it
  traded and on a day it ended with open interest, so paid out reads two ways: a row of the
  game's day or later with open interest at zero, or no row at all in a later day's file.
- **Which side started a trade.** Read from the price exactly as Rothera's is
  (`capsuleOfRothera`), and a lock is counted three cents under a trade read as a sale
  (`UNDERDOG_SALE_UNDER`): of the trades whose price and the other contract's last price add to
  more than a dollar, 96 in 100 add to 101, 102 or 103 cents. The record keeps the count
  (`pairs`). How far the reading is off where the truth is published is `ROTHERA_READING`.
- **The clubs.** The exchange's codes are the schedule's own but for the ones in
  `SCHEDULE_CODE`, each read off games where the other club and the day matched. This is what
  lets college football be counted here, where on Rothera it could not be.
- **What a combo is made of.** A combo is a number (`UDXCOMBO-...`) with no legs. Combos are
  61% of the exchange's trades and 40% of the money traded, and are counted and not replayed.
- **The book.** There is none, so a lock is priced only at a trade.
- **Who traded.** Every participant. Nothing says which trades are Underdog's customers'.
- **Prices at the ends.** A trade at 0 or 100 cents is a price under half a cent from either
  end, rounded. It is passed over and counted (`edge`).

**The fee.** `UNDERDOG_FEE` is 7% of the price times one minus the price, on the purchase and
again on the lock: UDX's fee on an order that takes the price, at most 1.75¢ a contract. An
order left resting has paid a quarter of that since 11 September 2026, so a ticket filled that
way is counted as costing more than it did. **This is read from UDX's fee schedule as others
report it, not from the schedule itself** (its legal page did not load without a browser), and
the page says so. Check it against the schedule before the figure is leaned on.

**The record.** `scripts/sportsUnderdogBuild.ts` reads the list, downloads the day files it
does not have (streamed, a row at a time; the game rows are cached), asks the schedule about
every played game not yet final in `src/sportsVenues/underdogSeed/games.jsonl`, replays every
game and writes `src/sportsVenues/underdogSeed/record.json`. **The service only reads that
record.** It calls neither the exchange nor the schedule.

```
npx tsx services/api/scripts/sportsUnderdogBuild.ts             # new days and new games
npx tsx services/api/scripts/sportsUnderdogBuild.ts --offline   # from the cache and the games file
```

Then commit `underdogSeed/record.json` and `underdogSeed/games.jsonl`. No key is needed. There
is no daily workflow for it yet. A rebuild that reads fewer days or counts fewer games than the
record in place is refused (`underdogStepsBack`). A full first read is about 3 GB of downloads.

**What the record holds beside the replay.** `exchange` (every trade, the combos, every whole
game's winner, and the six leagues' winners, each as trades, contracts and dollars at the
trade's price), `whole` (the two files held against each other, a contract and a day at a
time), and the games left out by kind: not played or not final, not yet paid out, not on the
schedule as one game, listed twice, never traded, no winner.

**The page** (`underdogHtml.ts`) has the Robinhood page's eight sections in Underdog's words.
Its notes say where the result comes from, what share of the exchange is combos, and where the
fee was read. Section 8 asks for a sixth thing the public files cannot give: what each combo is
made of. The calculator's last box starts at 1.5¢ a contract. It names no other exchange and no
other reader, and holds back the same things as the Prospect page.

## Kalshi, from its public trade data

`/first/kalshi?k=<KALSHI_FIRST_KEY>` and `/first/kalshi/card`: a first look made for Kalshi, and
nothing else. There is no full page for Kalshi. Four leagues, the NFL, the NBA, the NHL and MLB,
and markets on a team to win a game only.

**Two sources, neither with a key.** GET only.

| What | Where |
| --- | --- |
| The settled markets of a series, with each market's result and the contracts traded on it | `api.elections.kalshi.com/trade-api/v2/markets?series_ticker=<KXNFLGAME, KXNBAGAME, KXNHLGAME, KXMLBGAME>&status=settled` |
| Every trade of a market: time to the microsecond, price, size, and which side took the price | `/markets/trades?ticker=<market>`, and `/historical/trades?ticker=<market>` for the older ones |
| The fee of a series | `/series/<series>`: `fee_multiplier` times 0.07 × price × (1 − price) a contract |
| Each game's start, its clubs' names and its result | ESPN's public scoreboard, one league and one day at a time (the reader made for Rothera) |

A game is one event with two markets, one for each club:
`KX{LEAGUE}GAME-{yy}{MON}{dd}[{HHMM}]{AWAY}{HOME}[G1|G2]-{CLUB}`. Baseball carries the scheduled
start and a G1 or G2 on the games of a doubleheader.

**How a trade is read** (`kalshiTape.ts`, its header). Each market is a Yes and a No on one
club. Selling a Yes and buying a No are the same order on Kalshi's book, and the feed gives the
side of the order that took the price. So nothing is read from the price, which is what sets
this record apart from DKeX's and Rothera's.

- **A ticket.** An order that took the price on the Yes side of a club's market: that many
  contracts, at that price, at that moment.
- **A price a holder was paid.** An order that took the price on the No side of that market: a
  Yes sold to a resting buyer. These are the only prices a lock is counted at, and nothing is
  taken off them.
- **One order, several fills.** Fills of one microsecond on one side of one market are one
  order filled against several resting ones. They are one ticket at the order's average price,
  rounded up; as a price a holder was paid they are kept at the lowest of them. On the game
  this was checked on (LAC at BAL, 16 November 2026) no microsecond had fills on both sides.
- **Tickets not counted.** A club backed by taking No on the other club's market. A holder of a
  Yes who gets out is on the No side too and nothing tells the two apart, so those orders are
  not tickets and the count is under the true one.
- **Block trades** are left out and counted (`exchange.blocks`).
- **Trades of every size are kept.** On Novig trades under $1 are left out. Here an order of
  about $1 is what a customer who asks for a dollar's worth is filled at, and leaving them out
  was tried on one game: the share of retail tickets finishing at $0 did not move (60.8%), and
  the share finishing at $0 with Lock in moved from 2.8% to 2.2%.
- **The start, the names, who was at home.** `kalshiScheduleMatch`: the league, the Eastern day
  and the two clubs, whichever the ticker writes first; home and away are the schedule's word.
  The codes that differ are in `SCHEDULE_CODE`. The day either side is tried for the NFL only.
  A doubleheader's games are told apart by their number, or by the start the ticker carries.
- **A check on the result.** A game is counted only when Kalshi paid $1 on one club and $0 on
  the other and the schedule has the game as final with the same winner.
- **A check that a market is whole.** The trades kept for a market must add to the contracts
  Kalshi gives for it (`volume_fp`), to the hundredth of a contract. A market that was open
  when Kalshi moved its older trades has some under `/markets/trades` and all of them under
  `/historical/trades`; both are read and the trades are told apart by their id. A game with a
  market that is not whole is not counted (`short`).
  In the first build two markets were not whole, both of NFL games of 13 September 2026
  (`KXNFLGAME-26SEP13ARILAC-LAC`, 11 contracts short of 11,217,505.77, and
  `KXNFLGAME-26SEP13MIALV-LV`, 7 short of 3,797,806.98). Read again by hand, both lists gave
  the same trades. Their two games are not counted, and each build asks for them again.
- **The fee.** Each league at its series' own: `KALSHI_FEES` is what they were when the record
  was first built, and the build reads them again.
- **Who traded.** Every trader. Nothing public says which trades are customers'.

**The record.** `scripts/sportsKalshiBuild.ts` lists the settled markets, asks the schedule
about every game `src/sportsVenues/kalshiSeed/games.jsonl` does not have as final, reads the
trades of every market it does not have whole in its cache, replays every game and writes
`src/sportsVenues/kalshiSeed/record.json`. **The service only reads that record.** It calls
neither Kalshi nor the schedule.

```
npx tsx services/api/scripts/sportsKalshiBuild.ts             # new games
npx tsx services/api/scripts/sportsKalshiBuild.ts --offline   # from the cache and the games file
```

Then commit `kalshiSeed/record.json` and `kalshiSeed/games.jsonl`. Kalshi allows four reads
of trades a second, and a read is 1,000 trades: the first build read 43,730,372 trades and
took about three and a half hours. The build spaces its reads out (`--per-second`) and asks again
when one is refused. A rebuild that ends earlier, starts later or counts fewer games than the
record in place is refused (`kalshiStepsBack`).

**How far back.** Kalshi's list of settled markets reaches back about two months (to 11
September 2026 when the record was first built). Older games are under `/historical/markets`:
the same code would read them, at about three and a half hours for two months like these. A
game in the games file stays in the record after it leaves the list.

The play history (`src/sportsVenues/playHistory.ts`) reads bars, not trades, and holds the
NFL's 2025 season from that older list. `sportsKalshiBuild.ts --older` lists it, asks the
schedule for each game's start and result the same way, and writes the games to
`src/sportsVenues/playHistorySeed/olderGames.jsonl`, reading no trades. Those games are in
neither the games file nor the record; `scripts/sportsPlayHistoryBuild.ts` reads both files.

```
npx tsx services/api/scripts/sportsKalshiBuild.ts --older --leagues NFL --from 2025-09-01 --to 2026-02-28
npx tsx services/api/scripts/sportsPlayHistoryBuild.ts
```

**The first record (built 20 November 2026).** 1,111 games listed, 1,102 counted (NFL 145, NBA
288, NHL 405, MLB 264), from 11 September to 18 November 2026. Not counted: 3 the schedule has
no one game for, 2 it does not bear out, 2 settled with no winner, 2 with a market that is not
whole. 43,730,372 trades for 7,117,996,741 contracts, in 33,227,501 orders, 26,992,444 of them
on the Yes side. No block trade.

**Limits, beyond those of the tape replay.** College games, combos, spreads, totals and every
other market are not covered. Preseason games are counted with the rest. A game that started
late is read as in play from its scheduled start. A ticket larger than the trade it is priced
at would need more at that price than the feed shows. Kalshi's terms for the reuse of its
market data have not been read: the first look is made to be sent to Kalshi, of its own data.

## Combos on Crypto.com's exchange, kept and replayed

`/lockin/combos?k=<LOCK_IN_INTERNAL_KEY>`: the two standing rules, stake back and the loss
limit, replayed on the combo tickets bought on Crypto.com's exchange. Internal only. No reader's
page shows it or links to it.

**What the exchange publishes, and for how long.** All from `api.crypto.com/fcm/v1/public`,
with no key, as read on 16 November 2026:

| Call | What it gives |
| --- | --- |
| `get-instruments?inst_type=EVENT_COMBO` | every combo open now (about 38,000), each with its picks and the side each was taken on (`COMBO_LIST`) and when it was made |
| `get-trades?instrument_name=<combo>` | the combo's trades: time, price, size and the taker's side. 150 at a time |
| `get-tickers?instrument_names=a,b,c` | best bid, best offer, last price and contracts traded, about 100 names a call |
| `get-expired-settlement-price` | every settlement in order: contract, $0, $1 or a part, time. About 200,000 a day |
| `get-instruments?event_symbol=<game>` | a game's contracts with their names and the game's start |

**The exchange forgets a combo the moment it settles.** Its trades answer "Invalid
instrument_name", it is gone from the list, and only its line in the settlement feed is left.
There is no public history of combos to go back over. So the record has to be kept while it
happens, and it starts the day the keeper starts.

**The keeper** (`src/sportsVenues/combosRecord.ts`, run by `scripts/sportsCombosRecord.ts`). It
calls that one host and writes one directory, a line a fact:

| File | A line |
| --- | --- |
| `combos.jsonl` | a combo: its picks and sides, when it was made, when it was first seen |
| `trades.jsonl` | a trade on a combo: id, time, price, size, taker bought or sold |
| `ticks.jsonl` | one reading, about once a minute: the picks whose bid, offer or last price changed |
| `settle.jsonl` | a settlement: contract, what it paid, when |
| `picks.jsonl` | a pick's name, game, league and the game's start |
| `state.json` | where the settlement feed was left |

A sweep reads the list of open combos, re-reads the tape of each combo whose contracts traded
or last price moved (the ticker's own time moves without a trade and is not used), takes the
settlement feed on from where it was left, and names picks not named yet. Beside it, once a
minute, it reads the books of every pick of an open combo, about 7,000 contracts in a second.
Stopped and started again it reads its own files back and writes nothing twice. The settlement
feed's own cursor skips lines that share a millisecond with the end of a page, so each page is
asked for from a millisecond before the last line read and the lines already written are
passed over.

```
npx tsx services/api/scripts/sportsCombosRecord.ts --dir /path/to/record     # runs until stopped
npx tsx services/api/scripts/sportsCombosBuild.ts  --dir /path/to/record     # then commit combosSeed/record.json
```

The keeper is not part of the deployed service. It needs a machine that stays up and a disk
(about 150 MB a night). **The service only reads the built record**,
`src/sportsVenues/combosSeed/record.json`, on start-up. `/healthz` gives the record's last
reading as `sports.combosThrough`.

### Keeping it with no hours missing

Kept on a machine that sleeps, the record has hours missing, and the replay leaves out every
ticket that crosses one (see "Breaks in the record"). The past cannot be read again, so the
only way to a whole week is a keeper that is always up from the start of it.

**The keeper for that** is the same one with `--daily` (`src/sportsVenues/combosKeeper.ts` runs
it):

- **A file a day**: `ticks-2026-11-22.jsonl` and so on, by the UTC day a line was written. A
  day that is over is compressed where it lies (`.jsonl.gz`). The replay reads both, and a
  record kept the old way as well.
- **A start reads back the last two days only**, and the keeper lets go of a combo once it has
  been gone from the exchange's list for three sweeps. What it holds is then the combos open
  now, not every combo it ever saw.
- **A sweep reads at most 4,000 tapes**, the ones that traded since they were last read first.
  A start on a Saturday night finds some 66,000 tapes it has not read; read in one sweep they
  held the settlement feed up for a quarter of an hour. Which tapes were read is kept in
  `tapes.json`, so a start after a stop does not read them all again.
- **The directory is kept under a budget** (`--budget-mb`) by removing whole days, oldest
  first, never the day it is or the day before.
- **It stops itself** (exit 3) when it holds more memory than `--max-rss-mb`, to be started
  again from its files.
- **`keeper.json`** beside the record says how it is doing: the last reading and sweep, what
  it holds, its memory, the disk used.

**Measured, 21 November 2026, a Saturday night, 67,000 combos open:** the keeper as one
process held 220 to 275 MB over 52 minutes (JavaScript heap 80 to 105 MB), a reading of 13,000 picks' books
takes under 2 seconds, a sweep of 4,000 tapes 55 seconds.

**Where it can run.** Not beside a service we already have. Each runs on a 512 MB instance,
and the cross-venue demo alone holds about 310 MB (its own process 170 to 185 MB, and the
`npm exec` and `tsx` wrappers its start command leaves running about 135 MB more). So the
keeper has a service of its own, `scripts/sportsCombosKeeperService.ts`, in a blueprint of
its own, **`render-combos-keeper.yaml`. Nothing creates it: it is a new paid service (a starter
instance and a 2 GB disk, about $7.50 a month at Render's November 2026 prices) and is made
only on the founder's word**, by New, Blueprint in the Render dashboard.

What that service answers:

| Address | What |
| --- | --- |
| `/healthz` | open. `record`: `keeping`, `starting` or `not keeping` (no reading for five minutes), then the keeper's status. No key on it |
| `/combos-record` | with the `x-combos-key` header: the files kept and their sizes |
| `/combos-record/<file>` | with the header: one file, as it lies on the disk |

Without the key (`COMBOS_KEEPER_KEY`, made by Render, 24 characters or more) the last two are
a plain 404. The record is public market data; the key is there so nobody else can make the
service send hundreds of megabytes. It reads Crypto.com's public data only, holds no venue
credential and places nothing.

**From its disk to the page.** The replay holds a whole record in memory, which that machine
does not have. So the files are copied off with the key and replayed elsewhere:

```
# every file the service lists, into one directory (the key from the service's Environment tab)
curl -s -H "x-combos-key: $COMBOS_KEEPER_KEY" https://<address>/combos-record
curl -s -H "x-combos-key: $COMBOS_KEEPER_KEY" -o ticks-2026-11-22.jsonl.gz https://<address>/combos-record/ticks-2026-11-22.jsonl.gz
npx tsx services/api/scripts/sportsCombosBuild.ts --dir /path/to/copied/record
```

**What a restart costs.** A deploy, or the keeper stopping itself for memory, is a minute or
two without a reading. The replay takes five minutes as a break, so that is not one. A longer
outage is, and the page states the hours kept either way.

**The replay** (`src/sportsVenues/combosReplay.ts`).

- **A ticket** is a taker's buy on a combo. Fills within a second are one purchase, at what
  they cost together.
- **Not a ticket**: a purchase sold again within a minute for more than was paid. The tape has
  hundreds, the same size both ways, seconds apart, about a tenth higher, over and over on the
  same combos. That is an automated account working between two prices. The purchase and the
  sale are both left out.
- **The quote** for a ticket at a reading is the product of its picks' best bids. A pick taken
  against counts for a dollar less its best offer. A pick that has settled counts for what it
  paid. A pick with no bid means no quote at that reading. The quote is taken down to the
  combo's tick of a tenth of a cent and counts from 1¢ to 99¢.
- **The fee** is the exchange's published fee on a combo, 0.07 × price × (1 − price) a
  contract, on the purchase and on each sale before settlement, nothing at settlement.
- **Stake back**: at the first reading after the purchase where selling 80% of the ticket or
  less returns what it cost, fee included, the fewest contracts that do so are sold and the
  rest ride. The replay also says how often a reading within the next five minutes no longer
  returned the stake.
- **The limit**: at the first reading where the whole ticket is worth half of what it cost or
  less after the fee, it is sold whole at that reading's quote.
- **Both**: whichever comes first, as the standing engine does it.

**Which tickets are counted.** Bought after the record began; picks' prices read within three
minutes of the purchase, and the keeper still running two minutes after it; every pick named with its game's start; no pick on a season-long
market; the last of the games started at least five hours before the record ends; and
settled. The five hours is by the schedule and not by the result, on purpose: a combo with a
missed pick settles at once and one that is still alive settles last, so counting whatever
has settled so far would count the losers first.

**Breaks in the record.** The keeper has run on a machine that sleeps, so the record has hours
missing, and the exchange keeps nothing to fill them from. The replay states this and works
round it (version 2 of the replay):

- Two readings more than five minutes apart are a break. The page says how many hours the
  keeper ran, out of how many, and in how many stretches.
- A ticket bought while the keeper was off is not on the tape the keeper has, so it is not on
  the page. A combo made and settled inside a break was never seen at all.
- A ticket is counted only if the keeper ran on, unbroken, for two minutes after it was
  bought. How it settled comes from the settlement feed, which is read from where it was left
  and is whole.
- **The rules and the holders' own sales use only tickets followed without a break**: readings
  from the purchase to five hours after the last of its games started, less five minutes. This
  is by the schedule, never by the result. A ticket that crosses a break could have reached a
  level unseen, and its holder could have sold unseen, so it is left out of both.
- What this does to the figures: they are not the week's totals, and the followed tickets lean
  to ones bought close to their games, since a long unbroken stretch is rare.

**The estimate, checked, and where it is used.** No one publishes what a maker would have bid
for a combo at each moment. But the tape has the price of every purchase and every sale, and
section 3 of the page sets each against the product at the reading before it: purchases over
the product of the picks' offers, sales over the product of their bids. A figure of 1.00 is a
trade at exactly the product.

- *Every pick in a different game*: the product is what the makers quote, both ways, before
  and during the games. **The rules are replayed on these tickets.**
- *Picks that share a game*: it is not. One pick of a game says something about another (a
  player to score 20 and the same player to score 25 is worth the second pick, not the two
  multiplied), the makers price that, and such a combo is bought above the product and, once
  the games are on, often sold far below it. Carrying the ticket's own purchase ratio forward
  was tried and checked no better against the real sales. **The rules are not replayed on
  these tickets.** They are counted for what happened to them: how they settled and what
  their holders sold. An exchange or a broker holds the quotes that would settle it.

**What holders do by hand** (section 2 of the page). The tape names no account, so this looks
only at counted tickets that are the one ticket on their combo: every sale on that combo
afterwards is that holder's. It counts the ones sold whole (every whole contract: a holder
often leaves the fraction of one), for more or for less than was paid, and the ones sold in
part with the rest kept. A sale of part is what stake back does.

**What a combo costs to turn round.** The table by number of picks has what a ticket would
sell for at the first reading after it was bought, on each dollar paid, fee included both
ways. It is the picks' spreads multiplied together plus two fees, and it is far more than on
a single contract. Stake back has to climb out of that before it can return anything.

**What it cannot say.** Whose customers these are (the tape is the whole exchange), how many
of them would set a rule, how small a part of a ticket a maker will quote, what a broker's
own app lets its customer do, or anything about the rules on combos whose picks share a game.
A trade made in the seconds before a combo settles can be missed, since tapes are read about
every half minute and the exchange stops giving them at settlement.

**The record as built on 22 November 2026.** From 16 November 5:33 PM ET to 21 November
8:31 PM ET, 2,942 readings. **The keeper ran 48.5 of those 123.0 hours, in 30 stretches.** One
stretch is long (the night of Monday 16 November, about 11 hours); the others run from a
quarter of an hour to four hours; the longest gap is 34.8 hours. 527,200 purchases are on
the tape the keeper has. 225,990 are counted, $16,093,599 paid, 84.4% finished at $0. 102,367
were bought with no reading at the purchase or the keeper stopping within two minutes, and
are left out. 118,407 counted tickets have every pick in a different game; 16,619 of those
were followed without a break, and the rules are replayed on those. The check: tickets with
every pick in a different game were bought at 0.99 times the product of the offers and sold
at 1.00 times the product of the bids (half of the sales between 0.96 and 1.03, 17,264
sales); combos whose picks share a game were bought at 1.07 times and sold at 0.98 times,
half of the sales between 0.82 and 1.02. The figures a reader needs are in
`docs/sports-venues-study-guide.md`, section 12.

The first record, one night (16 November, 609 readings, 50,981 tickets counted, 88% at $0),
is replaced by this one. Its figures for the rules were close to these: 57% of the tickets
that finished at $0 had been worth more than was paid (60% now), and 10% ended with nothing
under both rules (9.6% now).

## Combos on Kalshi, a day read back

`/lockin/combos/kalshi?k=<LOCK_IN_INTERNAL_KEY>`: the same replay on the combos bought on
Kalshi on one day. Internal only. The Crypto.com view links to it and it links back.

**Why Kalshi can be read back.** Kalshi keeps a combo after it settles: its market, its picks,
its trades and each pick's best bid and offer by the minute can all still be asked for. So a
day is read whole, with no hours missing, and nothing has to be kept as it happens.

**What is read**, all from `api.elections.kalshi.com/trade-api/v2`, GET only, no key:

| Call | What it gives |
| --- | --- |
| `/markets/trades?min_ts=&max_ts=` | every trade of the exchange in an hour: market, time to the microsecond, contracts, price, the taker's side. A combo's ticker begins `KXMVE` |
| `/markets?tickers=` | a combo's market: its picks and the side each was taken on, how it settled and when. And each pick's market: its name, its event, when it was expected to be decided, how it settled |
| `/markets/candlesticks?period_interval=1` | each pick's best bid and offer at the end of every minute |
| `/series/KXMVECROSSCATEGORY` | the fee on a combo: 0.07 × price × (1 − price) a contract |

**The build** (`scripts/sportsKalshiCombosBuild.ts`, cache in a directory of its own so a stop
loses at most the hour being read):

```
npx tsx services/api/scripts/sportsKalshiCombosBuild.ts --from 2026-11-15T05:00:00Z --cache /path/to/cache
```

It reads every trade for 29 hours from `--from` (a Sunday from midnight ET, and five hours
after it for the late games to settle), counts every combo's purchases and sales, and follows
**one combo in 10**, chosen by a hash of its ticker, which knows nothing of the combo but its
name. The day's totals on the page are of every combo; every other figure is of the sample.
The read is about 28,000 requests at Kalshi's public rate and takes about three hours.

**How the day is handed to the replay** (`src/sportsVenues/kalshiCombos.ts`). It is the same
replay as Crypto.com's (`combosReplay.ts`), given a reading a minute:

- **A ticket** is a taker's buy on a combo's market. The fills of one microsecond on one combo
  are one purchase.
- **Counted**: bought in the 24 hours, every pick expected to be decided before the read ends
  (the exchange's own schedule time, not the result), and settled.
- **The game a pick is of** is read from its event: `KXNFLSPREAD-26NOV15BUFNYJ` and
  `KXNFLGAME-26NOV15BUFNYJ` are the same game. A pick that is not a game between two sides (a
  coin's price at a time, an index, a tournament, an election: 1,570 of the 23,874 picks that
  day) is filed with every other such pick, so a combo holding two of them counts as sharing a
  game and the rules are not replayed on it.
- **The quote** is the product of the picks' best bids at each minute's end, counted from 1¢ to
  99¢. Combos on Kalshi trade under 1¢; a rule never acts on a quote under 1¢, so the limit
  on a ticket bought for under about 2¢ does not close it. That leaves the rules doing less
  than they might, not more.
- **The rules** are replayed, as on Crypto.com, only on tickets whose picks are all in
  different games, and the estimate is checked the same way against the day's real purchases
  and sales (section 3 of the page).

**What it cannot say.** It is one day and a sample of it. It is the whole exchange: Kalshi's
own app and every broker that sends orders to it. It cannot say how many holders would set a
rule, or what a maker would quote for part of a ticket.

**Two things the page states about the day, because the figures lean on them.**

- *One combo, counted many times.* Most combos are bought once or twice; a few are bought by
  thousands. A sample of one combo in ten holds such a combo at ten times its weight or not at
  all. The record carries the sample's most-bought combo and the main figures without it
  (`most`), and the page gives both.
- *The kind of day it was.* The record carries how the picks did against their prices at the
  start of the day, each pick counted once for every purchase that holds it (`cameIn`). A
  combo multiplies any difference, so on a day the favourites come in holders as a group get
  back far more than they paid and selling early costs them, and on a day the favourites lose
  it is the reverse. The page says which kind of day it reads and tells the reader not to
  take one day's dollars as what the rules earn or cost.

**The record as built on 22 November 2026: Sunday 15 November 2026, midnight to midnight ET.**

- Every combo on the exchange that day (measured, nothing sampled): 20,919,634 trades,
  5,165,512 of them on combos; 4,081,410 purchases of combos for $119,807,183 before fees;
  857,808 sales back for $79,743,973.
- The sample: 229,986 combos, 412,755 purchases, 357,419 counted (54,961 had a pick due
  after the read ends, 375 were sold again within a minute for more). $12,121,534 paid.
- 79.5% finished at $0. 53% have picks that share a game (86.5% at $0), 47% have every pick
  in a different game (166,863 tickets, 71.7% at $0).
- The most-bought combo (the Rams, Seattle and San Francisco to win): 15,750 tickets,
  $1,128,844 paid, and it came in. Without it 83.2% of tickets finished at $0, and 79.1% of
  those with every pick in a different game.
- It was a day the favourites came in: the picks held were priced to come in 67.2% of the
  time and 75.7% did. Held to the end the sample got back 144¢ on each dollar paid.
- The check: tickets with every pick in a different game were bought at 1.01 times the
  product of the offers and sold at 1.01 times the product of the bids (half of the sales
  between 0.99 and 1.03, 45,013 sales). Combos whose picks share a game were bought at 1.22
  times.
- The rules, on the 166,863: of the tickets that finished at $0, 60.7% had been worth more
  than was paid (the same without the most-bought combo) and 20.8% double. Stake back
  reached on 62.1%; 55.8% of those then finished at $0; for 53.1% the chance was gone again
  within five minutes. The limit closed 60.0%; 81.4% of those then finished at $0 and 18.5%
  went on to pay $1. End with nothing: 71.7% held, 37.0% with stake back, 22.9% with the
  limit, 14.6% with both (16.1% without the most-bought combo).
- Holders by hand: of 176,893 tickets alone on their combo, 31,440 were sold whole before
  the end (17.8%), 16,708 of them for more than was paid; 463 were sold in part.

## Storage and ops

One JSONL file per UTC day under `SPORTS_VENUES_DATA_DIR`, one line per snapshot (every listing's
two sides, sizes, fee, start; health per venue). The in-memory history keeps
`SPORTS_VENUES_WINDOW_HOURS` (72 on its own, 24 on the BTC curve service) as compact
points (`[awayBid, awayAsk, homeBid, homeAsk, feeTheta, awayBidQty, awayAskQty, homeBidQty, homeAskQty]`
per game and venue, then the share of winnings and the fixed fee where a venue charges them, plus starts). A source that does not answer within
`SPORTS_VENUES_SOURCE_DEADLINE_MS` (45 s) is marked down for the cycle and the cycle goes on.

The holder's count (§5) is a running total, not a window: `holder-count.json` beside the day
files, a few KB, rewritten (to a temporary name, then renamed) after every snapshot. It holds,
per venue, league and phase, the sums the section's means are made of, and the time of the last
snapshot counted, so a snapshot is never counted twice. On a boot it is read back and any
snapshot in the reloaded window newer than its last is added, which also fills it from snapshots
taken before it existed. It is derived data: the day files are the record. If the file is lost
or unreadable it starts again from the window and `/healthz` says so.

Every day is kept. Nothing is deleted unless `SPORTS_VENUES_RETAIN_DAYS` is set to a whole number
of days; unset, empty, `0`, `all` and `none` keep everything, and a value that cannot be read
keeps everything and says so on `/healthz`. One hour after a UTC day ends its file is gzipped to
`snapshots-YYYY-MM-DD.jsonl.gz` (verified against the original before the original is removed);
the boot reload reads both forms. `/healthz` carries a `data` block (bytes, day files, oldest and
newest day, retention, whether the last write landed) and, with `SPORTS_VENUES_DISK_BUDGET_MB`
set, how full the budget is and a warning past 80%. The budget deletes nothing. The same code
keeps the BTC curve's files; `docs/btc-curve-report.md` has the detail.

Endpoints: `/` (page, auto-refresh at the interval), `/api/report` (the page's data), `/api/latest`
(the raw snapshot), `/api/crossings` (see "The crossings replay"), `/replay` and `/api/replay`, `/lock` and `/api/lock` (`game=<key>|away` or
`|home`, `n=` contracts, `paid=` cents), `/healthz` (no token). With `SPORTS_VENUES_TOKEN` set, the page and JSON need
`?k=<token>`. `/prospect` needs `?k=<PROSPECT_PAGE_KEY>`; `/draftkings` needs `?k=<DRAFTKINGS_PAGE_KEY>`; `/novig` needs `?k=<NOVIG_PAGE_KEY>`; `/robinhood` needs `?k=<ROBINHOOD_PAGE_KEY>`; `/underdog` needs `?k=<UNDERDOG_PAGE_KEY>`; `/first/novig`, `/first/draftkings`, `/first/cryptocom`, `/first/robinhood`, `/first/kalshi` and `/first/underdog` (and `/card` under each) need their own `?k=<NOVIG_FIRST_KEY>`, `<DRAFTKINGS_FIRST_KEY>`, `<CRYPTOCOM_FIRST_KEY>`, `<ROBINHOOD_FIRST_KEY>`, `<KALSHI_FIRST_KEY>`, `<UNDERDOG_FIRST_KEY>`; `/lockin`, `/lockin/lock` and `/lockin/api` need `?k=<LOCK_IN_INTERNAL_KEY>`
(`game=past:<event>|away` or `|home` with `at=<ms>` for a finished game); `/lockin/engine` the same key. `/standing/v1/...` needs a partner's key in a header (see "The standing engine").

Env: `SPORTS_VENUES_PORT` (8870), `SPORTS_VENUES_DATA_DIR`, `SPORTS_VENUES_INTERVAL_SEC` (60),
`SPORTS_VENUES_TOKEN`, `SPORTS_VENUES_RETAIN_DAYS` (unset: keep every day),
`SPORTS_VENUES_DISK_BUDGET_MB` (unset: no budget), `SPORTS_VENUES_HORIZON_DAYS` (3),
`SPORTS_VENUES_WINDOW_HOURS` (72), `SPORTS_VENUES_CRYPTOCOM_FEE` (`flat`, or `weighted`),
`PROSPECT_PAGE_KEY` (unset: the reader's page is off), `LOCK_IN_INTERNAL_KEY` (unset: the internal pages are off), `DRAFTKINGS_PAGE_KEY` (unset: DraftKings' page is off), `NOVIG_PAGE_KEY` (unset: Novig's page is off), `ROBINHOOD_PAGE_KEY` (unset: Robinhood's page is off), `UNDERDOG_PAGE_KEY` (unset: Underdog's page is off), `NOVIG_FIRST_KEY`, `DRAFTKINGS_FIRST_KEY`, `CRYPTOCOM_FIRST_KEY`, `ROBINHOOD_FIRST_KEY`, `KALSHI_FIRST_KEY`, `UNDERDOG_FIRST_KEY` (unset: that first look is off),
`SPORTS_STANDING_PARTNERS` (unset: the partner API is off), `SPORTS_STANDING_POLL_SEC` (3), `SPORTS_STANDING_FEED` (`off`: no price feed), `SPORTS_STANDING_FINE` (`off`: no fine record), `SPORTS_STANDING_FINE_KEEP_DAYS` (30),
`NOVIG_PUBLIC_HOST`, `PROPHETX_PUBLIC_HOST`, `CRYPTOCOM_PUBLIC_HOST`, `POLY_US_REST_BASE`, `KALSHI_REST_BASE`.

The gaps table plots at most 240 points per game and venue, evenly spread over the window; the
mean, the maximum, the last value and `n` are over every snapshot. The report is built once per
snapshot and served from that until the next.

### On the BTC curve service

Production serves this page from the BTC curve service, at `/sports`, with its JSON at
`/sports/api/report` and `/sports/api/latest`, behind `BTC_CURVE_TOKEN` (`?k=<token>`), with a
line of links to the BTC curve and BTC pairs pages. The crossings replay is at
`/sports/api/crossings` under the same key, and the edge scorecard at `/scorecard` runs it over
the last 7 days (`docs/btc-curve-report.md`, "The edge scorecard"). The Lock in replay and the
lock are not served under that key and the board does not link to them: whoever holds the curve
key sees the board and the crossings only.
The reader's page is at `/prospect` under `PROSPECT_PAGE_KEY` and the full tables at `/lockin`
under `LOCK_IN_INTERNAL_KEY`, on the same service ("Pages with a key of their own"
above). It is on by default; `BTC_CURVE_SPORTS=off`
(or `0`) turns it off. The `SPORTS_VENUES_*` settings above apply, except the port and the token,
which are the curve service's. The files go under `<BTC_CURVE_DATA_DIR>/sports` and follow
`BTC_CURVE_RETAIN_DAYS` unless `SPORTS_VENUES_RETAIN_DAYS` is set. `/healthz` on the curve
service carries a `sports` block: `warm`, `at`, `games`, `cycles`, `historyPoints`,
`windowHours`, `reload`, `venuesNotAnswering`, `venueNotes` (a venue that answered but left
games off, and why), `listed` (games each venue is on in the latest snapshot), `lastError`,
`holderCount` (snapshots counted in §5, since when, the last one, and a note if its file could not be used), `tape` (games being recorded and their trades, games closed, how many with a result, how many were copied in from the code, the last pass, and any fault in words), `data` (the same block as above for
the sports files) and, if the sports part ever fails outside a cycle, `mountError` in words. A
sports fault never reaches the BTC routes: the page answers 500 on that request and the fault
is on `/healthz`.

It holds 24 hours in memory there, not 72, because the process has 512 MB for everything.
Measured 11 November 2026 in a 512 MB, half CPU group: the full BTC window and three gzipped
days plus today of sports snapshots (43 games) reloaded, both loops polling the venues, every
page and JSON route opened in 15 rounds. With 24 hours: 305 MB at the peak, about 250 MB at
rest, nothing killed. With 72 hours: 394 MB at the peak, about 320 MB at rest, and a weekend
slate is larger, so 72 is not the default there. The disk keeps every snapshot either way.

Run locally: `npx tsx services/api/scripts/sportsVenuesReportService.ts` then open
`http://localhost:8870/`.

## What it does not do

- No model, no fair value, no sharp-book reference. The consensus is the venues' own mean.
- No spreads, totals, props or player markets; game winners only.
- No polymarket.com (offshore; not a venue for a CFTC-only trader), no aggregator feed, no venue
  that needs an account or a key to read.
- No depth beyond the best level. A cross or a saving is shown at that size.
- No placement, no credentials, no account state.

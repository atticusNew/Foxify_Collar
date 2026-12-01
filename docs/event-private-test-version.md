# Lock in: the private test version

Built 24 November 2026. Crypto contracts and combos were added the same day, and the shadow run on 26 November. On 29 November the shadow run began to see NHL games and to count what it had been passing by; that is run 2 (see "Run 2"). For the founder and whoever operates the event services. Not for partners.

## What it is

Every feature of Lock in on one venue, on live prices, with a paper account. It sits on the service behind `event.earnandprotect.xyz` at `/lab` and answers the operator only. The public demo on the same host is unchanged.

You can: pick a game or a crypto contract, buy a ticket, build a combo, lock in by hand, set stake back, set a stop loss, set both, change or cancel a rule, pause every rule, start the account over, and take the record away as files.

The venue is Kalshi. Three kinds of ticket:

- **Game winners**: NFL, NBA, NHL and MLB.
- **Crypto**: Bitcoin and Ethereum, "at or above a price" at the next hour and at 5 PM New York time, and "up or down over 15 minutes". Either side can be bought.
- **Combos**: 2 to 5 game winners in different games, as one ticket.

Prices, sizes, fees, start times and results are Kalshi's, read from its public market data. No key is used and no order is sent anywhere.

## How to open it

1. Go to `https://event.earnandprotect.xyz/operator` and sign in with the operator token of that service (`EVENT_X_ADMIN_TOKEN` on `atticus-event-demo-cross-venue`).
2. Open "Private test version" on the page you land on, or go to `/lab`.

Without the sign-in a browser is sent to `/operator` and a script gets a 403. The demo's access code does not open it. It is not listed on `/healthz` and no public page links to it.

## What is real and what is paper

| Real | Paper |
| --- | --- |
| The games, the order book and its sizes | The balance (starts at $1,000) |
| Kalshi's fee, to its own rounding | The fill: taken from the book on a second read, with nobody ahead of you |
| The scheduled start, from Kalshi's schedule entry | |
| The result | |

A real order would arrive a little later than the second read does, could sit behind an order that got there first, and would move the book for the next one. Each fill on the record carries the reading the rule fired on and the reading it was filled on, so that gap can be measured instead of assumed.

## How each order fills

| Order | Rule |
| --- | --- |
| Buy | The offers within 2 cents of the best. The most contracts the money buys. Refused if the book now gives fewer than the quote showed. |
| Lock in by hand | The buyers within 2 cents of the best, for the size shown. Refused if it would now return less than the page showed. |
| Stake back | When the price reaches the level, the book is read again and the fewest contracts that return what is still at risk are filled, all or none. If the book no longer returns it, nothing fills, the miss is counted and the rule keeps watching. |
| Stop loss | When the price falls to the level and stays there for the wait chosen (0 to 300 seconds), the book is read again and the whole ticket is filled down to 2 cents under the price seen. What does not fill is tried again on the next reading. |

Limits to know, stated plainly:

- A stop loss fills what the buyers in the book will take. In a fast fall that is less than the level says.
- The rules act only on prices from 5 cents to 95 cents. Under 5 cents a stop loss does nothing.
- On a game, the rules act from the scheduled start, in play, not before. On a crypto contract they act from the moment they are set. On a combo they act on the last leg (see Combos).
- One rule on a ticket. Setting it again replaces it. A lock by hand ends it.
- "At risk" is what the ticket cost less the cash already taken out of it. Rules are set on that, so stake back on a ticket that was part locked returns the rest.
- A stop loss the price is already under is refused. A stake back the price is already at is allowed, says so before it is set, and locks on the next reading.
- A stop loss's wait counts only readings that followed one another. After a stretch with no reading (more than 15 seconds, or a restart) the wait starts again, and the record says so (`rule_wait_again`). The ticket's own rule line in the History says so too ("its wait started again once after a gap in the readings"), and the shadow run's page counts them.
- If Kalshi answers "too many requests", nothing is asked of it for 5 seconds, doubling to a minute while it keeps saying so. Reads that were already on their way when it said so, and are refused too, are the same refusal: they do not lengthen the wait and are not counted a second time. No rule acts while prices are not being read.
- Every such answer, and every stretch in which the prices of open tickets were not read, is written down with the tickets whose rule was acting at the time (see Gaps in the readings).
- A rule ends 30 hours after it is set if nothing happened.

## Crypto

The Markets tab lists, for Bitcoin and Ethereum, the next two closing times of the "at or above" contracts (the six prices nearest to even at each) and the 15-minute contract that is open. A contract is listed while its price is from 5 cents to 95 cents and it closes within about a day, and not in its last minute.

- Each is one Kalshi market with a Yes side and a No side. The No side is a ticket of its own here, read from the same order book turned over: the buyers of No are the book's No orders, the offers of No are its Yes buyers.
- Buying, locking, stake back and the stop loss work exactly as on a game, on the real book and fee.
- There is no scheduled start, so a rule counts prices from the moment it is set.
- The 15-minute contracts are the quickest way to see a rule fire and a result come in: about a quarter of an hour from buy to result.

## Combos

On the Markets tab, "Build a combo", tap a team in 2 to 5 different games, then get the price.

**The price is an estimate.** Kalshi trades combos by quote and has no order book for them, so there is nothing to fill against. The price here is the picks' best offers multiplied together, times 1.01. That 1.01 is measured: on Kalshi's combos across different games on 15 November 2026, the middle one of 189,282 was bought at 1.010 times that product, and half of them between 0.986 and 1.069 (`services/api/src/sportsVenues/kalshiCombosSeed/record.json`). The fee is the combo series' own. The record marks every combo purchase as an estimate.

**Lock in is on the last leg**, as in the original demo. While more than one pick has no result yet there is no market to lock in, and none is offered. When one pick is left and the others have won:

- The ticket is read on that pick's market, in play or before its game starts.
- A lock is made in that market, on the other side of the last pick. One contract of the combo and one of the other side pay $1 between them whichever way the game goes. This is the real book and the real fee of that market.
- The amounts are the same as on a single ticket. The cash is not: what the lock costs leaves the balance when it fills, and the $1 a contract comes back at the result. The page shows both figures on every lock: what it locks, and what it sets aside until the result.
- A lock the balance cannot carry is refused. A rule that cannot be funded misses, says why on the record, and keeps watching.
- At low prices the set-aside is large. Locking a ticket whose last pick is at 8 cents costs 92 cents a contract until the result. That is a real property of locking through the last game, not of this page.

**Rules on a combo.** Stake back and the stop loss can be set at any time. Before the last leg the rule waits. When the last leg is reached it is set again on that pick's price and fee, and it counts prices from that moment, without waiting for the last game to start: by then the ticket has already moved from what it cost. If the price is already at the stake back level, it locks on the next reading. If a pick loses first, the combo is lost and the rule ends with it.

Limits, stated plainly:

- No lock and no price before the last leg. A combo that loses on an early pick loses whole.
- Game winners only, one pick from a game. No same-game combos (Kalshi's cost far more than the product: 1.22 times, measured the same day) and no crypto picks.
- A combo is priced from 1 cent to 90 cents a contract.
- The last leg is found when Kalshi settles the other picks, which is some minutes after those games end. Results are read every 30 seconds.
- A pick that Kalshi settles between nothing and $1 (a level game) counts for its share in this paper account, and leaves no last leg to lock. Kalshi's own rule for a combo with such a pick was not read.

The rules themselves are the engine's own (`services/api/src/sportsVenues/standing.ts`), the same code the standing engine runs for a partner. The engine calls the stop loss a "loss limit"; the page says "stop loss".

## Caps and switches

| Setting on `atticus-event-demo-cross-venue` | What it does | Default |
| --- | --- | --- |
| `EVENT_X_LAB` | `off` takes the test version away: every address answers 404 | on |
| `EVENT_X_LAB_CASH` | the paper balance a new account starts with, dollars | 1000 |
| `EVENT_X_LAB_MAX_STAKE` | the most one ticket may cost, dollars | 500 |
| `EVENT_X_LAB_MAX_OPEN` | the most tickets open at once (1 to 50) | 20 |
| `EVENT_X_LAB_EVERY_SEC` | how often the books of the tickets held are read (1 to 60) | 3 |
| `EVENT_X_LAB_SERIES` | Kalshi game series listed, comma separated | `KXNFLGAME,KXNBAGAME,KXNHLGAME,KXMLBGAME` |
| `EVENT_X_LAB_CRYPTO` | Kalshi crypto series listed, comma separated; `off` lists none | `KXBTC15M,KXBTCD,KXETH15M,KXETHD` |
| `EVENT_X_LAB_DIR` | where its files are kept | `lab` beside the ledger, `/var/data/lab` |

Nothing has to be set for it to work.

On the page: **Pause** stops every rule from acting while prices are still read and locks by hand still work. **Start over** (Data tab) puts the account as it stands aside in a dated file and opens a new one.

## What it keeps

In `/var/data/lab` on the service's disk:

| File | What |
| --- | --- |
| `state.json` | the account, the tickets and the fills |
| `log-<day>.jsonl` | a line for everything that happened: `buy`, `lock`, `stake_back`, `stop_loss`, `rule_set`, `rule_fired`, `rule_miss`, `rule_wait_again`, `rule_end`, `settle`, `pause`, `reset`, and for combos `pick_result`, `last_leg` |
| `prices-<day>.jsonl` | best buyer and best offer of every contract held, as they changed |
| `state-<when>.json` | the account before each start over (the last 10) |
| `gaps.jsonl` | every "too many requests" answer and every gap in the readings, a line each, only ever added to |
| `gaps-<when>.jsonl` | the gaps before each start over (the last 10) |
| `reading.json` | when the prices of open tickets were last read, and the best buyer of each, so a restart can say how long nothing was read. Removed when no ticket is open |

Day files are kept 30 days and the folder is held under 150 MB. The Data tab downloads the tickets, the fills and the gaps in the readings as CSV, and any day's log or prices. The log has the same things as lines: `too_many`, `reading_gap`, and on the shadow run `look_failed` and `buy_failed`.

### Gaps in the readings

The prices of open tickets are read every 3 seconds. A gap is a stretch between two readings in which one of these happened: a reading failed, the service restarted, or the two readings were more than 9 seconds apart (three turns). With no ticket open nothing is read, and that is not a gap.

The gaps file (`lab-gaps.csv`, and `lab-shadow-gaps.csv` for the shadow run) has these kinds of row:

| `kind` | What the row is |
| --- | --- |
| `too_many` | one "too many requests" answer from Kalshi: when, which read was refused, and how long nothing was asked after it (`seconds`). `why` says whether Kalshi named that wait |
| `gap` | a stretch with no reading, from `at` to `until`. One row for each ticket whose rule was acting in it. A gap with no such ticket is one row with the ticket columns empty |
| `gap_restart` | the same, when the service restarted in the stretch. It is measured from the last reading before the restart |
| `look_failed`, `buy_failed` | shadow run only: a look at the board that failed, or a game whose tickets could not be bought, with the reason in `why` |

The columns of a `gap` row: `seconds`, `why` (what the first failed reading said), `readings_missed`, `too_many_answers` (how many of those answers fell in the stretch), `tickets_open`, then for the ticket: `ticket`, `tag`, `team`, `rule`, `bid_before_c` and `bid_after_c` (the best buyer on the last reading before the gap and the first after, in cents), `level_passed` ("stop loss" or "stake back" when the price was on one side of the rule's level before the gap and on the other side after it), `wait` ("counting" when a stop loss's wait was running, "started again" when the gap made it start over), and `then_filled_c` (the price when the rule filled on the first reading after the gap).

What the file cannot say: what the price did inside the gap. It has the price before and the price after, both measured. A price that touched a level and came back within the gap leaves no mark here. Kalshi's own record of trades for that contract and minute is the place to look.

Both paper accounts read through one reader, so a "too many requests" answer is a row in both files. Do not add the two files' counts together. When both accounts read at the same moment and both are refused, that is one row, not two.

The summary on the History tab counts, on settled tickets: what they cost, what they ended at, what they would have ended at left alone, how many stake backs filled and then the ticket lost, how many stop losses filled and then the ticket won, and how many times a rule fired and the book did not fill it. It also shows the fees paid to take cash out of those tickets, by a rule or by hand. Cash taken out at the going price changes how results are spread across tickets, not what they add up to, so over many tickets the difference should settle a little under zero, by those fees or a little more. A difference well away from that on a few tickets is the games, not the rules.

Each closed ticket shows the rule it had and how the rule ended: filled, filled in part, not reached, fired with nothing filled, cancelled, or ended by a lock by hand. A ticket with no rule says None. A rule replaced before it filled anything is left out. A combo that lost before its last pick names no price, because the rule was never set on one.

## The shadow run

The test version buying on its own, to a plan fixed in advance, so that what stake back and a stop loss do is counted on every game and not on the ones somebody chose. It is at `/lab/shadow`, behind the same sign-in ("Shadow run" on the page you land on). It is not the shadow service (`atticus-event-shadow`), which keeps the cross-venue record.

**The plan.** Every NFL, NBA, NHL and MLB game Kalshi lists with a scheduled start. Between 30 and 5 minutes before the start, the team whose price to buy is from 35¢ to 55¢ is bought three times, $25 each: the cheaper team when both are in that range, no ticket when neither is. One ticket has no rule. One has stake back. One has a stop loss at 50% of what is at risk, after 30 seconds at or under the level. Nothing is changed on a ticket afterwards. A game is decided once: bought, or not bought with the reason kept.

**It has its own paper account**, in its own folder, so the tickets bought by hand on `/lab` and these never mix. The fills and the rules are the test version's, made the same way (see "How each order fills"). The rules count from the scheduled start, as they do on a ticket bought by hand before a game.

**What the page shows**, counted only on games whose three tickets are all settled:

- *What the venue sees*: for each kind of ticket, the contracts bought, the contracts traded on top of the buy when a rule takes cash out, and the fees on each, with both put per 100 contracts bought and per $100 paid so the three rows compare.
- *What the ticket returned*: paid, returned, the same contracts left alone, the difference, and how many losing tickets ended with cash back.
- *How the rules filled*: how often each rule filled, how often the team then went the other way, how far under its level a stop loss filled, and how many times a rule fired and the book filled nothing.
- *What went wrong*, counted for the whole run and not only the last time: the looks at the board that failed, the times a game's tickets could not be bought, and the times a stop loss's wait started again after a gap in the readings. Then, also for the whole run: how many times Kalshi said "too many requests", how many stretches the prices of open tickets were not read and the longest, how many of those had a rule acting, and how many times a rule's level was passed while nothing was read. Each is a row of the gaps file, with its time. Under it, since the service last started: the reads asked of Kalshi and not answered, how often it said "too many requests", and the readings of open tickets' prices that were missed.
- *The last games*, each with its three tickets side by side, and the games not bought with the reason.

**How to read it.** The difference should settle a little under zero by the fees, as on the History tab: taking cash out at the going price spreads results differently, it does not add to them. The figures a venue would look at are the contracts and fees on top of the buy, and the share of losing tickets that end with cash back. Give it two to three weeks before reading any of them: on a few games they are the games, not the rules.

**What it does not show.** The fills are paper: no order joins the book, so real fills can be worse, most of all on a stop loss in a fast market. It buys one team a game in one price range, which is a plan and not a venue's mix of tickets: because the cheaper team is taken when both are in the range, the team bought is in practice the lower priced one, where stake back has room to fill (a 41¢ ticket needs about 56¢; a favorite bought at 70¢ would need about 90¢). And it cannot show what a ticket holder does next, whether they stay longer or buy again. That is only seen with a venue.

**What is counted as what.**

| On the page | Meaning |
| --- | --- |
| Games bought | all three tickets bought and both rules set |
| Not bought: no team in the price range | neither team was from 35¢ to 55¢ when the game was looked at |
| Not bought: window missed | the game was first seen with under 5 minutes to its start (the service was restarting, or Kalshi listed it late) |
| Not bought: Kalshi gave no start time | the game stood on the board 15 minutes or more with no scheduled start, and left it (10 minutes with no look finding it) never having had one |
| On the board with no start time | games that have stood on the board 15 minutes or more with no scheduled start, by league. None of them can be bought. This should read 0: a league's name here means its starts are not being read |
| Set aside | the first ticket was bought and a later one could not be, after three tries a few seconds apart (Kalshi's book did not answer), or a rule could not be set, or the service stopped while the three were being bought. Shown with the reason, never in the figures |
| Older than the account keeps | the account holds 3,000 tickets, about 1,000 games; past that the oldest settled ones go. Take the files away before then |

When the first ticket of a game cannot be bought, nothing is bought and the game is tried again on the next look, a minute later, for as long as its window lasts. A game already inside its last 5 minutes when the run began is not part of it. A game Kalshi gives no scheduled start for is never bought, and is counted as above. A game whose start is read a few minutes after it is listed was only waiting its turn (a board just opened reads 24 starts on each look) and is not counted.

**Run 2.** The first run, 25 to 29 November 2026, saw no NHL game. Kalshi's schedule entry for an NHL game is a `hockey_match`, and only an entry named `..._game` (an NBA `basketball_game`, an NFL `football_game`) was taken as a game, so no NHL game had a start and none was bought. Nothing on the page said so: 25 NHL games were played on 27 and 28 November, 21 of them with a team from 35¢ to 55¢ half an hour before the start, beside the 8 games the run bought. Now every kind of game entry Kalshi lists is read (`..._game`, `..._match`, `..._tournament`), a game with no start is counted, and the run has a number. The first run's 8 games are NBA and NFL only, so they are not carried over: the service starts run 2 with the same plan, and puts the first run's account and games aside in dated files as a change of plan does.

**Settings** on `atticus-event-demo-cross-venue`. Nothing has to be set.

| Setting | What it does | Default |
| --- | --- | --- |
| `EVENT_X_LAB_SHADOW` | `off` takes the shadow run away: its addresses answer 404 and nothing is bought. It is also off whenever `EVENT_X_LAB` is | on |
| `EVENT_X_LAB_SHADOW_STAKE` | dollars a ticket (1 to 500) | 25 |
| `EVENT_X_LAB_SHADOW_PRICES` | the price range of the team bought, cents, `from-to` | `35-55` |
| `EVENT_X_LAB_SHADOW_LEAD` | how long before the start a game is bought, minutes, `from-to` | `30-5` |
| `EVENT_X_LAB_SHADOW_STOP` | the stop loss level: 33, 50 or 67 | 50 |
| `EVENT_X_LAB_SHADOW_WAIT` | the stop loss's wait, seconds: 0, 15, 30, 60, 120 or 300 | 30 |
| `EVENT_X_LAB_SHADOW_RUN` | the run's number, 1 to 9999. Another number starts a new run with the same plan | 2 |
| `EVENT_X_LAB_SHADOW_DIR` | where its files are kept | `lab-shadow` beside the ledger, `/var/data/lab-shadow` |

**Changing the plan starts a new run.** When the service starts with another stake, price range, window, level or wait, the account and the games of the old run are put aside in dated files (`state-<when>.json`, `plan-<when>.json`) and the count starts again, so no figure mixes two plans. A deploy with the same plan carries on where it was. Another run number does the same with the plan left as it is, for when what the run can see has changed. Tickets open at that moment are put aside with the rest and are not settled, so start a new run when the page says "no open ticket". Take the number away again and the run goes back to the default, which is another new run.

**What it keeps**, in `/var/data/lab-shadow`: the same files as the test version (`state.json`, `log-<day>.jsonl`, `prices-<day>.jsonl`, `gaps.jsonl`, `reading.json`), and `plan.json`: the plan, the run's number, what was decided for each game, the games on the board with no start, and the counts of what went wrong. Each ticket carries a tag, `shadow:<event>:<none, back or stop>`, which is the last column of the tickets file. The page downloads the games (one row a game, its three tickets side by side), the tickets, the fills and the gaps in the readings as CSV (see Gaps in the readings; a game decided a look late can be put beside the `look_failed` rows by its time). Day files are kept 30 days and the folder is held under 100 MB.

**What it asks of Kalshi.** One look at the board a minute (four reads, plus the scheduled starts it does not have yet), and the books of its open tickets every 3 seconds in one read. Public market data only, GET only, no key. Both paper accounts share one reader, so when Kalshi says "too many" both hold off.

## Where the code is

| File | What |
| --- | --- |
| `services/api/src/eventCollar/lab/labBook.ts` | the book, order walks, the fee and balance rounding |
| `services/api/src/eventCollar/lab/labKalshi.ts` | Kalshi's public market data, GET only: games, crypto contracts, the No side |
| `services/api/src/eventCollar/lab/lab.ts` | the account, the fills, combos and the last leg, the rules loop, the files |
| `services/api/src/eventCollar/lab/labRoutes.ts`, `labHtml.ts` | the addresses and the page |
| `services/api/src/eventCollar/lab/labShadow.ts`, `labShadowHtml.ts` | the shadow run: the plan, the buyer, the figures, and its page |
| `services/api/scripts/eventProtectXDemoService.ts` | where it is mounted and gated |
| `services/api/tests/eventCollarLab.test.ts`, `eventCollarLabCombos.test.ts`, `eventCollarLabShadow.test.ts`, `eventCollarLabGate.test.ts` | the tests |

## Deploys

The two event services (`atticus-event-demo-cross-venue` and `atticus-event-shadow`) now rebuild when one of six shared rule files changes: `types.ts`, `analytics.ts`, `lockMath.ts`, `tapeReplay.ts`, `lockNow.ts`, `standing.ts` in `services/api/src/sportsVenues`. Before, they ignored that whole folder. A rebuild restarts the shadow service, so a change to those files should be merged when no real-money lock is in progress.

The loop runs on the demo service only, and so does the shadow run's buyer. The shadow service loads the same file but starts neither.

## Held for later

- The form for setting a rule works but is not tidy. A cleaner design is noted and not started.
- A combo's worth before its last leg is not shown, because Kalshi has no book for it.

## Not built: real orders

This version sends nothing. Before it could, these are needed. None of them is done.

1. A Kalshi trading key for an account of our own, kept on `atticus-event-shadow` only. The demo service is public-facing and must never hold a key that can trade.
2. The orders themselves: stake back as a fill-or-kill order, the stop loss as an immediate-or-cancel order with a price floor, each with our own order id so a resend cannot double up.
3. The rails the live hedge already has: an allowlist of contracts, a cap per order and per day, a stop switch, and a dry-run mode that writes the order without sending it.
4. A daily check of our record against Kalshi's own fills and balance.
5. A decision on whose money it is and under what terms, which is a question for counsel and not for code.

A middle step worth considering: Kalshi runs a demo exchange with its own test accounts. The same orders could be sent there first. Its books are thin and not the real ones, so it proves the order path, not the fills.

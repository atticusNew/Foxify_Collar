# Lock in: the private test version

Built 24 November 2026. Crypto contracts and combos were added the same day. For the founder and whoever operates the event services. Not for partners.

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
- A stop loss's wait counts only readings that followed one another. After a stretch with no reading (more than 15 seconds, or a restart) the wait starts again, and the record says so (`rule_wait_again`).
- If Kalshi answers "too many requests", nothing is asked of it for 5 seconds, doubling to a minute while it keeps saying so. No rule acts while prices are not being read.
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

Day files are kept 30 days and the folder is held under 150 MB. The Data tab downloads the tickets and the fills as CSV, and any day's log or prices.

The summary on the History tab counts, on settled tickets: what they cost, what they ended at, what they would have ended at left alone, how many stake backs filled and then the ticket lost, how many stop losses filled and then the ticket won, and how many times a rule fired and the book did not fill it. It also shows the fees paid to take cash out of those tickets, by a rule or by hand. Cash taken out at the going price changes how results are spread across tickets, not what they add up to, so over many tickets the difference should settle a little under zero, by those fees or a little more. A difference well away from that on a few tickets is the games, not the rules.

Each closed ticket shows the rule it had and how the rule ended: filled, filled in part, not reached, fired with nothing filled, cancelled, or ended by a lock by hand. A ticket with no rule says None. A rule replaced before it filled anything is left out. A combo that lost before its last pick names no price, because the rule was never set on one.

## Where the code is

| File | What |
| --- | --- |
| `services/api/src/eventCollar/lab/labBook.ts` | the book, order walks, the fee and balance rounding |
| `services/api/src/eventCollar/lab/labKalshi.ts` | Kalshi's public market data, GET only: games, crypto contracts, the No side |
| `services/api/src/eventCollar/lab/lab.ts` | the account, the fills, combos and the last leg, the rules loop, the files |
| `services/api/src/eventCollar/lab/labRoutes.ts`, `labHtml.ts` | the addresses and the page |
| `services/api/scripts/eventProtectXDemoService.ts` | where it is mounted and gated |
| `services/api/tests/eventCollarLab.test.ts`, `eventCollarLabCombos.test.ts`, `eventCollarLabGate.test.ts` | the tests |

## Deploys

The two event services (`atticus-event-demo-cross-venue` and `atticus-event-shadow`) now rebuild when one of six shared rule files changes: `types.ts`, `analytics.ts`, `lockMath.ts`, `tapeReplay.ts`, `lockNow.ts`, `standing.ts` in `services/api/src/sportsVenues`. Before, they ignored that whole folder. A rebuild restarts the shadow service, so a change to those files should be merged when no real-money lock is in progress.

The loop runs on the demo service only. The shadow service loads the same file but does not start it.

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

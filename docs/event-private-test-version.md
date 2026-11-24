# Lock in: the private test version

Built 24 November 2026. For the founder and whoever operates the event services. Not for partners.

## What it is

Every feature of Lock in on one venue, on live prices, with a paper account. It sits on the service behind `event.earnandprotect.xyz` at `/lab` and answers the operator only. The public demo on the same host is unchanged.

You can: pick a game, buy a ticket, lock in by hand, set stake back, set a stop loss, set both, change or cancel a rule, pause every rule, start the account over, and take the record away as files.

The venue is Kalshi, game winners: NFL, NBA, NHL and MLB. Prices, sizes, fees, start times and results are Kalshi's, read from its public market data. No key is used and no order is sent anywhere.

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
- The rules act from the scheduled start of the game, not before.
- One rule on a ticket. Setting it again replaces it. A lock by hand ends it.
- "At risk" is what the ticket cost less the cash already taken out of it. Rules are set on that, so stake back on a ticket that was part locked returns the rest.
- A stop loss the price is already under is refused. A stake back the price is already at is allowed, says so before it is set, and locks on the next reading.
- A stop loss's wait counts only readings that followed one another. After a stretch with no reading (more than 15 seconds, or a restart) the wait starts again, and the record says so (`rule_wait_again`).
- If Kalshi answers "too many requests", nothing is asked of it for 5 seconds, doubling to a minute while it keeps saying so. No rule acts while prices are not being read.
- A rule ends 30 hours after it is set if nothing happened.
- Single games only. No combos here yet.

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
| `EVENT_X_LAB_DIR` | where its files are kept | `lab` beside the ledger, `/var/data/lab` |

Nothing has to be set for it to work.

On the page: **Pause** stops every rule from acting while prices are still read and locks by hand still work. **Start over** (Data tab) puts the account as it stands aside in a dated file and opens a new one.

## What it keeps

In `/var/data/lab` on the service's disk:

| File | What |
| --- | --- |
| `state.json` | the account, the tickets and the fills |
| `log-<day>.jsonl` | a line for everything that happened: `buy`, `lock`, `stake_back`, `stop_loss`, `rule_set`, `rule_fired`, `rule_miss`, `rule_wait_again`, `rule_end`, `settle`, `pause`, `reset` |
| `prices-<day>.jsonl` | best buyer and best offer of every contract held, as they changed |
| `state-<when>.json` | the account before each start over (the last 10) |

Day files are kept 30 days and the folder is held under 150 MB. The Data tab downloads the tickets and the fills as CSV, and any day's log or prices.

The summary on the History tab counts, on settled tickets: what they cost, what they ended at, what they would have ended at left alone, how many stake backs filled and then the ticket lost, how many stop losses filled and then the ticket won, and how many times a rule fired and the book did not fill it.

## Where the code is

| File | What |
| --- | --- |
| `services/api/src/eventCollar/lab/labBook.ts` | the book, order walks, the fee and balance rounding |
| `services/api/src/eventCollar/lab/labKalshi.ts` | Kalshi's public market data, GET only |
| `services/api/src/eventCollar/lab/lab.ts` | the account, the fills, the rules loop, the files |
| `services/api/src/eventCollar/lab/labRoutes.ts`, `labHtml.ts` | the addresses and the page |
| `services/api/scripts/eventProtectXDemoService.ts` | where it is mounted and gated |
| `services/api/tests/eventCollarLab.test.ts`, `eventCollarLabGate.test.ts` | the tests |

## Deploys

The two event services (`atticus-event-demo-cross-venue` and `atticus-event-shadow`) now rebuild when one of six shared rule files changes: `types.ts`, `analytics.ts`, `lockMath.ts`, `tapeReplay.ts`, `lockNow.ts`, `standing.ts` in `services/api/src/sportsVenues`. Before, they ignored that whole folder. A rebuild restarts the shadow service, so a change to those files should be merged when no real-money lock is in progress.

The loop runs on the demo service only. The shadow service loads the same file but does not start it.

## Not built: real orders

This version sends nothing. Before it could, these are needed. None of them is done.

1. A Kalshi trading key for an account of our own, kept on `atticus-event-shadow` only. The demo service is public-facing and must never hold a key that can trade.
2. The orders themselves: stake back as a fill-or-kill order, the stop loss as an immediate-or-cancel order with a price floor, each with our own order id so a resend cannot double up.
3. The rails the live hedge already has: an allowlist of contracts, a cap per order and per day, a stop switch, and a dry-run mode that writes the order without sending it.
4. A daily check of our record against Kalshi's own fills and balance.
5. A decision on whose money it is and under what terms, which is a question for counsel and not for code.

A middle step worth considering: Kalshi runs a demo exchange with its own test accounts. The same orders could be sent there first. Its books are thin and not the real ones, so it proves the order path, not the fills.

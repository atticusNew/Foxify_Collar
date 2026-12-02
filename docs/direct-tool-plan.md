# Direct tool plan: stake back and stop loss with real orders

Written 2 December 2026 for the founder. It is a plan, not a build: no code in this repository
places an order under these two rules today, and nothing here changes that. Everything from a
venue's page was read on 1 or 2 December 2026. I am not a lawyer; section 5 is a list of
questions for one, not answers.

Words used here: **stake back** closes just enough of a position, at a price level the trader
chose, to return what was paid for it, and leaves the rest to ride. **Stop loss** closes the
position when the price falls to a level. "Our fee" is a fee the venue's programme lets an outside
tool add to an order.

## 1. The answer in short

- **Venue:** Polymarket's international exchange first. It is the only venue where a small
  outside tool can start without the venue's agreement, place orders for a trader without holding
  the trader's money, and be paid on each order. It is closed to US persons, and its terms have a
  clause about companies controlled by one. That clause is the first question for counsel and it
  can stop this route on its own.
- **Stake back is already on sale there**: two automatic forms, both narrow, and two by-hand
  buttons (section 2). What I did not find is
  a tool that puts stake back on a position the trader already holds, in any market, at a level
  the trader picks, and runs with the page closed. Do not say first or only in public.
- **Build in two steps.** Step 1 is stake back as a resting order the trader signs in their own
  browser. We hold no key, no server watches anything, and the venue's book does the waiting. Step
  2 is the stop loss, which needs our server to hold a trade-only key and watch the price. Step 2
  carries most of the legal and security weight, so it comes second and only after counsel.
- **Money:** small. A tool that only carries exits earns on the exits alone. This is proof first
  (real fills, real users, a number to publish) and income second.
- **Nothing gets built before** counsel answers question 1 in section 5 and someone outside the
  US is named to hold the venue account that tests it.

## 2. Does anyone else have stake back?

Yes. Outside tools on Polymarket's international exchange sell it today. No venue offers it
itself.

| Who | What it does, in its own words | Where it is narrower than ours |
| --- | --- | --- |
| [chainui](https://chainui.app/guide) | "«free-roll · get stake back»: you sell just enough to get your money back, the rest rides free to the end of the map." Fees are counted. | Chosen at entry, inside its own one-button entry flow. Live esports and a few sports. The level is a markup per odds zone, not a level per position. |
| [Layback Bot](https://bot-polymarket.layback.trade/guia) | Exit type "Freebet": zero if the pick loses, the whole result if it wins. Can be fired by a "Stop Win" percentage. Runs in the cloud. | Soccer only, Portuguese only, and only on positions its own bot opened. I could not confirm the two settings are used together as one rule. |
| [Layback X](https://polymarket.layback.trade/en/layback-x/polymarket/user-guide) | A "Freebet" button: "profit if the runner wins and zero if it loses." | By hand, at the screen. No price level. |
| [Desk](https://desktrading.app/guide/hedging) | A "Zero" button that takes one outcome to about $0. | By hand, and it buys the other side instead of closing. Stops when the app is closed. |

Use, from Polymarket's own public figures for November 2026: chainui 74 active users and 22.9M
shares; Layback 2,841 users and 24.1M shares; Desk 10 users.

Venues: Kalshi's [Auto Sell](https://help.kalshi.com/en/articles/15521632-auto-sell-take-profit)
is a resting take profit at or above the purchase price, with no amount worked out. Polymarket has
no trigger order on prediction markets. The nearest thing at any venue is bet365's partial Auto
Cash Out at a sportsbook, where the bettor types the amount (third-party guides; bet365's own help
page was not opened).

Many other tools offer a take profit on part of a position by percentage (Stand, PolyGun,
UnusualBets, HeyTraders, ArbitradePro, PolyBot, Bravado, Turbine). A trader can type the stake
back share count by hand in those. None works it out.

**How sure.** That stake back exists in those four products: high, because the wording is on their
own pages. That nobody offers the full shape described above: moderate, about 65 to 70%. I could
not sign in to any app, two sites would not open (Stand, Overdog), and Polymarket lists 649
builders of which about 40 were examined.

**What follows for public words.** Say what is true and specific: stake back at a level you
choose, on a position you already hold. "The one that keeps them in" can be read as a claim to be
the only one.

## 3. Which venue

Ranked for a small team that will not hold customer money and wants to be paid per order.

| Venue | Can we start without a deal | Orders for a trader without holding their money | Our fee | US persons | Verdict |
| --- | --- | --- | --- | --- | --- |
| Polymarket international | Yes. [Builder programme](https://docs.polymarket.com/programs/builders/fees), self-serve | Yes. A [Session Key](https://docs.polymarket.com/trading/session-keys): trade only, 180 days, "cannot withdraw funds" | Up to 1% of a taker order and 0.5% of a resting order, paid daily | No | **First** |
| Hyperliquid outcome markets | Yes. [Builder codes](https://hyperliquid.gitbook.io/hyperliquid-docs/trading/builder-codes), no application | Yes. An agent wallet with no withdrawal rights | Up to 1%, per a page still marked testnet-only | No | Second. Check depth first |
| Limitless | Referral only | No trade-only key for an existing user; a signature per order | 10% to 40% of referred users' taker fees, new sign-ups only | No | Weak on both counts |
| Polymarket US | No. A signed ISV or broker agreement | Through the partner route only | A declared "vendor fee" (beta) | Yes | Needs the venue to say yes |
| ProphetX | No. Certification, on its "Direct Link" route | The trader's key stays on the trader's device | Not published | US-facing; status not checked | One question worth asking |
| SX Bet | Open API | No. The trader's private key signs every order | None published | No | No |
| Kalshi | No | No | None | Yes | Its terms prohibit it |

The facts behind the first and last rows:

- **Polymarket international.** The fee is written into the signed order. Polymarket "reserves the
  right to revoke your ability to charge a builder fee in its sole discretion, for any reason or no
  reason". Session Keys work only on accounts opened since 4 May 2026 (Deposit Wallets); a move for
  older accounts is "planned". Order types are resting and immediate only, with no stop, so stake
  back can rest on the book and a stop loss cannot. The
  [Terms of Use](https://polymarket.com/tos) of 11 August 2026 bar US persons, bar trading on
  behalf of them, and bar persons or entities "DIRECTED, COORDINATED OR CONTROLLED BY ANY
  RESTRICTED PERSON". The [Builder Code of Conduct](https://builders.polymarket.com/code-of-conduct)
  of 30 October 2026 tells builders to "Exclude Restricted Persons" and to disclose their fees
  before a trade.
- **Kalshi.** Its
  [Developer Agreement](https://assets.kalshi.com/Kalshi-Developer-Agreement.pdf) (v1.1) says
  "Use of Kalshi APIs is expressly limited to facilitating a members own trading on the Exchange"
  and lists as prohibited "Facilitating trading or account creation by other members". Its sign-in
  for outside apps is read-only. Our private test version on Kalshi prices stays paper for this
  reason.
- **For US traders there is no route without a venue's agreement.** The two documented ones are
  Polymarket US's partner programme and ProphetX's Direct Link, where the trader's key never
  leaves the trader's device. That second shape suits stake back as a resting order and not a
  stop that must fire with the app closed.
- **Hyperliquid.** Its API listed 300 outcomes on 2 December 2026, of which 124 use sports
  templates (NBA, NFL, Premier League among them). Depth on those books is not measured, and its
  own pages do not say whether its stop orders work on outcome markets. A read-only look at depth
  settles whether it is worth a second build.

## 4. What must be built

### What exists

- **The two rules, as arithmetic and as a running loop.** `sportsVenues/standing.ts` and
  `lockMath.ts` (the rule and its fee arithmetic), `onchainVenues/demo.ts` (`backLevel`,
  `fewestToReturn`, `stopLevel`) and `onchainVenues/fees.ts` for Polymarket, SX Bet and Limitless.
  Guard rails already in them: levels only from 5¢ to 95¢, stake back closes at most 80%, the stop
  loss can wait a set time before it acts.
- **Paper proof on live prices.** The private test version (`eventCollar/lab/`) on Kalshi's public
  books: all 38 rule fills came 74 to 305 milliseconds after the reading, at the price seen. That
  is paper on Kalshi. Nothing is measured on Polymarket.
- **The page.** The on-chain demo (`onchainVenues/demoHtml.ts`) on the `atticus-onchain-venues`
  service. The rules run in the browser against a simulated position and nothing is bought.
- **Real orders, for other purposes.** Order clients for the company's own accounts (Kalshi,
  ProphetX and Kalshi through ParlayX, Novig) and for STX members through STX's own sign-in. None
  is for a trader's own account on an on-chain venue.

### Step 0: before any code

1. Counsel answers question 1 in section 5.
2. A person outside the US, for the Seychelles company, is named to open the builder profile and
   to hold the account that places the test orders. A US person cannot do either under the venue's
   terms.
3. Three questions to Polymarket in writing (builder@polymarket.com): whether rules that fire
   orders through a Session Key are welcome, given the word "automated" in the sentence on
   revoking fees; whether an unverified builder can charge a fee, since its own tiers page says
   both yes and no; and whether a builder company with a US founder is acceptable.

### Step 1: stake back as a resting order, signed in the trader's browser

The trader connects their own address, the page reads the position, works out the level and the
share count, and the trader signs one resting order that carries our builder code. The venue's
book holds it. Our server holds no key and watches nothing.

| Piece | State today |
| --- | --- |
| Connecting an address in the page | Missing. Nothing in the on-chain lane connects one |
| Building, signing and sending a Polymarket order, with our builder code in it | Missing. `polymarketRfq.ts` has a signer interface that nothing fills |
| Reading the trader's own position and what was paid for it | Missing. Today's positions are simulated |
| The level and the share count for a resting order | Mostly there. The arithmetic has to count our fee and the venue's fee on a resting order, not on an immediate one |
| Changing or cancelling the rule (cancel the resting order, place a new one) | Missing |
| Live price on the page from Polymarket's own stream | Missing. Books arrive through ParlayX on a 60 second cycle today |
| A check of where the trader is, the fee shown before the trade, terms the trader accepts | Missing for this product. A terms record exists for Lock in |
| A record of every order placed through us, kept on a disk | Missing. The service has no disk. A 1 GB disk on the existing service is $0.25 a month at Render's published price; no new service is needed |
| A switch that stops all new orders at once | Missing for this product. One exists for the company's own orders |

### Step 2: stop loss with the page closed

This is the step where our server acts for the trader. Only after counsel has answered questions
3 to 6.

| Piece | State today |
| --- | --- |
| The trader approves a Session Key that our server holds | Missing |
| Keeping those keys safe (encrypted, each one revocable, none in a log) | Missing. Only STX sign-in tokens are stored this way today |
| A server loop per trader on Polymarket's price stream, with the wait rule from the test version | The loop exists on paper for Kalshi; the stream reader and the per-trader store are missing |
| The order itself: immediate, with a lowest price it will accept | Missing |
| What happens when the book is thin, the market is paused, or only part fills | Decided on paper in the test version; untested with money |
| An alert to the trader and to us when a rule fires or fails | Alerts exist for the company's own orders; none per trader |
| Older Polymarket accounts | Cannot be served until Polymarket ships its move to Session Keys |

### Step 3: measure and publish

Real fills against the paper record: time from the reading to the fill, the price got against the
price seen, how often a stop fired on a pick that then won. One number a month, from real orders.

## 5. Questions for counsel

Before any real order.

**US**

1. Polymarket's terms bar anyone "DIRECTED, COORDINATED OR CONTROLLED BY ANY RESTRICTED PERSON"
   from using the platform "for trading". If anyone who directs the Seychelles company is a US
   person, may the company run a builder tool there at all? Is running a tool "use for trading"?
2. A US person builds and runs software that places orders for non-US traders on a venue outside
   the US that is not registered with the CFTC. What is the US person's own exposure?
3. The trader sets the rule and our server sends the order later with no fresh tap. Does that
   make us a person who "directs" the account
   ([17 CFR 4.10(f)](https://www.ecfr.gov/current/title-17/section-4.10))? Is a suggested level
   advice "tailored to" a client's positions
   ([17 CFR 4.14(a)(9)](https://www.ecfr.gov/current/title-17/section-4.14))?
4. We are paid per order. Does that bring in the introducing broker definition ("for compensation
   or profit ... soliciting or accepting orders") or the adviser carve-out that depends on not
   being "compensated on a per-trade basis"
   ([17 CFR 1.3](https://www.ecfr.gov/current/title-17/section-1.3))?
5. A key that can trade and cannot withdraw: is holding it custody or control of customer assets
   under any rule that reaches us?
6. [CFTC Staff Letter 26-25](https://www.cftc.gov/csl/26-25/download) (17 September 2026) gives
   relief to "Passive Software Providers": software "on the User's device", no "affirmative
   involvement with any particular orders", a contract and shared liability with the registered
   venue or broker, registered US exchanges only. Does Step 1 fit that shape on a US venue such
   as Polymarket US or ProphetX? Does a server that fires a stop fall outside it? What applies on
   venues the letter does not cover?
7. A state order such as Louisiana's of 12 November 2026 reaches, as reported, those
   "facilitating" event contracts. What is our exposure if a US resident gets past our location
   check?
8. The video and the posts are public and US readers see them. Is that soliciting?

**Seychelles**

9. Does the company need a licence there to run software that places orders on prediction
   markets, for a fee, for traders who are not residents?
10. Polymarket's code tells builders to keep "sanctions, AML, and security controls appropriate
    for your product". What must the company do and keep on record?

**For both**

11. The words of the trader's terms: that a stop can close for less than its level, that no fill
    is promised, and that the trader can revoke our key at any time.

What I found on enforcement, for context and not as comfort: every 2025 and 2026 action I found
names venues or registered brokers. None names a small outside tool. The limits on Polymarket's
international exchange are in its own contract, and its remedy is to cut the builder off.

## 6. The money

All of this is my arithmetic on published caps, not a forecast.

- **We are paid only on orders that go through us.** A tool that carries only the exits is paid
  on the exits. The video's stake back closed 798 shares for about $559 before fees. At the cap
  that is about $2.79 as a resting order (0.5%) or $5.59 as an immediate one (1%).
- **$1,000 a month** needs about $200,000 of closes as resting orders, or $100,000 as immediate
  ones.
- **The pool is small and half of it is free.** In November 2026, 331 builders carried 794.4M
  shares on Polymarket (its own figures). 130 of them charge nothing and carried 48.5% of the
  shares. My estimate of all builder fees for the month is $0.6M to $1.4M, assuming an average
  price of 50¢.
- **Tools sold on exits carry very little.** OddsFantasy charges the cap and sells take profit and
  stop loss on sports: 7 users and about 9,000 shares in November. The tools with volume are the
  ones traders enter through: betmoar 175.3M shares at no fee, chainui 22.9M at 0.2%.
- **What it is worth instead.** Real fills and real users behind the rule, which no demonstration
  gives. It is also the working piece to put in front of the terminals that already have the
  traders, which was the level-set's other route.

The paper record does not say the rules make money, and nothing public should. Over 21 shadow
games at $25, stake back ended $6.41 ahead of leaving the ticket alone and the stop loss $42.09
behind, known only to about ±163 and ±177. What the rules change is who ends with nothing.

## 7. Risks

- **The venue.** Polymarket can revoke the fee or the code at will. It already has stop orders on
  its Perps product and could add them to prediction markets. Fireplace, a terminal sold on take
  profit and stop loss, shut down in August and September 2026.
- **Real money.** A stop that does not fire, or fires into a thin book, costs a trader money and
  is ours to answer for. The 5¢ to 95¢ guard, the wait and a lowest accepted price limit it; they
  do not remove it.
- **Keys.** From Step 2 we hold keys that can trade. That makes us a target. Polycule, a Telegram
  bot, was hacked for about $230,000 in January 2026 (third-party report).
- **Reach.** Session Keys cover accounts opened since 4 May 2026 only. How many traders use an
  address they can connect to an outside page is not known.
- **The legal answer may be no.** Then the options are a venue that says yes (ProphetX's Direct
  Link, Polymarket US's partner programme) or licensing the rule to a terminal that already holds
  the traders.

## 8. Decisions for the founder

**Decided 2 December 2026:** section 5 goes to counsel, and nothing is built until question 1 is
answered. ProphetX is not asked about Direct Link for now, and Hyperliquid's depth is not
checked.

Still open:

1. Who outside the US holds the builder profile and the test account.
2. Step 1 alone first (my recommendation), or wait and build both steps together.

## Sources and limits

Venue rules, tool pages and Polymarket's builder figures were read on 1 and 2 December 2026;
quotations are from the pages linked. Builder figures come from Polymarket's public data API
(`data-api.polymarket.com/v2/builders/volume` and `/leaderboard`) and each builder's registered
fee from `clob.polymarket.com/fees/builder-fees/{code}`. Fee totals are estimates: Polymarket
does not publish fees paid per builder. Not checked: Seychelles law, 17 CFR 3.10(c), depth on
Hyperliquid's sports books, how a position is closed on SX Bet, ProphetX's regulatory status, and
anything that exists only inside an app, a Telegram bot or a Discord server.

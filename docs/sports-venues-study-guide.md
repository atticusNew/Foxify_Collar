# Sports venues report: study guide

How to read the page, section by section, in plain terms, and what to say about it. Companion
to `docs/sports-venues-report.md`, which has the mechanics.

## 0. The one-paragraph version

Five US venues list the same game. A trader holding a position on one of them has to buy the
other side somewhere when they want out or want to hedge, and the cheapest place to do that
changes by game, by side, and by whether the game has started. The page reads all five books
for every game at once, puts each venue's fee on top of its price, and answers three questions
every snapshot: where is the other side cheapest and by how much; do the venues agree on the
game or is one of them off; and is there a moment where buying both sides on two different
venues costs less than a dollar. Then it keeps every snapshot so the same questions can be
answered over the window, not just now.

## 1. The strip, the key and the six tiles

**Reference** (grey) is what anyone can see by opening five tabs: bid, ask, depth, fee, and the
gaps between venues over time. **Engine** (blue) is what you get only by reading all five books
for the same game at once: all-in prices, the consensus and who sits off it, the cheapest other
side for every position with its saving, and the crosses in dollars.

The six tiles, in order:

1. **Games with a choice of venue.** How many games on the board are two-sided on at least two
   venues, how many on all five, how many live. Novig and ProphetX list the nearest games only, so
   "on all five" is roughly today's slate.
2. **Tightest book, both sides all in.** Per venue: on how many of the games it lists was buying
   both sides at all-in asks the cheapest. Read it against the denominators: Novig 13 of 13 with
   Kalshi 26 of 41 means Novig is tightest on every game it lists and Kalshi is tightest where
   Novig is absent. The small line gives the mean both-sides cost over 100¢ per venue; pre-game
   Novig's was a fraction of a cent while it charged no fee before tip-off (through 30 November
   2026); from 1 December 2026 it charges 3% of p(1−p) before tip-off, up to 1.5¢ more for the
   two sides of a game.
3. **Cheapest other side, now.** Of the sides where two or more venues quote the other side, how
   many are cheapest somewhere other than Kalshi, and the mean saving per $1 of position. This is
   the routing number.
4. **Cheapest other side, over the window.** The same, counted over every snapshot. "Readings" is
   one side of one game in one snapshot. The in-play share is split out once games have started.
5. **Executable crosses after fees.** How many games right now have two sides on two venues that
   add to less than 100¢ after both fees, and the dollars at resting depth. Over the window, how
   often one was open and the widest.
6. **Furthest off the consensus.** The venue whose de-vigged mid is on average furthest from the
   mean of the venues. Small numbers mean the venues agree.

## 2. Section 1: the board

One game, two rows (away team, home team). Each venue column is bid / ask on that team's "wins"
contract in cents, then depth at the best level (bid size × ask size, in $1 shares) and the fee as
it applies now. Novig shows "fee 3.0%" before the start and "fee 6.0%" in play (its rates since
1 December 2026, read from each market; before that it showed "no fee" until the start). ProphetX shows "fee 2% of
winnings" on NFL and NBA (nothing at the trade, 2% of what the position wins at settlement) and
"fee 3.5%" on NHL (charged per contract at the trade, the same shape as Kalshi's at half the
rate). The page counts the 2% in full on every buy, as if that side wins, so a ProphetX price is
never shown cheaper than it can turn out. Crypto.com shows "fee 2¢ a contract": its exchange
charges a fixed 2¢ on every trade before expiry whatever the price, so it is dear on a cheap
contract (2¢ on a 10¢ contract is a fifth of the price) and close to Kalshi's fee near 50¢.

**Consensus** is each venue's two mids scaled to add to 100, averaged over the venues two-sided on
the game. The gap columns are each venue's scaled mid minus that mean. With two venues the
gaps are symmetric; with more one venue can be the odd one out. A gap of 1¢ or more is coloured.
It says a venue is off its peers; it does not say it is wrong.

**Other side, cheapest** is the column to send someone to. For a holder of this row's team, it
names the venue where the other team's contract is cheapest after fee, the all-in price, and what
that saves against buying the other team on Kalshi itself. Under it: how many venues quote it and
the size at that level. Pre-game the answer is often Novig when Novig lists the game (half-cent
ticks, and half its in-play fee); after tip-off Novig's fee doubles and the answer moves. Until
30 November 2026 Novig charged nothing before the start and was the answer more often.

The game header line gives each venue's both-sides cost over 100¢ (spread plus fees), the
tightest, and the best cross if one exists.

## 3. Section 2: executable crosses, in dollars

Buy the away team on venue X and the home team on venue Y, both at all-in asks. If the two prices
add to less than 100¢ the difference is yours whichever team wins, because all five settle on the
same official result. The table shows the two venues, the two prices, the locked cents per $1, the
size (the smaller of the two best levels) and the dollars.

Pre-game this table is usually empty: fees of 1.5 to 2.5¢ a side eat half-cent gaps. It fills in
play, when one venue reprices a few seconds before another, and the window line under it records
how often that happened and the widest it got.

## 4. Section 3: the hedger's view of the venues

The venue scoreboard. Per venue: games listed; mean both-sides cost; games where it was tightest;
sides on which it quotes the other side; sides on which it is the cheapest; the mean saving vs
Kalshi's own when it is; mean distance from the consensus. Kalshi is the reference, so its saving
column reads "reference".

The coverage line above the table matters: a venue that lists 13 games cannot be cheapest on 82
sides. Read counts against what each venue lists.

The window line under the table is the number to quote: over N readings, which venue was cheapest
what share of the time, the mean saving when it was not Kalshi, and the same for in-play readings
only. In play is where routing across venues earns the most and where the page has to collect for
a while before the number is steady.

## 5. Section 4: gaps over time

Kalshi's mid minus each other venue's mid on the away side, per game, every snapshot. The strip
gives the mean absolute gap per venue pair, the widest game, and how many games sit 1¢ or more
apart on average. A gap that persists is a quoting difference (one venue's makers are leaning a
way the others are not). A gap that flickers is latency. The folded table has a sparkline per
game and venue.

## 6. Section 5: a holder on each venue

The same books read from the other chair. Someone already holds a team on a venue and wants out.
One row per venue as the place they hold it, once for before the start and once for in play, and
a fold by league. This section counts every snapshot since it began, so it keeps growing after
the window sections have rolled on.

- **Sale on its own book.** What selling right there gives up against the price the venues agree
  on: half that venue's spread plus its fee. On Crypto.com before the start this read about 2.6¢
  per $1 on 11 November 2026 (a 1¢ book and the 2¢ fee); on Kalshi about 2.3¢.
- **Spread** and **Bid holds 1,000 or more.** Whether the book is there to sell into, and how
  much it takes at the best price. "N more with no bid" under the readings is the times the
  holder could not sell there at all.
- **Other side cheaper elsewhere.** How often another venue's book beats this venue's own for the
  other team, and by how much. This is what routing across venues is worth to this venue's holder
  before anyone's cost of carrying it across.
- **Room for a better bid.** The strict one. Take the holder's contract at this venue's bid, pay
  this venue's fee on it, buy the other team on the cheapest venue: is anything left? When it is,
  a bid better than the venue's own book locks after every fee, and the room is the most it could
  add. Before the start it is close to never; the in-play table is where to look.

What to say: the first three columns are the case for selling on the holder's own venue (the book
is there, it is deep, and the cost is the spread and the fee). The last two say how much a second
venue could add, and how rarely that survives the fees.

## 7. Notes and limits

Read these before sending. The honest ones: five books read within one cycle, not one instant;
best level only; the consensus is the venues' agreement, not fair value; Kalshi's per-order fee
rounding ignored; postponement and abandonment rules differ by venue and a cross across venues
carries that small tail.

## 8. What to say about it

- It reads five public books for the same game at once and puts the fee on every price, so the
  comparison is in dollars a trader would actually pay.
- The number that matters is the last column of §1 and the window line of §3: where the other
  side is cheapest and what routing saves per $1, pre-game and in play.
- §2 is the strict version: not "cheaper", but "locks after both fees". It is mostly empty before
  tip-off, which is the honest answer, and fills in play.
- Novig lists only the day's games. It charged nothing before the start through 30 November
  2026, which made it the pre-game answer on its games. From 1 December 2026 it charges 3% of
  p(1−p) before the start and 6% in play, so it is the pre-game answer less often, and the
  answer still moves at tip-off.
- ProphetX quotes within about a cent of Kalshi on the games it lists (18 of 43 on 11 November
  2026). Its fee is 2% of winnings on NFL and NBA and half Kalshi's per-contract rate on NHL.
  Before the start it was not the cheapest other side on any of those games that day, because
  Novig charges nothing then; the window sections show whether that changes in play.
- Crypto.com is the exchange behind OG and behind brokers that introduce customers to it. It
  listed every game on the board (43 of 43 on 11 November 2026) at a book 1¢ wide with tens of
  thousands of contracts at the best level on the day's games, within half a cent of Kalshi's mid
  on average. Its fixed 2¢ a side puts its both-sides cost at about 5¢ over 100, the same as
  Polymarket US and above Kalshi's 4¢.
- Nothing is modelled. Every cell is a price, a fee, or a difference.

## 9. What stays off the table

No account data, no partner mapping, no offshore venue, no venue that needs a key to read. No
spreads or totals in this version. ProphetX is read from the same unsigned endpoints its own
website uses; if the venue closes them the column goes empty and the page says so.

## 10. The Lock in pages

Not under the sports page's key. Three addresses, each with its own key:

- `/prospect` under `PROSPECT_PAGE_KEY`: the page made for Prospect. This is the link you send.
- `/lockin` under `LOCK_IN_INTERNAL_KEY`: every table, the method, and the lock card with the
  order behind it (`/lockin/lock`). Yours only. Never send this link.
- `/lockin/brief`, same key: the meeting brief. What to say, the numbers to know, what they are
  worth to Prospect in a bear, base and bull case, what we charge, Lock in against selling out,
  integration, and the questions both ways. Read it before the meeting and again on Monday: its
  figures are worked out when the page is opened, from the same replay as Prospect's page.
- `/draftkings` under `DRAFTKINGS_PAGE_KEY`: the page made for DraftKings. Section 11.
- `/novig` under `NOVIG_PAGE_KEY`: the page made for Novig. Section 13.
- `/robinhood` under `ROBINHOOD_PAGE_KEY`: the page made for Robinhood. Section 15.
- `/underdog` under `UNDERDOG_PAGE_KEY`: the page made for Underdog. Section 17.
- `/first/novig`, `/first/draftkings`, `/first/cryptocom`, `/first/robinhood`, `/first/kalshi`,
  `/first/underdog`, each under its own key: the first looks, the short page and the card to send before a
  meeting. Section 14. Kalshi has a first look only (section 16).

Mechanics are in `docs/sports-venues-report.md` under "Lock in on the trade tape" and "Pages
with a key of their own".

**The reader's page, top to bottom.** Retail-size tickets ($500 or less) first.

1. Where customers are lost: how many tickets finished at $0, and how many of those were ahead
   at some point.
2. What Lock in is, for the customer: cash now, the rest keeps riding, done on the exchange at
   the market's price. Nobody takes the other side: not Prospect, not Atticus.
3. Two real tickets off the tape, one that lost and one that won, and the lock as a customer
   would see it for any finished game at any moment of it (or a game on the board now).
4. The replay's three main rows, how long the chance lasted, and what it costs the winners.
5. What comes after the button: a loss limit, a lock set once in advance, and choices that fit
   the ticket. Measured, not built into any platform. See "The next version" below.
6. The calculator: how many lock in 100, Prospect's share of the exchange, what Prospect earns
   per contract.
7. One line: the exchange's best price nearly always has far more behind it than a retail
   ticket needs.
8. What a pilot would answer.

"Guide" steps through seven of those with a short note at each for what the number means to
Prospect. Arrow keys move it, Escape closes it. "Show all notes" opens them all, and they print.

**What the page holds back, and what to say if asked.** The page shows results and not how they
are produced. It never says what order a lock places, how it is sized, where the thresholds
are, how the data is collected, or what Atticus does in the flow. None of it is hidden if they
ask; the page does not hand it over.

- The page says "Prospect" and never "broker". Prospect is the broker: its US arm is a
  registered introducing broker that sends its customers' orders to Crypto.com's exchange.
  There is no third party. But it calls itself a platform, so the page does too.
- Prospect opened to the public on 12 November 2026 (invitation-only since September). The
  games on the page so far were played before that: they are the exchange's customers, not
  Prospect's. The page does not claim otherwise, and that is why step one of the pilot reads
  "on Prospect's own customers as they trade".
- The page does not say how Prospect is paid on an order. That is not public. Ask him.
- "Is it just the customer selling part of the position?" Yes. It is their own order on the
  exchange. Which part, when, shown how, and what it does to whether they come back is the
  product and the pilot.
- "Where is the data from?" The exchange's public trade tape. Every ticket on the page can be
  checked against it: the time, the size and the price are shown.
- "Can we see the full tables?" Yes, on a call, from your internal page. Do not send that link.
- Keep in your pocket, not on the page: takers' sales are already 18% of trades in play, so
  holders do get out by hand today. Use it if they doubt the demand. It also invites "so they
  can already do it", which is why it is not written down for them.

**The next version: what to pitch after the button.** The button is version one. The same
record measures three more things, and they are the part a competitor cannot copy from a
screenshot. None is built into any platform. You can pitch them as measured.

1. **A loss limit.** About two thirds of the retail tickets that finish at $0 never could take
   their stake back, so the button never reaches them. A limit the customer sets when they buy
   ("if it falls to half of what I paid, close it") does. On the first 84 games: 61% of retail
   tickets fell that far, 81% of those went on to lose, and the limit left them 41¢ on each
   dollar. It is not 50¢, because a falling price moves in jumps.
2. **Set once, in advance.** The chance to take the stake back closed again within two minutes
   23% of the time, and for 22% of tickets it was gone for good twenty minutes after it came. A
   customer who is not looking misses it. A lock chosen at the moment of buying does not.
3. **Choices that fit the ticket.** 15% of retail tickets are bought at a price from which
   stake back can never happen. In play the card now works the choices out for the ticket and
   names them by what comes back: a quarter, half, the stake, a stake and a half or twice, or
   all of it. Only the ones that are real for that ticket are shown.
4. **It learns.** Which choice to show first, by league and by the point of the game, is read
   off the record. The record grows every night. That is the part that needs the data.

The three figures to say in order, retail tickets that finish at $0: **52% today, 35% with
stake back, 2% with stake back and the loss limit.** (DraftKings' files: 54%, 35%, 1%.)

Say the cost before they ask. The limit closes tickets that would have come back: 19% of the
ones it closed went on to win. It is the customer's choice, and it creates no money. Quote how
many tickets each rule reaches, not which rule left customers with more dollars: over this few
games that is mostly which teams won.

What each one is on the exchange, for when they ask how it is built (the brief, section 9): a
stake back set in advance is an ordinary order resting on the book at a price, which adds
depth; a loss limit is a stop, so the exchange or the platform has to trigger it. Ask which
they have. Selling everything is allowed on the menu: it is the customer's order and the
exchange earns on it. It is shown last.

Keep back before an NDA: the "way down" rule (stake back taken when the price turns, not while
it is rising; internal page and brief only), how a level is worked out, and which choice is
shown first when.

Three things to know. The card on Prospect's page changed for a game in play: it now shows the
choices by what comes back and a "Set once, in advance" line. The demonstration at
event.earnandprotect.xyz still shows the three fixed sizes. And section 5 of Prospect's page
now runs the standing rule on a finished game ("Try it on a finished game"), so the internal
engine page does not have to be opened in a meeting. The customer picks no rule there: stake
back and the loss limit are chosen for the ticket by the price paid, and the one box is the
most they are willing to lose on the ticket, in dollars or percent. Leave the box empty to
show what is chosen; type an amount to show the limit move to it.

The rest of this section describes the full tables (`/lockin`, internal).

**What the replay is.** Crypto.com's exchange publishes every trade. Each taker buy is a real
position someone opened. The page follows every one to the final whistle and shows what Lock in
would have done, at bids that were really on the book. Nothing is simulated, and nothing uses
hindsight: in play each option is taken the first time it is possible.

**How to read it, top to bottom.**

- The strip: games counted, positions opened and what was paid for them, and how many finished
  at $0. That last figure is the problem the product addresses, in the exchange's own numbers.
- Section 2, before the start: there is almost never a gain to lock before a game. A lock then
  does one thing: it turns "all or nothing" into a floor and a cap. Max upside keeps 60% riding
  with about a third of the stake as a floor; Max floor keeps 20% riding with about 70%.
- Section 3, in play: this is where a lock has something to lock. The row to point at is
  "Stake back": how many positions reached a moment where selling part returned everything
  paid, with the rest riding free, and how many of those then lost.
- Section 4: every lock is a sell order on the exchange's own book that would not otherwise be
  placed. Shown for 10 in 100 holders, because nobody should plan on all of them.
- Section 5, what comes after the first lock: each rule of the next version on retail tickets,
  with the share of tickets that still finish at $0 under it, and how the stake-back chance
  ended (closed again within two and five minutes, gone for good after five and twenty).

**The first 31 games** (9 to 11 November 2026: 16 NBA, 14 NHL, 1 NFL; priced at takers' sales
only, since the book was not yet being kept beside the tape):

- 32,255 positions, $1.75M paid; 43% of positions and 65% of contracts were opened in play.
- 17,461 positions (54%) finished at $0, having paid $707,166. 8,033 of them (46%) were ahead
  at some point after they were opened.
- In play, 44% of positions reached a bid where selling 80% or less returned the whole stake.
  23% of those (3,181 positions, $120,822 paid) then lost and got $0; the lock returns it all.
  The chance lasted 14 minutes on average, and ten minutes or more for a third of them.
- Retail only ($500 or less): 31,629 tickets, mean $26.76. 17,234 finished at $0, 7,918 of them
  having been ahead. 13,789 could take the stake back in play; 3,141 of those then lost,
  having paid $81,948.
- Before the start, Max upside left a floor of 36% of the stake; 7,031 positions that lost
  would have kept $75,572.
- Takers' sales are already 18% of trades in play: holders sell by hand today.
- If 10 in 100 of those who could lock in play did: 1,406 extra sell orders, about 103,000
  contracts, $2,054 in exchange fees, over 31 games.

(The stake-back counts are a few dozen lower than first reported: a stake that is not a whole
number of cents is now covered as it was charged, rounded up to the cent.)

**What not to claim from it.**

- Not that a lock makes holders money. It moves money from the games they win to the games
  they lose. On these 31 games the winners who locked gave up more ($168,528) than the losers
  kept ($120,844). That swings with which sides won and is expected to come out near the fees
  over enough games. The product is the floor, not an edge.
- Not that these are one broker's customers. It is the whole exchange, market makers included.
- Not how many would lock, or that locking brings a holder back. The first needs the product
  in front of them; the second needs a broker's account data. That is the ask.

**The lock card.** Pick a game and a side, type a position, and it shows the floor, the cash now
and the cap for each option. For a game on the board, at the bid on Crypto.com's book this
minute. For a finished game, at a bid that was there at the moment picked, with how the side
finished beside each option. Before the start it shows the three sizes. In play it shows the
choices that are real for that position, named by what comes back, stake back first, and what
could be set in advance on it: the price stake back would be taken at and the price a loss
limit at half would close it at.

**The loss limit by the price paid.** The replay page and the brief carry a table of the
limit at a third, a half and two thirds of the stake, by what was paid for a contract. Read
it this way: a long shot falls to any level most of the time and seldom comes back; a
favourite falls less often and comes back more often. On DraftKings' files, at half: tickets
bought at 5¢ to 19¢ fell that far 88% of the time and 8% of those went on to win; at 60¢ to
79¢, 50% and 32%. No level is best in money at any price. A lower one closes fewer tickets
that would have won and leaves less on each it closes. So the level is the customer's choice,
half unless they pick another, and the card shows the two rates for their own ticket's band
once 50 games back them. Tickets of one game share its result, so it is games a rate rests
on: on a few dozen games a band can show "none came back" where one in twelve does.

**The standing engine** (`/lockin/engine`). What a customer sets once, watched for them. The
one sentence: *the engine decides and the platform trades.* Stake back is an ordinary resting
order the platform places when the rule is set. The loss limit is watched by the engine, and
when it is met the platform gets one signed message (sell this many now, at no less than this
price), sends the customer's order as it sends every order, and answers with what filled. We
hold no account and send no order. The page shows it running on live prices with a simulated
partner, and runs a rule over any finished game. What to be straight about: no partner is
connected, no order has been sent, and no customer has used it. For the customer it is one
choice when they buy and nothing after that.

**Showing the engine before an NDA.** It can be shown on your own screen: set one on a game on
the board, then run one over a finished game. Leave "For a partner" closed and never send the
address. Saying that we watch the price and tell the platform when is not a secret; they have
to hear it to judge the work on their side. Keep back how a level is worked out, the "way
down" rule, which choice is shown first when, and the list of calls with its rules for never
acting on a ticket twice. If the meeting is at an hour with no game in play, a rule can still
be set on a game that has not started, and the rules and signals of the last two days stay on
the page: set a few the evening before.

**What the customer sets, and what they never see.** Two things only: stake back on or off,
and a loss limit at half of what was paid unless they pick a third or two thirds, with their
own ticket's record beside it. Nothing about time. The "wait before closing" on the engine's
page is the platform's setting, not the customer's: how long the price must stay at the limit
before the ticket is closed, so that a dip of a moment can pass. We would start with none,
which is what the record counts. Counted on 94 games through 15 November 2026 (86,525 retail
tickets, limit at half): with no wait the limit closes 61% of tickets and leaves 41¢ on each
$1 paid. With a wait of a minute, about one in nine of those is not closed; three in four of
the ones let off go on to lose and finish at $0; the rest close 2¢ lower on average and are
left with 38¢ on each $1. So a wait of a minute costs more than it saves. The record has a
price about once a minute, so a wait of a few seconds cannot be counted on it; the prices now
kept every few seconds in play are for that. There is no setting by quarter or period: we
looked for a best moment in a game and the record does not show one.

**The engine and DraftKings.** It is the same engine: the rule, the levels and the message do
not depend on the exchange. What is different is the price. DraftKings publishes daily files
and no live book, so the engine has nothing of theirs to watch live. What it can do is run
over their finished games, and that is built. The record keeps the latest six games of each
league from the last two weeks with their prices (each one a trade, to the minute, counted a
cent under), and a ticket bought before the start is run over one with stake back, a loss
limit, or both.
It is shown in two places:

- **On the engine's page** (internal, section 2). DraftKings' games are in the same list as
  our own, under "DraftKings, from its daily files", and "Run the latest one" opens the latest
  game on the team that lost it. This is the one to show on your own screen.
- **On the page made for DraftKings** (section 6, "Try it on one of DKeX's latest games"). The
  same run in that page's words: what was set, the minute it acted, and how the night ended
  with and without it. It says nothing of how it is done, like the rest of that page.

The games move forward each time the DraftKings page is updated with its button. DraftKings is
also the exchange and the broker in one, so it would not need us to watch at all: it can rest
the stake-back order and hold the limit as a stop of its own, and take the levels and the
record from us. The rest of what exists for DraftKings is its page: the record by the price
paid on 4.9 million retail tickets, and the card worked out at any price typed in.

**If asked about speed.** Today the engine reads the exchange's public book every 3 seconds.
That is enough to demonstrate and enough for a shadow step. With customers' money it should
read the exchange's own price stream through the partner's connection; the feed is one
replaceable part. An exchange does not need us to watch at all: its own stop order can hold
the level. What a slower read costs is not measured yet, and do not put a number on it. The
larger cost is a jump: on 15 November an overtime goal took a price from 46¢ to 7¢ between
two readings three seconds apart, and a limit near 21¢ closed at 7¢. The price of every game
in play is now kept every few seconds so that both are measured.

**What not to say about the book.** Do not claim a third party can pay a holder more than
Crypto.com's own bid. Measured against the other US exchanges after every fee, there is room
for that in well under 1% of readings. What the count supports is the opposite and is good
news for a broker: the exchange's own book is the customer's best way out, so the lock is an
order on that exchange.

## 11. The page made for DraftKings

`/draftkings?k=<DRAFTKINGS_PAGE_KEY>`. The same idea as Prospect's page, on DraftKings' own
exchange (DKeX), from the files it publishes every day. Mechanics are in
`docs/sports-venues-report.md` under "DraftKings' exchange, from its daily files".

**What it is built on.** Every trade on a team to win a game in DKeX's files, which start in
June: 4,640 finished games across 11 leagues, 4.9 million retail tickets. That is a much bigger
sample than Prospect's page has, and it includes a full run of NFL, college football and MLB.

**The numbers to know (through 15 November 2026).**

- 54% of retail tickets finished at $0.
- 56% of those were ahead at some point in the game.
- 54% of all retail tickets could have taken their whole stake back in play.
- 924,430 of those then lost. They paid $24.2 million and got $0. With the lock, $24.2 million back.
- If 10 in 100 lock: 265,819 more orders and 13.2 million more contracts on DKeX.

**The next version, on DraftKings' files (section 6 of the page).**

- 67% of retail tickets fell to half of what was paid at some point in play. 78% of those
  finished at $0. A loss limit there leaves them 45¢ on each dollar paid.
- Retail tickets that finish at $0: 54% today, 35% with stake back, 1% with stake back and the
  loss limit together. The page has the same three figures league by league.
- The cost: 723,369 tickets the limit closed went on to win.
- The chance to take the stake back closed again within five minutes 49% of the time (the
  files' times are to the minute, so five minutes is as fine as they go).
- 12% of retail tickets were bought where stake back can never happen.
- For the exchange, the volume line: with stake back alone, 54% of retail tickets place a
  second order and 132 million contracts trade; with stake back and the limit, 89% do and 272
  million trade, against 329 million bought. That is every customer using it. Nobody knows how
  many will, which is what the calculator's box is for.

**Three things that are different from Prospect's page, and why.**

1. DKeX does not say which way a trade went, so it is read from the price. The reading is
   tilted to count low: checked against Crypto.com's tape, which does say, it finds 12% fewer
   tickets and 3 points fewer locks than are really there. The one figure it reads high is
   "ahead at some point", by 2 points. The page's notes say all of this.
2. There is no live price to read, so the lock card works on numbers typed in. Use it in a
   meeting: put in their ticket and the price now.
3. DraftKings owns the broker, the exchange and a market maker. So section 7 speaks of orders
   and volume on DKeX, and the fee box is what DraftKings earns on a contract in all.

**It does not update by itself. You update it with one button.** The page reads a record that
ships with the code, so it stands still until that record is rebuilt. Nothing is needed on your
own computer:

1. On GitHub, open the repository and click **Actions** (top bar).
2. In the list on the left, click **Update the DraftKings page**.
3. Click **Run workflow** (right side), leave the branch as it is, click the green **Run workflow**.
4. Wait a few minutes. Click the run when it appears, and read **Summary**. It says one of
   three things in words:
   - **Updated: the page now runs through (a date).** The record is committed and Render
     redeploys `atticus-btc-curve` on its own. A few minutes later the page shows the new
     figures. Nothing else to do.
   - **Nothing to update.** The exchange has not published a whole new day. Try later. It
     publishes a day's files the day after, and not all three at once.
   - **Not updated.** Something failed and the page is as it was. Nothing was committed.

To check the page afterwards, open `/healthz` on the service: `dkexThrough` is the record's
last day. Or tell the agent "update the DraftKings page" and it does the same thing.

Updating restarts `atticus-btc-curve` once, as any deploy does. Before a meeting, press the
button the day before, not five minutes before.

**What to say if asked.**

- "How do you know these are customers?" We do not, and the page says so. The files hold every
  member's trades. Their own records answer it, which is the ask in section 8.
- "How do you know a trade was a buy?" From its price, checked on a tape where the answer is
  published. It undercounts.
- "Why only game winners?" That is where a lock is simplest to show. Combos are most of their
  volume and are not on this page. Do not volunteer what we can or cannot do on combos.
- The same hold-back as Prospect's page applies: results, not how a lock is made.

## 12. Combos, on Crypto.com's exchange and on Kalshi

`/lockin/combos?k=<LOCK_IN_INTERNAL_KEY>` (Crypto.com) and `/lockin/combos/kalshi`, same key.
Internal only. No reader's page shows either or links to them. Mechanics are in
`docs/sports-venues-report.md` under "Combos on Crypto.com's exchange, kept and replayed" and
"Combos on Kalshi, a day read back".

### Crypto.com's exchange

**What it is built on.** Crypto.com's exchange publishes every trade on every combo, and
forgets a combo the moment it settles. So there is no history to go back over: we keep our
own record as it happens. It is the whole exchange, every broker together. It cannot say
which tickets were Prospect's.

**The record has hours missing, and says so.** It runs from Monday 16 November to Saturday
21 November 2026. The keeper ran on a machine that sleeps: **48.5 of the 123 hours, in 30
stretches**. Only the night of Monday 16 November is a long unbroken stretch. Games played
while it was off have tickets missing. So:

- No figure here is the week's total. They are shares of the tickets the keeper saw bought.
- How a ticket settled is always known (the settlement feed is whole).
- The two rules, and what holders sold by hand, use only tickets the keeper followed without
  a break from purchase to the end. That is fewer tickets, and they lean to ones bought close
  to their games.

**The numbers to know (as built 22 November 2026).**

- 527,200 purchases on the tape the keeper has. 225,990 are counted. They paid $16,093,599.
- 84% of them finished at $0 (measured).
- 48% have picks that share a game (107,583 tickets, 85% at $0). 52% have every pick in a
  different game (118,407 tickets, $9,811,609 paid, 84% at $0).
- Holders already sell combos back by hand, rarely. Of 26,189 tickets followed without a
  break where the tape can tell, 1,209 were sold whole before the end (4.6%), 414 of them for
  more than was paid. 24 were sold in part with the rest left to ride, which is what stake
  back does (measured).

**The two rules, on the 16,619 tickets with every pick in a different game that were followed
without a break ($1,716,054 paid). These are estimates: the price is the picks' bids multiplied
together, checked against the real sales.**

- 86% finished at $0. Of those, 60% had been worth more than was paid at some point. 11%
  had been worth double.
- Stake back could have been taken on 47%. 74% of those then finished at $0.
- For 52% of the tickets that reached stake back, the chance was gone again within five
  minutes.
- A loss limit at half closes 77% of tickets. 95% of those then finished at $0. 5% went on
  to win.
- Tickets that end with nothing: 86% held to the end, 52% with stake back, 13% with the
  limit, 10% with both.
- A combo costs more to turn round than a single game: sold a minute after it was bought it
  fetches 88¢ on each dollar paid (91¢ with 2 picks, 76¢ with 6 or more).
- Long combos are the weak case. With 6 or more picks, 97% finish at $0, stake back is
  reached on 34%, and 22% still end with nothing under both rules.

**Why only tickets with picks in different games.** Nobody publishes what a combo would fetch
at a moment nobody asked, so the replay prices it from its picks' own bids multiplied
together. The record lets us test that against the real trades. Where every pick is in a
different game it holds: real sales are at 1.00 times the product (half of them between 0.96
and 1.03). Where picks share a game it does not: bought at 1.07 times, sold anywhere from
0.82 to 1.02 times. So the rules are replayed only where the price is known, and the rest are
counted for how they finished and nothing more.

### Kalshi

**What it is built on.** Kalshi keeps a combo after it settles, so a day can be read back
whole, with no hours missing. The page reads Sunday 15 November 2026, midnight to midnight
ET, from Kalshi's public data, no key. Every trade of the day is counted. One combo in ten is
followed to its settlement, chosen blind by its ticker. It is the whole exchange: Kalshi's own
app and every broker that sends orders to it.

**The numbers to know (as built 22 November 2026).**

- The whole day, measured, nothing sampled: 4,081,410 purchases of combos for $119.8 million
  before fees. 857,808 sales back before settlement, for $79.7 million. One trade in four on
  the exchange that day was on a combo.
- The sample: 357,419 tickets counted, $12.1 million paid. 80% finished at $0.
- 53% have picks that share a game (86% at $0). 47% have every pick in a different game.
- Holders sell combos back by hand more than on Crypto.com: of 176,893 tickets where the
  tape can tell, 31,440 were sold whole before the end (18%), over half of them for more
  than was paid. Selling part and letting the rest ride is rare: 463.

**The two rules, on the 166,863 tickets with every pick in a different game. Estimates: the
picks' bids multiplied together, checked against 45,013 real sales, which were at 1.01 times
that.**

- Of the ones that finished at $0, **61% had been worth more than was paid at some point**,
  and 21% had been worth double. This is the figure that matches Crypto.com's (60%).
- Stake back could have been taken on 62%. 56% of those then finished at $0. For 53% the
  chance was gone again within five minutes.
- A loss limit at half closes 60%. 81% of those then finished at $0. **18% went on to win.**
- Tickets that end with nothing: 72% held to the end, 37% with stake back, 23% with the
  limit, 15% with both.

**Two things to say every time this day is quoted.**

- *It was a good day for combo holders.* The picks people held were priced to come in 67% of
  the time and 76% did. Held to the end, the sample got back 144¢ on each dollar paid. On a
  day like that, selling early cost holders as a group: with both rules the tickets in
  different games got back about 100¢ on the dollar against 167¢ held. On a day the
  favourites lose it goes the other way. One day's dollars say nothing about what the rules
  earn or cost, and the counts are what to quote.
- *One combo is in the sample 15,750 times.* The Rams, Seattle and San Francisco to win, and
  it came in. A sample of one combo in ten counts it at ten times its weight. Without it 83%
  of tickets finished at $0 instead of 80%, and 16% end with nothing under both rules instead
  of 15%. The 61% figure does not move.

### What to say, on either

- "On combos, 8 in 10 tickets finish at nothing. That is each exchange's own tape: 84% on
  Crypto.com's exchange in the hours we kept, 80% on Kalshi on a Sunday the favourites won."
- "Where we can price them, 6 in 10 of the ones that finished at nothing had been worth more
  than was paid at some point. 60% on one exchange, 61% on the other." Say it is an
  estimate, checked against real sales.
- "Holders do sell by hand, and most do not: under 5 in 100 on Crypto.com's exchange, 18 in
  100 on Kalshi. Selling just enough to get the stake back and letting the rest ride is
  almost never done by hand on either."
- "You can check this on your own book in one query: of the combo tickets that settled at
  $0, how many were marked above cost at some point."
- For Crypto.com, always with: "our record of that exchange has 48 of 123 hours".
- For Kalshi, always with: "one Sunday, one combo in ten, and a day the favourites came in".

**What not to say.**

- Not "the rules make customers money". Every sale is at the market's price less the fee.
  What changes is who ends with nothing. The page's figures for cents back on each dollar
  follow which combos came in. Do not quote them.
- Not "the week on Crypto.com". It is 48.5 of 123 hours.
- Not Kalshi's dollars. That Sunday holders got back more than they paid, and the rules
  would have cost them as a group. Quote counts, never that day's cents on the dollar.
- Not "nobody cashes out". On Kalshi 18 in 100 did.
- Not "this is Prospect's customers", or Kalshi's own app's. Each tape is the whole exchange.
- Not a figure for the rules on same-game combos. There is none.
- Not that it works at any size. The prices are the picks' best bids, read once a minute. A
  large ticket would be quoted lower, and for about half of the tickets that reached stake
  back the chance was gone again within five minutes. A live rule has to act in seconds, on
  a quote it asks the makers for.
- Combos have no resting book. A sale is a quote asked for and answered. So a standing rule
  on a combo needs the exchange or the broker to ask for that quote when the level is
  reached. On STX's test environment we do this for a whole ticket. Nowhere with real money
  yet.

**If the Crypto.com record is wanted whole.** The keeper has to run on a machine that is
always up. It does not fit beside a service we already have (it holds 220 to 275 MB; each
instance has 512 MB and the demo service alone uses about 310 MB). It is ready as a small
service of its own, `render-combos-keeper.yaml`, about $7.50 a month, and is created only on
the founder's word. Until then the record has the hours our own machine was awake, and the
page says which.

## 13. The page made for Novig

`/novig?k=<NOVIG_PAGE_KEY>`. The same idea as the DraftKings page, on Novig's own exchange,
from the trade files it publishes every day. Mechanics are in `docs/sports-venues-report.md`
under "Novig's exchange, from its daily trade files".

**What it is built on.** Every trade on a team to win a game in the NBA, NHL and NFL in Novig's
files, 3 August to 16 November 2026: 810 finished games, 1.28 million retail tickets, $64.7
million paid. The teams, the start and the result of each game come from Novig's own market
history, read once with our API key. The page itself uses no key of Novig's.

**The numbers to know (through 16 November 2026).**

- 53% of retail tickets finished at $0.
- 73% of those were ahead at some point in the game.
- 62% of all retail tickets could have taken their whole stake back in play.
- 293,692 of those then lost. They paid $12.5 million and got $0. With the lock, $12.5 million back.
- If 10 in 100 lock: 79,747 more orders and 6.7 million more contracts on Novig.

**The next version (section 6 of the page).**

- 64% of retail tickets fell to half of what was paid at some point in play. 79% of those
  finished at $0. A loss limit there leaves them 44¢ on each dollar paid.
- Retail tickets that finish at $0: 53% today, 30% with stake back, 1% with stake back and the
  loss limit together.
- The cost: 171,638 tickets the limit closed went on to win.
- The chance to take the stake back closed again within five minutes 57% of the time.
- 8% of retail tickets were bought where stake back can never happen.

**How Novig differs, in one line each.**

- Nobody sells on Novig. A holder gets out by buying the other team. So a team's price is one
  minus what was just paid for the other team.
- The file says which side took the price, so there is no guessing a trade's side as there is
  on DraftKings' files.
- The fee is charged in play only, at most 1.5¢ a contract. We count it on every trade.
- Trades under $1 are left out. A quarter of the trades are 10 to 20 cents each, made by a
  program. They are 0.04% of the money.

**What to say if asked.**

- "How do you know these are customers?" We do not, and the page says so. The files hold every
  trader's trades. Their own records answer it, which is the ask in section 8.
- "Is a trade a new ticket or someone getting out?" The files do not say. Both are the same
  row. Their records tell them apart. That is the second ask in section 8.
- "Do you already have our data?" Only what Novig publishes and what our own API key reads:
  team names, start times, results. No account data.
- "Don't we have cash-out already?" The page does not say either way. Ask them what they have.
  Lock in keeps part of the position riding, which selling the whole ticket does not.
- The same hold-back as Prospect's page applies: results, not how a lock is made.

**Keeping it current.** The record is as of 16 November. To bring it up to date an agent runs
the builder with the key and commits the two files. There is no button yet.

## 14. First looks: what to send before a meeting

Five short pages and five cards, one for each exchange we have a replay of.

| Send | Address | Key |
| --- | --- | --- |
| Novig | `/first/novig` | `NOVIG_FIRST_KEY` |
| DraftKings | `/first/draftkings` | `DRAFTKINGS_FIRST_KEY` |
| Crypto.com's exchange, or a platform on it | `/first/cryptocom` | `CRYPTOCOM_FIRST_KEY` |
| Robinhood | `/first/robinhood` | `ROBINHOOD_FIRST_KEY` |
| Kalshi | `/first/kalshi` | `KALSHI_FIRST_KEY` |
| Underdog | `/first/underdog` | `UNDERDOG_FIRST_KEY` |

Add `/card` to any of them for the card: one image with three numbers. Open it, take a
screenshot, and put it in the message.

**What a first look says.** How many retail tickets finished at $0. How many of those were
ahead during the game. How many finish at $0 with Lock in. What the customers who lost keep.
How many orders it adds if 10 in 100 use it. What it costs the tickets that win.

**What it does not say.** How. It names no choice and no rule. It says a customer takes cash
and keeps the rest riding, which is public, and that Lock in is more than that one button. The
rest is for the call.

**Which link for which moment.**

- First message to someone not yet met: the card in the message, the first look as the link.
- On the call, or after it: the full page (`/novig`, `/draftkings`, `/robinhood`, `/underdog`, `/prospect`), on our screen.
- Never send the full page's link cold. It names what we are holding.

**The keys.** A first look's key opens that first look and its card, and nothing else. Changing
the address does not get a reader from it to the full page. Each key is 16 characters or more
and different from every other key on the service, or its page stays off.

**Two things to say straight if asked.**

- The "with Lock in" figure counts all of Lock in on every retail ticket. Not every customer
  would use it. The page says so.
- Crypto.com's figures are from a shorter record than the other two, and they move as games
  are added.

## 15. The page made for Robinhood

`/robinhood?k=<ROBINHOOD_PAGE_KEY>`. The same idea as the DraftKings and Novig pages, on
Rothera, the exchange Robinhood owns with Susquehanna and sends its customers' sports orders
to. Mechanics are in `docs/sports-venues-report.md` under "Rothera, from its public daily
files".

**What it is built on.** Every trade on a team to win a game in MLB, the NFL, the NBA and the
NHL in the files Rothera publishes each day, 28 July to 18 November 2026: 1,505 finished
games, 5.08 million retail tickets, $245 million paid. No key and no account was used. Each
game's start, its clubs' names and its result come from ESPN's public schedule.

**The numbers to know (through 18 November 2026).**

- 55% of retail tickets finished at $0.
- 50% of those were ahead at some point in the game.
- 51% of all retail tickets could have taken their whole stake back in play.
- 853,042 of those then lost. They paid $35.8 million and got $0. With the lock, $35.8 million back.
- If 10 in 100 lock: 259,447 more orders and 21.7 million more contracts on Rothera.

**The next version (section 6 of the page).**

- 69% of retail tickets fell to half of what was paid at some point in play. 76% of those
  finished at $0. A loss limit there leaves them 45¢ on each dollar paid.
- Retail tickets that finish at $0: 55% today, 38% with stake back, 2% with stake back and the
  loss limit together.
- The cost: 826,504 tickets the limit closed went on to win.
- The chance to take the stake back closed again within five minutes 55% of the time.
- 13% of retail tickets were bought where stake back can never happen.

**How Rothera differs, in one line each.**

- The files give a trade's time, price and size. Not which way it went, and not who made it.
- So we read the side from the price, and count every lock three cents under a price that
  traded. On DraftKings' files it is one cent, because that book is a cent wide. Rothera's is
  up to three.
- We checked that reading on 31 games where the truth is published. It counts 11% fewer
  tickets than there were and puts the stake-back share 3 points too low. The page says so.
  The figures err against us, except the loss limit's cash, which reads 3 points high.
- The fee is counted at 2¢ a contract each way, the most a Robinhood customer pays. Most paid
  less.
- College football is on the exchange and not on the page. Its team codes could not be matched
  to a schedule with certainty.

**What to say if asked.**

- "How do you know these are our customers?" We do not, and the page says so. The files hold
  every member's trades, market makers' among them. Their records answer it, which is the ask
  in section 8.
- "How do you know a trade was a buy?" We read it from the price, and the notes say how far
  that is off. Their records say it outright.
- "Where did you get this?" From the files Rothera publishes for anyone, and ESPN's schedule.
  Nothing from an account, nothing from an API of theirs.
- "Robinhood already lets a customer close a position." Yes. Selling the whole ticket ends it.
  Lock in takes the stake back and keeps part riding, and can be set once in advance.
- The same hold-back as Prospect's page applies: results, not how a lock is made.

**Keeping it current.** The record is as of 18 November. To bring it up to date an agent runs
the builder and commits the two files. It needs no key. There is no daily button for it yet;
one can be added the way DraftKings' was.

## 16. The first look made for Kalshi

`/first/kalshi?k=<KALSHI_FIRST_KEY>`, and `/first/kalshi/card` for the card. A first look only:
there is no full page for Kalshi, so nothing on the service names stake back or the loss limit
to them. Mechanics are in `docs/sports-venues-report.md` under "Kalshi, from its public trade
data".

**What it is built on.** Every trade on a team to win a game in the NFL, the NBA, the NHL and
MLB that Kalshi's public market data gives for the games it had settled, 11 September to 18
November 2026: 1,102 finished games, 25,263,698 retail tickets, $768,818,601 paid. No key and
no account was used. Each game's start, its clubs' names and a check on its result come from ESPN's public
schedule.

**The numbers to know (through 18 November 2026).**

- 54% of retail tickets finished at $0.
- 74% of those were ahead at some point in the game.
- With Lock in on the same tickets, 1% (1.4% before rounding) finish at $0.
- Customers whose team lost keep $245,629,989 instead of $0: 63¢ of each $1 retail tickets lost.
- If 10 in 100 use it: 2,279,580 more orders and 157,942,805 more contracts on Kalshi.
- The cost: the tickets that used it and won collect $270,771,482 less.

**How Kalshi differs from the other four, in one line each.**

- Kalshi's data says which order took the price. On DraftKings' and Robinhood's files we read
  that from the price and say how far the reading is off. Here there is nothing to read.
- So a ticket is an order that took the price for a team to win, and a lock is counted at a
  price a holder was really paid. Nothing is taken off that price.
- Kalshi fills one order against many resting ones and reports each fill. Fills of the same
  microsecond on the same side are one order, so they are one ticket.
- A team can also be backed by taking No on the other team's market. Those are not counted as
  tickets, because a customer getting out looks the same. The count of tickets is low for it.
- The fee is Kalshi's own, read from each series: at most 1.75¢ a contract, half that on MLB.
- The record is two months long because Kalshi's public list of finished markets is. Older
  games can be read the same way. Two months like these are about three and a half hours of
  reading.

**What Kalshi already has, so we do not claim it.** A Cash Out button that opens the order to
leave a position, a tab to leave part of it, and Auto Sell, a resting order placed after a buy
at a target at or above the price paid (Kalshi's help center article on Auto Sell, dated 16
June 2026, and its portfolio article; open the app and check before saying it). Write-ups of
October 2026 say there is no order on a game market that sells on the way down, only on
Kalshi's perpetuals. None of what Kalshi has is what we are holding. Do not name what we are
holding in writing to them.

**What to say if asked.**

- "How do you know these are customers?" We do not, and the page says so. It is every trader.
  Their own records answer it, which is the second step on the page.
- "Where did you get this?" From the market data Kalshi gives to anyone, and ESPN's schedule.
  No account and no key.
- "We already have Cash Out." Yes. The page says what has been shown in public and that Lock in
  is more than that one button. The rest is for the call.
- "With Lock in" counts all of Lock in on every retail ticket. Not every customer would use it.
  The page says so, and section 4 of it counts 10 in 100.

**Keeping it current.** An agent runs the builder and commits the two files. It needs no key.
Kalshi allows four reads of trades a second, so a week of new games takes a few minutes and
the first build took about three and a half hours.

**Before it is public.** Kalshi's terms for reusing its market data have not been read. Sending
Kalshi its own numbers is one thing. Posting them is another, and the terms come first.

## 17. The page and the first look made for Underdog

`/underdog?k=<UNDERDOG_PAGE_KEY>` is the full page. `/first/underdog?k=<UNDERDOG_FIRST_KEY>` is
the first look, with `/first/underdog/card` for the card. Both are on UDX, the exchange
Underdog runs. Mechanics are in `docs/sports-venues-report.md` under "UDX, from its public
daily files".

**What it is built on.** Every trade on a team to win a game in the NFL, college football,
MLB, the NBA, the NHL and the WNBA in the files UDX publishes each day, 17 July to 30 November
2026: 3,266 finished games, 3,282,325 retail tickets, $93.9 million paid. No key and no account
was used. Each game's start, its clubs' names and its result come from ESPN's public schedule.

**The numbers to know (through 30 November 2026).**

- 52% of retail tickets finished at $0.
- 53% of those were ahead at some point in the game.
- 54% of all retail tickets could have taken their whole stake back in play.
- 520,070 of those then lost. They paid $14.4 million and got $0. With the lock, $14.4 million back.
- If 10 in 100 lock: 176,149 more orders and 9.0 million more contracts on UDX.
- On the first look, with all of Lock in on every retail ticket: 2% finish at $0, and customers
  whose team lost keep $25.2 million, 54¢ of each $1 lost.

**The next version (section 6 of the page).**

- 64% of retail tickets fell to half of what was paid at some point in play. 75% of those
  finished at $0. A loss limit there leaves them 43¢ on each dollar paid.
- Retail tickets that finish at $0: 52% today, 36% with stake back, 2% with stake back and the
  loss limit together.
- The cost: 522,200 tickets the limit closed went on to win.
- The chance to take the stake back closed again within five minutes 58% of the time.
- 11% of retail tickets were bought where stake back can never happen.

**How UDX differs, in one line each.**

- Combos are most of the exchange: 62% of its trades and 42% of the money. The files give a
  combo a number and nothing of the games in it, so the page counts them and does not replay
  them. Game winners in the six leagues are 24% of the money. This is the first thing they
  will ask about. The answer is that their own records say what each combo is made of, and the
  same count can be made on those.
- The files give no result. The winner of every game is ESPN's. The page says so.
- The files do not say which way a trade went. We read it from the price and count every lock
  three cents under a price that traded, the same as on Robinhood's page, and the same check
  on 31 games applies.
- College football is counted here. On Rothera it could not be matched to a schedule; on UDX
  the team codes could be.
- The fee is counted as UDX's own: 7% of the price times one minus the price, at most 1.75¢ a
  contract. We read that from published reviews of UDX's fee schedule, not from the schedule
  itself. If they correct it, the record is rebuilt with their figure.
- A trade can be for part of a contract, so a told ticket can read "176.18 contracts".

**What to say if asked.**

- "How do you know these are our customers?" We do not, and the page says so. The files hold
  every participant's trades. Their records answer it, which is the ask in section 8.
- "Most of our volume is combos." Yes, and the page says how much. The public files hide what
  a combo is made of. Lock in on a combo has been measured on Crypto.com's combos (section
  12); it needs their records to be measured on theirs.
- "Where did you get this?" From the files UDX publishes for anyone, and ESPN's schedule.
- The same hold-back as Prospect's page applies: results, not how a lock is made.

**What UDX reports as volume, against the money.** UDX's own figure is notional: every contract
counted as $1 whatever was paid for it. From the same files, 17 July to 30 November 2026, each
trade counted once: $6.90 billion of notional and $963 million paid at the trades' prices, 14¢
for each $1. Combos are 82% of the notional and 42% of the money, at 7¢ for each $1. Trades
that are not combos are 18% of the notional and 58% of the money, at 46¢. In November alone:
$3.84 billion of notional (up 94% on October), $419 million paid (up 31%), 11¢ for each $1,
combos 87% of the notional. A combo's buyer puts down a few cents a contract and the other
side the rest of the $1, so a month that grows in combos grows far more in notional than in
money. These are sums of the builder's day totals (`day-<date>.stat.json` in its cache), not
figures on the page.

**Keeping it current.** The record is as of 30 November. To bring it up to date an agent runs
the builder and commits the two files. It needs no key. There is no daily button for it yet.

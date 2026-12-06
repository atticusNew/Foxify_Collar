/**
 * THE MEMBER APP PAGE: the hosted surface for the member venue (STX). A member opens it, connects
 * their own venue account once (the venue's consent page, in this tab), and sees their portfolio
 * as the venue lays it out, with the Lock in line under each position the service can protect,
 * exactly as the embed draws it. The lock is their own sale of part of the position into the
 * venue's bids: the cash lands in their venue balance, the rest rides. Nothing hedged, no capital
 * of ours, no fee.
 *
 * Three tabs. Portfolio: the balance the sale lands in, every open position (the protectable ones
 * with the line, the others muted with the reason and, for a combination, its legs, so nothing
 * the venue shows is missing here). Games: what the venue lists that the service protects, by
 * day, with a link to buy on the venue. With the buy ticket switched on (MEMBER_APP_BUY, off by
 * default; memberBuy.ts) a side can be bought here instead: the member names an amount, sees what
 * the venue's offers give for it, and taps once; it is one limit order in their own account, at
 * the price shown or better. Switched off, this page never buys for anyone. History: this
 * member's past locks and their receipts.
 *
 * The page holds no token and no key. Its session is a cookie the service set (HttpOnly), which
 * the service turns into the member's holder alias; every call goes to this origin with that
 * cookie and the x-member-app header, and the service answers for this member alone. It can live
 * on a phone's home screen (manifest under /app/), and re-reads the account whenever it comes
 * back into view, so a buy on the venue shows here on return.
 *
 * As little on the page as it can carry. A row is what it is and its one figure; a panel is the
 * outcomes, the choice and the button. Everything else is one tap away: the figures behind a row
 * under Details (three or four short lines), the order's own words under the ticket's Details,
 * and who is connected, how it works, the terms, privacy, the way back to the venue and
 * disconnect behind the menu in the top bar. The explanations in full (how a lock works on this
 * position, the rules for a tie or a game called off, the terms, the permissions) are kept, one
 * tap further: a sheet opened from Details, and "The full details" in How it works. The
 * third-party line is on the connect card and in the foot.
 *
 * On the venue's demo the page says so (o.demo): a tag in the top bar, a line on the connect card
 * and in How it works, and the balance is named a demo balance.
 *
 * Painting is keyed: the header is drawn once per identity, each row is patched in place only
 * when its own words change, lists are reconciled by key, so a poll never repaints the page or
 * reloads an image, and the scroll position and an open panel stay where they were. A panel
 * fades in once, when it opens, never when its words change. While an order is out (a lock, a
 * leave) only the button's words change, and the row holds the figures the tap was made on: a
 * read or a price that began before the order came back is not drawn over them.
 *
 * One file, no build step, no dependency: the HTML, the CSS in the venue's palette (the same
 * variables as the extension's `.ael-v-stx` skin, so the two surfaces read the same) and the
 * script that talks to /api/shadow/*. The marks are served beside it under /app/.
 */

export interface MemberAppPageOptions {
  venueName: string;
  /** false when MEMBER_APP_* is not set on this service: the page says so and does nothing else */
  configured: boolean;
  /** the public record, linked in the foot */
  recordUrl: string;
  /** the venue's own web app, linked from the top bar so the member can get back to it */
  venueUrl?: string;
  /** the buy ticket is switched on (MEMBER_APP_BUY): How it works says a side can be bought here */
  buy?: boolean;
  /** the venue behind the page is its demo (paper money): the page says so */
  demo?: boolean;
  /** the most picks a combo built here may have (MEMBER_APP_COMBO_MAX_LEGS); 5 when not given */
  comboMaxLegs?: number;
  /** a combo's last pick can be kept open here (MEMBER_APP_LAST_LEG, with the buy ticket on): How it works says how */
  lastLeg?: boolean;
  /** rules can be set on a position (MEMBER_APP_RULES; memberRules.ts): How it works says what they do and that they place an order with the page closed */
  rules?: boolean;
  /** the page works while a game is on (MEMBER_APP_IN_PLAY): How it works says so, and what the venue's hold on an order placed then means */
  inPlay?: boolean;
}

const esc = (s: string) => s.replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch] as string);

export function memberAppHtml(o: MemberAppPageOptions): string {
  const cfg = JSON.stringify({ venueName: o.venueName, configured: o.configured, recordUrl: o.recordUrl, venueUrl: o.venueUrl ?? null, buy: o.buy === true, demo: o.demo === true }).replace(/</g, "\\u003c");
  const venueMark = `<img class="vmark" src="/app/stx.png" alt="${esc(o.venueName)}">`;
  const chevron = '<span class="ael-tgc"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m4 6 4 4 4-4"/></svg></span>';
  const VN = esc(o.venueName);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex, nofollow">
<meta name="theme-color" content="#010101">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="black">
<meta name="apple-mobile-web-app-title" content="Lock in">
<link rel="manifest" href="/app/manifest.webmanifest">
<link rel="icon" type="image/png" sizes="192x192" href="/app/icon-192.png">
<link rel="apple-touch-icon" href="/app/icon-180.png">
<title>Lock in · ${esc(o.venueName)} positions</title>
<style>
${CSS}
</style>
</head>
<body class="ael-v-stx">
<div class="ptr" id="ptr" aria-hidden="true"><span class="ptr-i"></span><span class="ptr-t">Pull to refresh</span></div>
<header class="top">
  <div class="brand">${o.venueUrl ? `<a class="venue" href="${esc(o.venueUrl)}" rel="noopener" aria-label="${esc(o.venueName)}">${venueMark}</a>` : `<span class="venue">${venueMark}</span>`}<span class="sep" aria-hidden="true"></span><span class="app"><img src="/app/bird.png" alt="">Lock in</span>${o.demo ? `<span class="demo-t" title="${VN} paper money, not real money">Demo</span>` : ""}</div>
  <div class="menu-w">
    <button type="button" class="menu-b" id="menu-b" aria-haspopup="true" aria-expanded="false" aria-controls="menu" aria-label="Menu"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M2.5 4.5h11M2.5 8h11M2.5 11.5h11"/></svg></button>
    <div class="menu" id="menu" hidden>
      <div class="menu-who" id="menu-who" hidden></div>
      <button type="button" class="mi" id="about-tg">How it works</button>
      <button type="button" class="mi" id="menu-hs" hidden>Add to home screen</button>
      <a class="mi" id="menu-terms" target="_blank" rel="noopener" hidden>Terms</a>
      <a class="mi" href="/app/privacy">Privacy</a>
      ${o.venueUrl ? `<a class="mi" href="${esc(o.venueUrl)}" rel="noopener">Back to ${esc(o.venueName)}</a>` : ""}
      <button type="button" class="mi end" id="disconnect" hidden>Disconnect ${esc(o.venueName)}</button>
    </div>
  </div>
</header>
<nav class="tabs" id="tabs" aria-label="Sections" hidden></nav>
<main id="main" class="main"><div class="ael-wait">Loading…</div></main>
<footer class="foot"><span>Lock in by <img class="amark" src="/app/atticus.png" alt="Atticus">, a third party; not a product of ${esc(o.venueName)}.</span><a href="/app/privacy">Privacy</a></footer>
<!-- how it works: three steps; the rest, in full, behind "The full details". Opened from the menu, the connect card and the empty portfolio -->
<div class="sheet" id="how" hidden role="dialog" aria-modal="true" aria-labelledby="how-h">
  <div class="sheet-c">
    <button type="button" class="x" aria-label="Close">×</button>
    <h2 id="how-h">How Lock in works</h2>
    <ol class="steps">
      <li><div><b>Buy a side</b><small>${o.buy ? `On the Games tab here, or on ${VN} itself. It shows on Portfolio.` : `A game winner on ${VN}, any size. It shows here.`}</small></div></li>
      <li><div><b>Tap Lock in</b><small>Cash comes out of the position at ${VN}'s price and lands in your ${VN} balance.</small></div></li>
      <li><div><b>Keep the floor, win or lose</b><small>Lose, and the cash is yours. Win, and each contract you kept pays $1 as well.</small></div></li>
    </ol>
    ${o.demo ? `<p class="demo-l"><b>Demo.</b> ${VN} paper money, not real money.</p>` : ""}
    <button type="button" class="ael-tg more" id="how-more" aria-expanded="false" aria-controls="how-full">The full details${chevron}</button>
    <div class="full" id="how-full" hidden>
      <h3>Leaving</h3>
      <p>On a single game, Leave early buys it back before it settles. A combo lock stays to settlement.</p>
      ${o.inPlay ? `<h3>During the game</h3>
      <p>Everything here works while a game is on: ${o.buy ? "buying a side, building a combo, " : ""}locking in and leaving early.${o.rules ? " A rule you set keeps watching." : ""} Prices move fast then, and ${VN} can hold an order placed during a game for a few seconds before it fills. The price you tap is the worst you can get: if it moves away in those seconds, less fills or nothing does, and the page says so. A combo is priced by ${VN}'s firms, who may not answer while one of its games is on.</p>` : ""}
      ${o.rules ? `<h3>Stake back and stop loss</h3>
      <p>Set once, on a pick you hold or with the buy; a rule runs on its own, with this page closed${o.inPlay ? ", before the game and during it" : ""}. <b>Stake back</b> takes out what you paid at the first price that covers it; the rest rides. <b>Stop loss</b> closes the whole position at the price you pick, or for less on a fast move. The first to run ends the other. A stop is final: a pick that comes back after it runs wins without you.</p>
      <p>On a combo, stop loss cashes out the whole ticket once ${VN}'s price for it is at the amount you pick or under. Stake back waits for the last pick, then buys the other team in that game from your ${VN} balance, so a miss there still brings back what the ticket cost.</p>
      <p>A combo's price swings more than a single game's, so a stop on one can run on a ticket that would have gone on to win. A stop needs ${VN}'s firms to be pricing the ticket; while they are not, it waits, and the row says so.</p>` : ""}
      <h3>Combos</h3>
      <p>A combo is locked whole: ${VN}'s firms name a cash out price for the ticket, you see it, and the lock takes it, never for less than shown. You can ask while the ticket is live; ${VN} decides when it prices one, and may stop once a leg has been decided. A ticket with a missed leg is over.${o.buy ? ` Where ${VN} runs combos you can build one on the Games tab: switch to Combo, pick 2 to ${Number.isInteger(o.comboMaxLegs) ? o.comboMaxLegs : 5} games and name a stake. ${VN}'s firms price it, and it pays only if every pick wins.` : ""}${o.lastLeg ? ` With one pick left and every other pick in, you can also keep the ticket open: buy the other team in the last game, here, for an amount you name. If your last pick loses, those contracts pay you; if it wins, the ticket pays as before. A game that ends level pays neither.` : ""}</p>
      <h3>Connecting</h3>
      <p>You sign in on ${VN}'s own page and allow five permissions once: read your profile, balance, portfolio and orders, and place orders. You can revoke them on ${VN} at any time. This page never holds your money, your login or your keys.</p>
      <h3>Your orders</h3>
      <p>An order is placed only when you tap${o.rules ? ", or when a rule you set runs" : ""}, in your own ${VN} account, and shows in your ${VN} orders.</p>
      <h3>The other side</h3>
      <p>No one is on the other side of a lock, nothing is hedged for you, and there is no fee. Every lock fills on ${VN}, where you hold the position.</p>
      <h3>The record</h3>
      <p>Every lock is written to a public record in neutral words, with no account ids.</p>
      <div id="how-hs" hidden></div>
    </div>
    <div class="links"><a href="/app/privacy">Privacy</a><a href="${esc(o.recordUrl)}" rel="noopener">Public record</a></div>
  </div>
</div>
<!-- one lock in full: how it works on this position, the rules, the terms; filled when Details' last line is tapped -->
<div class="sheet" id="full" hidden role="dialog" aria-modal="true" aria-labelledby="full-h">
  <div class="sheet-c">
    <button type="button" class="x" aria-label="Close">×</button>
    <div id="full-b"></div>
  </div>
</div>
<div class="toast" id="toast" role="status" aria-live="polite" hidden></div>
<script>window.AEL_CFG = ${cfg};</script>
<script>
${JS}
</script>
</body>
</html>`;
}

export interface PrivacyPageOptions {
  venueName: string;
  recordUrl: string;
  /** the page's URL, for the way back */
  appUrl: string;
  /** who to write to for removal; the sentence is left out when unset */
  contact?: string;
  /** set while the page is behind an access code: how many days that cookie is kept */
  accessDays?: number;
  /** the buy ticket is switched on (MEMBER_APP_BUY): the page also places a buy the member taps, and keeps a record of it */
  buy?: boolean;
  /** a combo's last pick can be kept open (MEMBER_APP_LAST_LEG): that buy is named among the orders the page places */
  lastLeg?: boolean;
  /** rules can be set on a position (MEMBER_APP_RULES): the order a rule places, and the record of the rule, are named */
  rules?: boolean;
}

/** THE PRIVACY PAGE: what the page reads, writes, stores and never holds, in plain words, in the same skin. Linked from the foot and named on the venue's app registration. */
export function memberPrivacyHtml(o: PrivacyPageOptions): string {
  const V = esc(o.venueName);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex, nofollow">
<meta name="theme-color" content="#010101">
<link rel="icon" type="image/png" sizes="192x192" href="/app/icon-192.png">
<title>Privacy · Lock in for ${V}</title>
<style>
${CSS}
.doc { max-width: 680px; margin: 0 auto; padding: 8px 0 20px; }
.doc h1 { margin-bottom: 4px; }
.doc .when { font-size: 12.5px; color: var(--ael-dim); margin: 0 0 22px; }
.doc h2 { font-size: 15px; font-weight: 700; color: var(--ael-fg-strong); margin: 22px 0 6px; }
.doc p { margin: 0 0 10px; color: var(--ael-soft); font-size: 14.5px; line-height: 1.6; }
.doc p b { color: var(--ael-fg-strong); font-weight: 600; }
.doc ul { margin: 0 0 10px; padding-left: 20px; color: var(--ael-soft); font-size: 14.5px; line-height: 1.6; }
.doc .back { display: inline-flex; align-items: center; gap: 6px; margin: 26px 0 0; padding: 9px 14px; border: 1px solid var(--ael-border); border-radius: 999px; color: var(--ael-soft); text-decoration: none; font-size: 13.5px; }
.doc .back:hover { border-color: var(--ael-border-hover); color: var(--ael-fg-strong); }
</style>
</head>
<body class="ael-v-stx">
<header class="top">
  <div class="brand"><a class="venue" href="${esc(o.appUrl)}" aria-label="Lock in"><img class="vmark" src="/app/stx.png" alt="${V}"></a><span class="sep" aria-hidden="true"></span><span class="app"><img src="/app/bird.png" alt="">Lock in</span></div>
</header>
<main class="main"><article class="doc">
<h1>Privacy</h1>
<p class="when">How the Lock in page for ${V} handles what it reads.</p>

<h2>What this page reads from ${V}</h2>
<p>With your consent, given on ${V}'s own page: your ${V} user id, account id, handle and avatar; your balance; your open positions; and your orders. Positions and balance are read when you open the page and kept for at most fifteen seconds.</p>

<h2>What it writes</h2>
<p>Only the orders you tap: ${o.buy ? "<b>one buy</b> of a side you pick on the Games tab, or of a combo you build there, for the amount you name; " : ""}${o.lastLeg ? "<b>one buy</b> of the other team in a combo's last game, when you ask for it; " : ""}<b>one order</b> to lock a position you hold, or part of it${o.buy ? ";" : ","} and, if you choose to leave early, <b>one buy</b> of the same contracts. On a combo, ${V} places the order in your account when you take its firms' price.${o.rules ? " A rule you set on a position places <b>one order</b> to lock it, or part of it, when its price is reached, with this page closed; switching the rule off, or disconnecting, ends it." : ""} Nothing else is ever placed. Every order is attributed to this app in your ${V} order history.</p>

<h2>What it stores</h2>
<ul>
<li>The connection token ${V} issues, sealed (AES-GCM) on our server and deleted when you disconnect here or revoke the app on ${V}.</li>
<li>A record of each lock${o.buy ? " and of each buy placed from this page" : ""}: the market, the size, the prices, the times.</li>${o.rules ? "\n<li>Each rule you set: the position, its prices, when it was set and what it did.</li>" : ""}
</ul>
<p>It never stores your ${V} login, a payment method or money. <b>Your funds stay in your ${V} account at all times.</b></p>

<h2>The public record</h2>
<p>Each lock is also written to a <a href="${esc(o.recordUrl)}" rel="noopener">public record</a> in neutral words (the market, the size, the prices) with no account id, handle or name.${o.buy ? " A buy is not on the public record." : ""}</p>

<h2>Who else sees it</h2>
<p>No one. No analytics, no advertising, nothing shared or passed on. Pricing a lock reads other venues' public order books; none of your data is sent to them.</p>

<h2>Your session</h2>
<p>A random id in an HttpOnly cookie, kept 180 days, so the page knows which connection is yours.${o.accessDays ? ` While the page is open by invitation, a second HttpOnly cookie, kept ${o.accessDays} days, remembers that this browser entered the access code.` : ""} No tracking cookies.</p>

<h2>Your control</h2>
<p>Disconnect on the page, or revoke the app on ${V}; either ends our access at once and deletes the token.${o.contact ? ` Write to <a href="mailto:${esc(o.contact)}">${esc(o.contact)}</a> to have lock records that name your alias removed from our server; the public record keeps its neutral entries.` : ""}</p>

<h2>Who we are</h2>
<p>Atticus, a third party. This is not a product of ${V}.</p>
<a class="back" href="${esc(o.appUrl)}">← Back to Lock in</a>
</article></main>
</body>
</html>`;
}

const CSS = String.raw`
:root { color-scheme: dark; }
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; }
body {
  --ael-fg: #f4f4f4; --ael-fg-strong: #ffffff; --ael-soft: #d1d1d1; --ael-muted: #9a9a9a; --ael-dim: #818181; --ael-faint: #5c5c5c;
  --ael-bg: #141414; --ael-bg-deep: #0a0a0a; --ael-bg-raise: #1d1d1d; --ael-bg-hover: #262626;
  --ael-border: #2e2e2e; --ael-border-hover: #3a3a3a; --ael-divider: #262626;
  /* the edge: a hairline that reads on the page's black and on a raised or amber-washed panel alike; controls and the balance strip carry it (the grey border above vanishes on both) */
  --ael-edge: rgba(255, 255, 255, 0.13); --ael-edge-hover: rgba(255, 255, 255, 0.24);
  --ael-accent: #f9ae1c; --ael-accent-hover: #ffc91a; --ael-accent-ink: #1a1200; --ael-glow: #ffe233; --ael-accent-text: #ffc91a;
  --ael-accent-line: rgba(249, 174, 28, 0.6); --ael-accent-wash: rgba(249, 174, 28, 0.12); --ael-accent-wash-2: rgba(249, 174, 28, 0.16); --ael-accent-wash-3: rgba(249, 174, 28, 0.22);
  --ael-live: #ff5c5c; --ael-up: #4fd48a; --ael-parlay: #b48cff; --ael-parlay-wash: rgba(180, 140, 255, 0.14); --ael-parlay-line: rgba(180, 140, 255, 0.45);
  --ael-ring: rgba(255, 255, 255, 0.35); --ael-radius: 8px; --ael-radius-lg: 14px;
  background: #010101; color: var(--ael-fg);
  font: 15px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
  -webkit-font-smoothing: antialiased; min-height: 100vh; display: flex; flex-direction: column;
  padding-bottom: env(safe-area-inset-bottom); overscroll-behavior-y: contain;
}
a { color: inherit; }
button { font: inherit; }
button, a { -webkit-tap-highlight-color: transparent; }
:focus-visible { outline: 2px solid var(--ael-accent); outline-offset: 2px; border-radius: 6px; }
:focus:not(:focus-visible) { outline: 0; }
img { display: block; }

/* pull to refresh */
.ptr { position: fixed; top: 0; left: 0; right: 0; height: 0; overflow: hidden; display: flex; align-items: center; justify-content: center; gap: 8px; font-size: 12.5px; color: var(--ael-muted); background: #010101; z-index: 6; transition: height 0.15s ease-out; }
.ptr.ptr-on { height: 44px; }
.ptr-i { width: 14px; height: 14px; border-radius: 50%; border: 2px solid var(--ael-border-hover); border-top-color: var(--ael-accent); }
.ptr.ptr-busy .ptr-i { animation: ael-spin 0.8s linear infinite; }
.ptr.ptr-ready .ptr-i { border-color: var(--ael-accent); }

/* the top bar: the venue's mark, our bird and the word, the account */
.top { display: flex; align-items: center; gap: 18px; padding: 0 20px; height: 56px; border-bottom: 1px solid #1a1a1a; background: #010101; position: sticky; top: 0; z-index: 4; padding-top: env(safe-area-inset-top); }
.brand { display: flex; align-items: center; gap: 12px; min-width: 0; }
.brand .venue { display: inline-flex; align-items: center; text-decoration: none; }
.brand .vmark { height: 22px; width: auto; }
.brand .sep { width: 1px; height: 20px; background: #2c2c2c; }
.brand .app { display: inline-flex; align-items: center; gap: 7px; color: var(--ael-fg-strong); font-weight: 600; font-size: 15px; letter-spacing: 0.01em; white-space: nowrap; }
.brand .app img { height: 18px; width: auto; }
/* on the venue's demo: paper money, said where the name is */
.demo-t { flex: none; font-size: 10.5px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: var(--ael-accent-text); border: 1px solid var(--ael-accent-line); border-radius: 999px; padding: 2px 8px; line-height: 1.4; }
.demo-l { color: var(--ael-soft); font-size: 13px; }
.demo-l b { color: var(--ael-accent-text); font-weight: 600; }
/* the menu: everything that is not a position or a game (who is connected, how it works, the terms, privacy, the way back, disconnect) behind one button */
.menu-w { margin-left: auto; position: relative; flex: none; }
.menu-b { display: inline-flex; align-items: center; justify-content: center; width: 38px; height: 38px; padding: 0; border: 1px solid var(--ael-edge); border-radius: 999px; background: transparent; color: var(--ael-soft); cursor: pointer; }
.menu-b:hover, .menu-b[aria-expanded="true"] { border-color: var(--ael-edge-hover); color: var(--ael-fg-strong); }
.menu-b svg { width: 17px; height: 17px; }
.menu { position: absolute; right: 0; top: calc(100% + 8px); min-width: 224px; padding: 6px; display: flex; flex-direction: column; background: var(--ael-bg-raise); border: 1px solid var(--ael-edge); border-radius: var(--ael-radius-lg); box-shadow: 0 14px 36px rgba(0, 0, 0, 0.6); animation: ael-open 0.14s ease-out; }
.menu[hidden] { display: none; }
.menu-who { display: flex; align-items: center; gap: 8px; padding: 9px 12px 11px; margin: 0 0 4px; border-bottom: 1px solid var(--ael-divider); font-size: 13px; color: var(--ael-muted); min-width: 0; }
.menu-who[hidden] { display: none; }
.menu-who img { width: 22px; height: 22px; border-radius: 50%; background: var(--ael-bg); }
.menu-who b { font-weight: 600; color: var(--ael-fg-strong); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mi { display: flex; align-items: center; width: 100%; min-height: 42px; padding: 0 12px; border: 0; border-radius: 8px; background: transparent; color: var(--ael-soft); font: inherit; font-size: 14px; text-align: left; text-decoration: none; cursor: pointer; }
.mi:hover { background: var(--ael-bg-hover); color: var(--ael-fg-strong); }
.mi[hidden] { display: none; }
.mi.end { margin-top: 4px; color: var(--ael-muted); box-shadow: 0 -1px 0 var(--ael-divider); border-radius: 0 0 8px 8px; }

/* the tabs: a row under the bar; a segmented bar on a phone */
.tabs { display: flex; gap: 26px; padding: 0 max(20px, calc((100% - 720px) / 2)); border-bottom: 1px solid #1a1a1a; background: #010101; position: sticky; top: calc(56px + env(safe-area-inset-top)); z-index: 3; }
.tabs[hidden] { display: none; }
.tabs button { position: relative; background: none; border: 0; color: var(--ael-muted); font-size: 14px; font-weight: 500; padding: 14px 0 12px; cursor: pointer; }
.tabs button:hover { color: var(--ael-fg-strong); }
.tabs button[aria-selected="true"] { color: var(--ael-fg-strong); font-weight: 600; }
.tabs button[aria-selected="true"]::after { content: ""; position: absolute; left: 0; right: 0; bottom: -1px; height: 2px; background: var(--ael-accent); border-radius: 2px 2px 0 0; }
.tabs .n { display: inline-block; min-width: 18px; margin-left: 6px; padding: 0 5px; border-radius: 999px; background: var(--ael-bg-raise); color: var(--ael-soft); font-size: 11px; font-weight: 600; line-height: 18px; text-align: center; }
.tabs button[aria-selected="true"] .n { background: var(--ael-accent); color: var(--ael-accent-ink); }

.main { flex: 1; width: 100%; max-width: 760px; margin: 0 auto; padding: 22px 20px 44px; }
.foot { padding: 18px 20px 28px; font-size: 12.5px; color: var(--ael-dim); border-top: 1px solid #1a1a1a; display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px 18px; max-width: 760px; margin: 0 auto; width: 100%; line-height: 1.7; }
.foot .amark { height: 14px; width: auto; display: inline-block; vertical-align: middle; position: relative; top: -1px; margin: 0 -4px 0 2px; }
.foot a { color: var(--ael-muted); text-decoration: none; white-space: nowrap; }
.foot a:hover { color: var(--ael-soft); text-decoration: underline; text-underline-offset: 2px; }

/* the three steps: the empty portfolio's words (How it works carries the same three with a line under each) */
.tsteps { display: flex; flex-wrap: wrap; gap: 6px 18px; margin: 0; padding: 0; list-style: none; counter-reset: s; flex: 1; min-width: 0; }
.tsteps li { display: inline-flex; align-items: center; gap: 8px; font-size: 13px; color: var(--ael-muted); white-space: nowrap; }
.tsteps li::before { counter-increment: s; content: counter(s); flex: none; width: 20px; height: 20px; border-radius: 50%; background: var(--ael-accent-wash-2); border: 1px solid var(--ael-accent-line); color: var(--ael-accent-text); font-size: 11.5px; font-weight: 700; display: inline-flex; align-items: center; justify-content: center; }
.tsteps li b { color: var(--ael-fg-strong); font-weight: 600; }
.empty .tsteps { justify-content: center; margin: 0 0 14px; }
.empty p { margin: 0; }

/* how it works: a card in the middle on a desk, a sheet from the bottom on a phone */
.sheet { position: fixed; inset: 0; z-index: 8; display: flex; align-items: center; justify-content: center; padding: 20px; background: rgba(0, 0, 0, 0.62); }
.sheet[hidden] { display: none; }
.sheet-c { position: relative; width: 100%; max-width: 520px; max-height: calc(100vh - 40px); overflow: auto; background: var(--ael-bg-raise); border: 1px solid var(--ael-edge); border-radius: var(--ael-radius-lg); padding: 22px 22px 18px; color: var(--ael-soft); font-size: 14px; line-height: 1.5; animation: ael-pop 0.2s ease-out; }
.sheet-c h2 { margin: 0 0 16px; font-size: 19px; color: var(--ael-fg-strong); padding-right: 36px; }
.sheet-c .x { position: absolute; top: 12px; right: 12px; width: 32px; height: 32px; padding: 0; border-radius: 50%; border: 1px solid var(--ael-edge); background: transparent; color: var(--ael-muted); font-size: 18px; line-height: 1; cursor: pointer; }
.sheet-c .x:hover { color: var(--ael-fg-strong); border-color: var(--ael-edge-hover); }
.sheet-c .steps { margin-bottom: 16px; }
.sheet-c p { margin: 0 0 10px; color: var(--ael-muted); font-size: 13px; }
/* a heading reads as a heading: white and bold over grey text */
.sheet-c h3 { margin: 14px 0 3px; font-size: 13px; font-weight: 600; color: var(--ael-fg-strong); }
.sheet-c .demo-l { color: var(--ael-soft); }
.sheet-c .more { padding-left: 0; color: var(--ael-soft); }
.sheet-c .full { padding-bottom: 4px; }
.sheet-c .full h3:first-child { margin-top: 4px; }
.sheet-c .ael-rgrid { gap: 8px; font-size: 13px; margin: 0 0 10px; }
.sheet-c .ael-rg { grid-template-columns: 1fr; row-gap: 1px; }
.sheet-c .ael-rg > span { color: var(--ael-soft); font-weight: 600; }
.sheet-c .ael-rg > span::first-letter { text-transform: uppercase; }
.sheet-c .ael-rg > b { color: var(--ael-muted); font-weight: 400; }
.sheet-c code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; }
.sheet-c .links .lnk { background: none; border: 0; padding: 0; font: inherit; color: var(--ael-soft); text-decoration: underline; text-underline-offset: 2px; cursor: pointer; }
.sheet-c .links { display: flex; flex-wrap: wrap; gap: 8px 16px; margin-top: 14px; padding-top: 12px; border-top: 1px solid var(--ael-divider); font-size: 13px; }
.sheet-c .links a { color: var(--ael-soft); }
@keyframes ael-up { from { transform: translateY(24px); opacity: 0; } to { transform: none; opacity: 1; } }

h1 { font-size: 22px; font-weight: 700; margin: 0 0 14px; color: var(--ael-fg-strong); letter-spacing: -0.01em; display: flex; align-items: baseline; gap: 12px; }
h1 small { font-size: 13px; font-weight: 500; color: var(--ael-dim); margin-left: auto; }
h2.grp { font-size: 12px; font-weight: 600; letter-spacing: 0.08em; text-transform: uppercase; color: var(--ael-dim); margin: 26px 0 6px; }
h2.grp[hidden] { display: none; }
.sub { color: var(--ael-muted); font-size: 13.5px; margin: -6px 0 16px; line-height: 1.5; }
.sub b { color: var(--ael-soft); font-weight: 600; }
.sub.help { margin-top: -8px; padding: 8px 12px; border-left: 2px solid var(--ael-edge); color: var(--ael-soft); font-size: 13px; }
.sub.help[hidden] { display: none; }
/* the i beside a heading: one tap for what a word means, nothing on the page until then; dim, amber once open */
.qm { flex: none; display: inline-flex; align-items: center; justify-content: center; width: 24px; height: 24px; padding: 0; margin-left: -4px; border: 0; border-radius: 50%; background: transparent; color: var(--ael-dim); cursor: pointer; align-self: center; }
.qm svg { width: 17px; height: 17px; display: block; }
.qm:hover { color: var(--ael-soft); }
.qm[aria-expanded="true"] { color: var(--ael-accent-text); }
.sub.help { border-left-color: var(--ael-accent-line); }
@media (pointer: coarse) { .qm { width: 32px; height: 32px; margin-left: -8px; } }
.note { font-size: 13px; color: var(--ael-soft); background: var(--ael-bg-raise); border: 1px solid var(--ael-border); border-radius: var(--ael-radius); padding: 10px 12px; margin: 0 0 14px; display: flex; align-items: center; gap: 12px; }
.note.err { border-color: rgba(255, 107, 107, 0.5); color: #ffb4b4; }
.note.ok { border-color: var(--ael-accent-line); }
.note .x { margin-left: auto; background: none; border: 0; color: var(--ael-dim); font-size: 18px; line-height: 1; padding: 2px 4px; cursor: pointer; flex: none; }
.note .x:hover { color: var(--ael-fg-strong); }
.note .ael-go { margin: 0; width: auto; height: 32px; font-size: 13px; flex: none; }
.note p { margin: 0; line-height: 1.5; }

/* the balance strip: what the sale lands in */
.bal { display: flex; align-items: baseline; gap: 10px 16px; flex-wrap: wrap; padding: 12px 14px; margin: 0 0 18px; border: 1px solid var(--ael-edge); border-radius: var(--ael-radius); background: var(--ael-bg-raise); font-size: 13px; color: var(--ael-muted); }
.bal b { font-size: 18px; font-weight: 700; color: var(--ael-fg-strong); font-variant-numeric: tabular-nums; letter-spacing: -0.01em; }
.bal .av { font-variant-numeric: tabular-nums; }
.bal .pulse b { color: var(--ael-accent-text); animation: ael-pulse 1.4s ease-out; }
@keyframes ael-pulse { 0% { color: var(--ael-glow); } 100% { color: var(--ael-accent-text); } }
.bal .r { margin-left: auto; font-size: 12px; color: var(--ael-dim); }
.bal .lnk { background: none; border: 0; padding: 0; color: var(--ael-soft); text-decoration: underline; text-underline-offset: 2px; cursor: pointer; font-size: 13px; }

/* the connect card: one thing to do, and what happens when you do it */
.connect { max-width: 520px; margin: 32px auto 0; background: var(--ael-bg-raise); border: 1px solid var(--ael-border); border-radius: var(--ael-radius-lg); padding: 26px 26px 20px; }
.connect h2 { margin: 0 0 8px; font-size: 19px; color: var(--ael-fg-strong); }
.connect p { margin: 0 0 14px; color: var(--ael-soft); font-size: 14px; line-height: 1.5; }
.connect .ael-go { margin: 6px 0 12px; height: 46px; }
.connect .ael-fine { text-align: center; margin: 0; }
.connect .lnk { background: none; border: 0; padding: 0; font: inherit; color: var(--ael-soft); text-decoration: underline; text-underline-offset: 2px; cursor: pointer; }
.steps { display: flex; flex-direction: column; gap: 10px; margin: 0 0 18px; padding: 0; list-style: none; counter-reset: s; }
.steps li { display: flex; gap: 12px; align-items: flex-start; font-size: 13.5px; color: var(--ael-soft); line-height: 1.45; }
.steps li::before { counter-increment: s; content: counter(s); flex: none; width: 22px; height: 22px; border-radius: 50%; background: var(--ael-accent-wash-2); border: 1px solid var(--ael-accent-line); color: var(--ael-accent-text); font-size: 12px; font-weight: 700; display: inline-flex; align-items: center; justify-content: center; margin-top: 1px; }
.steps li b { color: var(--ael-fg-strong); font-weight: 600; }
.steps li small { display: block; color: var(--ael-muted); font-size: 12.5px; margin-top: 2px; }
.connecting { text-align: center; padding: 48px 26px 40px; }
.connecting .spin { width: 44px; height: 44px; margin: 0 auto 16px; border-radius: 50%; border: 3px solid var(--ael-border-hover); border-top-color: var(--ael-accent); animation: ael-spin 0.9s linear infinite; }
.connecting .ok { width: 44px; height: 44px; margin: 0 auto 16px; border-radius: 50%; background: var(--ael-accent); display: flex; align-items: center; justify-content: center; animation: ael-pop 0.35s ease-out; }
.connecting .ok svg { width: 24px; height: 24px; }
@keyframes ael-pop { from { transform: scale(0.6); opacity: 0; } to { transform: none; opacity: 1; } }
.connecting h2 { margin: 0 0 6px; }
.connecting p { margin: 0; color: var(--ael-muted); }
.denied { display: flex; gap: 12px; align-items: flex-start; padding: 12px 14px; margin: 0 0 16px; border: 1px solid rgba(255, 107, 107, 0.4); background: rgba(255, 92, 92, 0.08); border-radius: var(--ael-radius); font-size: 13.5px; color: var(--ael-soft); line-height: 1.5; }
.denied svg { width: 18px; height: 18px; flex: none; margin-top: 2px; color: #ff8a8a; }
.denied b { color: var(--ael-fg-strong); display: block; }

/* skeletons while the first read lands */
.sk { border-radius: 6px; background: linear-gradient(90deg, #161616 25%, #1f1f1f 37%, #161616 63%); background-size: 400% 100%; animation: ael-sk 1.4s ease infinite; }
@keyframes ael-sk { 0% { background-position: 100% 50%; } 100% { background-position: 0 50%; } }
.skrow { padding: 16px 0 14px; border-bottom: 1px solid #1c1c1c; }
.skrow .sk { height: 14px; margin: 0 0 10px; }
.skrow .sk.a { width: 46%; height: 17px; }
.skrow .sk.b { width: 70%; }
.skrow .sk.c { width: 100%; height: 46px; border-radius: var(--ael-radius); margin: 12px 0 0; }

/* the portfolio: the venue's own rows, the Lock in line under each */
.rows { display: flex; flex-direction: column; }
.pos { padding: 16px 0 14px; border-bottom: 1px solid #1c1c1c; }
.pos:last-child { border-bottom: 0; }
.pos-h { display: flex; align-items: center; gap: 12px; }
.mark { flex: none; width: 36px; height: 36px; border-radius: 50%; display: inline-flex; align-items: center; justify-content: center; font-size: 12px; font-weight: 700; letter-spacing: 0.02em; color: #fff; background: #333; text-shadow: 0 1px 0 rgba(0, 0, 0, 0.3); }
.mark.sm { width: 30px; height: 30px; font-size: 11px; }
.mark.parlay { background: var(--ael-parlay-wash); border: 1px solid var(--ael-parlay-line); color: var(--ael-parlay); }
.mark.parlay svg { width: 16px; height: 16px; }
.pos-t { flex: 1; min-width: 0; }
.pos-t .name { font-size: 16px; font-weight: 700; color: var(--ael-fg-strong); letter-spacing: -0.01em; line-height: 1.25; }
.pos-t .name small { font-weight: 500; font-size: 13px; color: var(--ael-muted); margin-left: 5px; }
.pos-t .evt { font-size: 13px; color: var(--ael-muted); margin-top: 2px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.pos-t .evt b { font-weight: 500; color: var(--ael-soft); }
.pos-t .evt .nb { white-space: nowrap; }
.pos .pays { flex: none; text-align: right; font-size: 15px; font-weight: 700; color: var(--ael-fg-strong); font-variant-numeric: tabular-nums; white-space: nowrap; }
.pos .pays small { display: block; font-weight: 500; font-size: 11px; color: var(--ael-dim); letter-spacing: 0.04em; text-transform: uppercase; }
/* what the ticket has done since it was bought, under what it pays: the one figure a holder acts on */
.pos .pays .since { display: block; margin-top: 3px; font-size: 12px; font-weight: 600; line-height: 1; }
.pos .pays .since.up { color: var(--ael-up); }
.pos .pays .since.dn { color: var(--ael-dim); }
/* History's tally: Portfolio's balance strip to the pixel (the same rules, the same narrow-screen rules); a tap opens the breakdown under it */
.tally { display: flex; align-items: baseline; gap: 10px 16px; flex-wrap: wrap; width: 100%; padding: 12px 14px; margin: 0 0 18px; border: 1px solid var(--ael-edge); border-radius: var(--ael-radius); background: var(--ael-bg-raise); font: inherit; font-size: 13px; color: var(--ael-muted); text-align: left; cursor: pointer; }
.tally .tl { color: var(--ael-soft); font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
.tally .fig { margin-left: auto; flex: none; white-space: nowrap; display: inline-flex; align-items: baseline; gap: 6px; }
.tally b { font-size: 18px; font-weight: 700; color: var(--ael-fg-strong); font-variant-numeric: tabular-nums; letter-spacing: -0.01em; }
.tally.up b { color: var(--ael-up); }
.tally .ael-tgc { width: 12px; height: 12px; color: var(--ael-dim); align-self: center; }
.tally .ael-tgc svg { width: 12px; height: 12px; }
.tally[aria-expanded="true"] .ael-tgc { transform: rotate(180deg); }
.tally .tb { display: none; flex-basis: 100%; font-size: 12.5px; line-height: 1.4; color: var(--ael-dim); }
.tally[aria-expanded="true"] .tb { display: block; }
.tally .tb b { font-size: inherit; font-weight: 600; color: var(--ael-soft); letter-spacing: 0; }
.chip { display: inline-flex; align-items: center; gap: 4px; height: 24px; font-size: 12px; line-height: 1; padding: 0 8px; border-radius: 6px; background: var(--ael-bg-raise); border: 1px solid var(--ael-border); color: var(--ael-muted); font-variant-numeric: tabular-nums; white-space: nowrap; }
.chip b { font-weight: 600; color: var(--ael-soft); }
.live-tag { display: inline-flex; align-items: center; gap: 5px; color: var(--ael-soft); font-weight: 500; }
.live-tag i { width: 7px; height: 7px; border-radius: 50%; background: #e5484d; box-shadow: 0 0 0 3px rgba(229, 72, 77, 0.18); animation: ael-live 1.6s ease-in-out infinite; }
@keyframes ael-live { 0%, 100% { opacity: 1; } 50% { opacity: 0.45; } }
.ael-fine.ael-live { color: var(--ael-muted); }
.chip.price { background: var(--ael-bg-deep); border-color: var(--ael-accent-line); color: var(--ael-fg-strong); font-weight: 700; font-size: 12.5px; padding: 0 9px; }
.chip.price small { font-weight: 500; font-size: 10.5px; color: var(--ael-dim); letter-spacing: 0.04em; text-transform: uppercase; }
.chip.floor { color: var(--ael-soft); }
.chip.floor b { color: var(--ael-accent-text); }
.chip.lg { background: transparent; color: var(--ael-dim); font-weight: 600; letter-spacing: 0.06em; font-size: 10.5px; padding: 0 6px; height: 20px; }
.pos.muted .pos-t .name { color: var(--ael-soft); }
.pos.muted .pays { color: var(--ael-muted); }
.pos.muted .mark:not(.parlay) { filter: saturate(0.35); opacity: 0.85; }
.pos.muted .chip { color: var(--ael-dim); }
.pos .ael-row { margin: 11px 0 0 48px; }
.empty { color: var(--ael-muted); font-size: 14px; padding: 26px 18px; text-align: center; line-height: 1.5; border: 1px dashed var(--ael-border); border-radius: var(--ael-radius-lg); margin: 4px 0 0; }
.empty a { color: var(--ael-accent-text); }
.status { font-size: 12px; color: var(--ael-dim); margin: 12px 0 0; text-align: right; }

/* a combination's legs */
.legs { display: flex; flex-direction: column; margin: 0 0 4px; }
.leg { display: flex; align-items: center; gap: 10px; padding: 8px 0; border-bottom: 1px solid var(--ael-divider); font-size: 13.5px; }
.leg:last-child { border-bottom: 0; }
.leg .ld { flex: none; width: 8px; height: 8px; border-radius: 50%; background: var(--ael-faint); }
.leg .ld.live { background: var(--ael-live); box-shadow: 0 0 0 3px rgba(255, 92, 92, 0.18); }
.leg .ld.won { background: var(--ael-accent); }
.leg .ld.lost { background: var(--ael-border-hover); }
.leg .ln { flex: 1; min-width: 0; color: var(--ael-fg); }
.leg .ln small { display: block; color: var(--ael-muted); font-size: 12px; margin-top: 1px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.leg .ls { flex: none; font-size: 11.5px; color: var(--ael-muted); text-transform: uppercase; letter-spacing: 0.05em; }
.leg .ls.live { color: var(--ael-live); }
.leg .ls.won { color: var(--ael-accent-text); }
.leg .ls.lost { color: var(--ael-live); }
.leg .ls.void { color: var(--ael-dim); }
.leg .lp { flex: none; font-size: 12.5px; color: var(--ael-soft); font-variant-numeric: tabular-nums; letter-spacing: 0; text-transform: none; }
.leg .lp.dim { color: var(--ael-faint); }
.leg .ls .lp { color: inherit; opacity: 0.85; margin-left: 2px; }
.legs-h { font-size: 12px; color: var(--ael-dim); margin: 8px 0 2px; letter-spacing: 0.04em; text-transform: uppercase; }
.ael-offer-acts + .legs-h, .ael-rules + .legs-h { margin-top: 14px; }

/* the games: what the venue lists that we protect, by day */
.gbar { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin: 0 0 18px; }
.gbar .f { font-size: 12.5px; padding: 6px 11px; border-radius: 999px; border: 1px solid var(--ael-edge); background: transparent; color: var(--ael-muted); cursor: pointer; }
.gbar .f:hover { color: var(--ael-fg-strong); border-color: var(--ael-edge-hover); }
.gbar .f[aria-pressed="true"] { background: var(--ael-bg-raise); border-color: var(--ael-edge-hover); color: var(--ael-fg-strong); font-weight: 600; }
.gbar[hidden] { display: none; }
/* Single | Combo and the leagues, one row that stays under the tabs while the list scrolls: the filter is changed from anywhere in the list */
.gctl { position: sticky; top: calc(56px + 45px + env(safe-area-inset-top)); z-index: 3; display: flex; align-items: center; gap: 10px; background: #010101; margin: -8px 0 6px; padding: 8px 0; }
.gctl.none { display: none; }
.gctl .gmode { flex: none; margin: 0; }
.gctl .gbar { flex: 1; min-width: 0; margin: 0; flex-wrap: nowrap; overflow-x: auto; -webkit-overflow-scrolling: touch; scrollbar-width: none; }
.gctl .gbar::-webkit-scrollbar { display: none; }
.gctl .gbar .f { flex: none; }
.day { margin: 0 0 8px; }
.day-h { position: sticky; top: calc(56px + 45px + var(--gctl, 0px) + env(safe-area-inset-top)); z-index: 2; background: #010101; padding: 10px 0 8px; font-size: 12px; font-weight: 600; letter-spacing: 0.08em; text-transform: uppercase; color: var(--ael-dim); display: flex; align-items: baseline; gap: 10px; }
.day-h small { font-weight: 500; letter-spacing: 0; text-transform: none; color: var(--ael-faint); }
.game { position: relative; padding: 14px 0 14px 14px; border-bottom: 1px solid #1c1c1c; }
.game::before { content: ""; position: absolute; left: 0; top: 16px; bottom: 16px; width: 3px; border-radius: 3px; background: transparent; }
.game.held::before { background: var(--ael-accent); }
.game-h { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.game-h .lg { flex: none; }
.game-h b { font-size: 15px; font-weight: 700; color: var(--ael-fg-strong); }
.game-h .gt { font-size: 12.5px; color: var(--ael-muted); display: inline-flex; align-items: center; gap: 5px; }
.game-h .gt svg { width: 12px; height: 12px; color: var(--ael-dim); }
.game-h .until { margin-left: auto; font-size: 12px; color: var(--ael-dim); white-space: nowrap; }
.sides { display: flex; flex-direction: column; gap: 8px; margin-top: 10px; }
.side { display: flex; align-items: center; gap: 12px; padding: 10px 12px; border: 1px solid var(--ael-border); border-radius: var(--ael-radius); background: var(--ael-bg); }
.side.held { border-color: var(--ael-accent-line); background: var(--ael-accent-wash); }
.side .mk { position: relative; flex: none; display: inline-flex; }
.side .mk i { position: absolute; right: -3px; bottom: -3px; width: 14px; height: 14px; border-radius: 50%; background: var(--ael-bg-deep); border: 1px solid var(--ael-border-hover); color: var(--ael-soft); font: 700 8.5px/12px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; font-style: normal; text-align: center; }
.side .sn { flex: 1; min-width: 0; font-size: 14.5px; font-weight: 600; color: var(--ael-fg-strong); }
.side .sn small { display: block; font-size: 12px; font-weight: 400; color: var(--ael-muted); margin-top: 1px; }
.side .px { display: inline-flex; align-items: center; gap: 6px; flex: none; }
.side .buy { display: inline-flex; align-items: center; gap: 6px; flex: none; padding: 8px 13px; border-radius: 999px; border: 1px solid var(--ael-accent-line); background: var(--ael-accent-wash-2); color: var(--ael-fg-strong); font-size: 13px; font-weight: 600; text-decoration: none; white-space: nowrap; }
.side .buy:hover { background: var(--ael-accent-wash-3); }
.side .buy svg { width: 12px; height: 12px; }
.side .have { flex: none; display: inline-flex; align-items: center; gap: 5px; font-size: 12px; font-weight: 600; color: var(--ael-accent-text); white-space: nowrap; padding: 6px 10px; border-radius: 999px; border: 1px solid var(--ael-accent-line); text-decoration: none; }
.side .have svg { width: 12px; height: 12px; }
.side button.buy { appearance: none; font: inherit; font-size: 13px; font-weight: 600; cursor: pointer; font-variant-numeric: tabular-nums; }
.side button.buy[aria-expanded="true"] { background: var(--ael-accent-wash-3); border-color: var(--ael-accent); }
.side button.buy small { font-size: 12px; font-weight: 500; color: var(--ael-soft); }
/* combo mode: the switch above the list, a side's button as a pick, and the slip fixed at the foot while a combo is being built */
.gmode { display: inline-flex; margin: 0 0 14px; border: 1px solid var(--ael-edge); border-radius: 999px; padding: 2px; }
.gmode:empty { display: none; }
.gmode button { appearance: none; border: 0; background: transparent; color: var(--ael-muted); font: inherit; font-size: 12.5px; font-weight: 600; padding: 6px 14px; border-radius: 999px; cursor: pointer; }
.gmode button[aria-pressed="true"] { background: var(--ael-accent); color: var(--ael-accent-ink); }
.side button.buy[aria-pressed="true"] { background: var(--ael-accent); border-color: var(--ael-accent); color: var(--ael-accent-ink); }
.slip { position: fixed; left: 0; right: 0; bottom: 0; z-index: 5; padding: 0 max(12px, calc((100% - 720px) / 2)) calc(10px + env(safe-area-inset-bottom)); pointer-events: none; }
.slip:empty { display: none; }
.slip .ticket { pointer-events: auto; margin: 0; box-shadow: 0 -10px 32px rgba(0, 0, 0, 0.7); }
.slip-pad { display: none; }
.slip:not(:empty) + .slip-pad { display: block; height: 300px; }
.slip-pks { display: flex; flex-wrap: wrap; gap: 6px; margin: 0 0 10px; }
.slip-pk { appearance: none; display: inline-flex; align-items: center; gap: 6px; padding: 5px 10px; border-radius: 999px; border: 1px solid var(--ael-edge); background: var(--ael-bg-raise); color: var(--ael-fg-strong); font: inherit; font-size: 12.5px; font-weight: 600; cursor: pointer; }
.slip-pk i { font-style: normal; color: var(--ael-muted); }
/* the buy ticket: opens under the side it buys; amounts, what they buy at the venue's offers, one button */
.ticket { margin: -2px 0 2px; padding: 12px 12px 8px; border: 1px solid var(--ael-accent-line); border-radius: var(--ael-radius); background: var(--ael-bg-deep); }
.ticket.done { border-color: rgba(79, 212, 138, 0.5); }
.tk-h { display: flex; align-items: baseline; gap: 4px 10px; flex-wrap: wrap; margin: 0 0 10px; }
.tk-h b { font-size: 14.5px; font-weight: 600; color: var(--ael-fg-strong); }
.tk-h span { font-size: 12.5px; color: var(--ael-muted); margin-left: auto; font-variant-numeric: tabular-nums; }
.ticket.done .tk-h b { display: inline-flex; align-items: center; gap: 6px; }
.ticket.done .tk-h svg { width: 14px; height: 14px; color: var(--ael-up); }
.tk-amts { display: flex; flex-wrap: wrap; gap: 6px; margin: 0 0 4px; }
.tk-amt { appearance: none; min-height: 38px; padding: 0 14px; border-radius: 999px; border: 1px solid var(--ael-edge); background: transparent; color: var(--ael-soft); font: inherit; font-size: 14px; font-weight: 600; cursor: pointer; font-variant-numeric: tabular-nums; }
.tk-amt:hover { border-color: var(--ael-edge-hover); color: var(--ael-fg-strong); }
.tk-amt[aria-pressed="true"], .tk-other.on { border-color: var(--ael-accent); background: var(--ael-accent-wash-2); color: var(--ael-fg-strong); }
.tk-other { display: inline-flex; align-items: center; gap: 3px; min-height: 38px; padding: 0 12px; border-radius: 999px; border: 1px solid var(--ael-edge); color: var(--ael-muted); font-size: 14px; font-weight: 600; }
.tk-other input { width: 62px; border: 0; outline: 0; background: transparent; color: var(--ael-fg-strong); font: inherit; font-size: 16px; font-weight: 600; font-variant-numeric: tabular-nums; padding: 0; }
.tk-other input::placeholder { color: var(--ael-dim); font-weight: 500; font-size: 14px; }
.ticket .ael-fine b { color: var(--ael-fg-strong); font-weight: 600; }
.ticket .ael-fine a { color: var(--ael-soft); white-space: nowrap; }
.ticket .ael-fine a svg { width: 11px; height: 11px; display: inline-block; vertical-align: -1px; margin-left: 3px; }
.ticket .tk-wait, .cv .tk-wait { font-size: 13px; color: var(--ael-muted); padding: 10px 0; }
.cv { margin: 14px 0 0; padding: 12px 0 0; border-top: 1px solid var(--ael-divider); }
.cv .tk-h { margin-bottom: 8px; }
.cv .tk-amts { margin: 10px 0 4px; }
.cv .ael-fine b { color: var(--ael-fg-strong); font-weight: 600; }
.cv .cv-done { display: flex; align-items: center; gap: 6px; color: var(--ael-fg-strong); }
.cv .cv-done svg { width: 14px; height: 14px; color: var(--ael-up); flex: none; }
.cv .ael-go, .cv .ael-go.ael-quiet { margin-top: 10px; }
.cv .ael-go.ael-quiet { display: flex; width: 100%; height: 44px; border-color: var(--ael-accent-line); font-size: 15px; }
.ticket .tk-more { display: flex; justify-content: flex-end; margin: -4px 0 0; }
/* a rule set with the buy: one quiet pill above the button, closed until asked for */
.ticket .tk-rule { display: flex; margin: 10px 0 2px; }
.ticket .tk-rule .ael-rule { min-height: 34px; max-width: 100%; font-size: 13px; }
.ticket .tk-rule .ael-rule span { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.ticket .ael-rules { margin: 8px 0 4px; background: linear-gradient(var(--ael-accent), var(--ael-accent)) top / 100% 2px no-repeat, var(--ael-bg-raise); }
.ticket .ael-fine.tk-ruled { display: flex; align-items: center; gap: 6px; color: var(--ael-accent-text); }
.ticket .ael-fine.tk-ruled .ael-bird { flex: none; }
.slip .ticket { max-height: calc(100vh - 72px); max-height: calc(100dvh - 72px); overflow-y: auto; overscroll-behavior: contain; }
@media (pointer: coarse) { .ticket .tk-rule .ael-rule { min-height: 40px; } }
.ticket .ael-details { margin-top: 0; }
.ticket .ael-dv a { color: var(--ael-soft); white-space: nowrap; }
.ticket .ael-dv a svg { width: 11px; height: 11px; display: inline-block; vertical-align: -1px; margin-left: 3px; }
.more { display: block; width: 100%; margin: 16px 0 0; height: 42px; border: 1px solid var(--ael-edge); border-radius: var(--ael-radius); background: transparent; color: var(--ael-soft); font-size: 14px; cursor: pointer; }
.more:hover { border-color: var(--ael-edge-hover); color: var(--ael-fg-strong); }

/* history */
.hist { padding: 14px 0 12px; border-bottom: 1px solid #1c1c1c; }
.hist .pos-h { margin-bottom: 10px; }
.hist .pos-t .name { font-size: 15px; }

/* the toast: one line, at the foot */
.toast { position: fixed; left: 0; right: 0; width: fit-content; margin: 0 auto; bottom: calc(22px + env(safe-area-inset-bottom)); transform: translateY(8px); background: var(--ael-bg-raise); border: 1px solid var(--ael-accent-line); color: var(--ael-fg-strong); font-size: 14px; padding: 11px 16px; border-radius: 999px; box-shadow: 0 8px 28px rgba(0, 0, 0, 0.5); z-index: 7; opacity: 0; transition: opacity 0.2s, transform 0.2s; white-space: nowrap; }
.toast b { color: var(--ael-accent-text); font-variant-numeric: tabular-nums; }
.toast { display: inline-flex; align-items: center; gap: 9px; }
.toast .tt { min-width: 0; }
.toast .tk { flex: none; width: 16px; height: 16px; border-radius: 50%; background: var(--ael-accent); position: relative; }
.toast .tk::after { content: ""; position: absolute; left: 5px; top: 2px; width: 4px; height: 8px; border: solid #050505; border-width: 0 2px 2px 0; transform: rotate(45deg); }
.bal .delta { display: inline-block; margin-left: 8px; padding: 2px 8px; border-radius: 999px; font-size: 12.5px; font-weight: 600; color: var(--ael-accent-text); background: var(--ael-accent-wash, rgba(245, 158, 11, 0.14)); border: 1px solid var(--ael-accent-line); font-variant-numeric: tabular-nums; animation: ael-rise 0.35s ease-out; vertical-align: 2px; }
.bal .delta.neg { color: var(--ael-soft); background: var(--ael-bg); border-color: var(--ael-border); }
@keyframes ael-rise { from { opacity: 0; transform: translateY(4px); } to { opacity: 1; transform: none; } }
.toast.on { opacity: 1; transform: none; }
.toast.quiet { border-color: var(--ael-edge); }
.toast.quiet .tk { display: none; }
.toast[hidden] { display: none; }

/* the line, the panel and the slip: the extension's grammar, the venue's palette */
.ael-row { display: block; position: relative; max-width: 680px; padding: 0; color: var(--ael-fg); font-size: 14px; text-align: left; }
.ael-box { border: 1px solid var(--ael-accent-line); border-radius: var(--ael-radius); background: var(--ael-bg); overflow: hidden; transition: border-color 0.12s, background 0.12s; }
.ael-box:has(.ael-line-on) { border-color: var(--ael-accent); background: var(--ael-accent-wash); }
.ael-box:has(.ael-line-off), .ael-box:has(.ael-line-wait) { border-color: var(--ael-border); background: transparent; }
.ael-box:has(.t-parlay) { border-color: var(--ael-parlay-line); background: var(--ael-parlay-wash); }
.ael-line { display: flex; align-items: center; gap: 12px; width: 100%; min-height: 44px; padding: 8px 12px 8px 8px; border: 0; background: transparent; color: var(--ael-fg); cursor: pointer; text-align: left; font: inherit; }
.ael-line:hover { background: var(--ael-accent-wash); }
.ael-line-off:hover, .ael-line-wait:hover { background: transparent; }
.ael-line-wait, .ael-line-off:not(.t-parlay):not(.t-hist) { cursor: default; }
.ael-line-off.t-hist:hover { background: var(--ael-bg-raise); }
.ael-tag { display: inline-flex; flex: none; align-items: center; gap: 6px; padding: 4px 11px 4px 8px; border-radius: 999px; border: 1px solid var(--ael-accent-line); background: var(--ael-accent-wash-2); color: var(--ael-fg-strong); font-size: 12.5px; font-weight: 600; line-height: 16px; white-space: nowrap; }
.ael-tag .ael-ic { width: 14px; height: 14px; color: var(--ael-glow); }
.ael-tag .ael-ic svg { width: 14px; height: 14px; }
.ael-tag svg path:last-child { stroke: var(--ael-bg); }
.ael-line-on .ael-tag { background: var(--ael-accent); border-color: var(--ael-accent); color: var(--ael-accent-ink); }
.ael-line-on .ael-tag .ael-ic { color: var(--ael-accent-ink); }
.ael-line-on .ael-tag svg path:last-child { stroke: var(--ael-accent); }
.ael-line-off .ael-tag, .ael-line-wait .ael-tag { padding: 4px 11px; background: var(--ael-bg-deep); border-color: var(--ael-border-hover); color: var(--ael-soft); }
.ael-line-off.t-live .ael-tag::before { content: ""; width: 7px; height: 7px; border-radius: 50%; background: var(--ael-live); box-shadow: 0 0 0 3px rgba(255, 92, 92, 0.2); }
.ael-line-off.t-close .ael-tag { color: var(--ael-muted); }
.ael-line-off.t-parlay .ael-tag { background: var(--ael-parlay-wash); border-color: var(--ael-parlay-line); color: var(--ael-parlay); }
.ael-line-off.t-parlay:hover { background: var(--ael-parlay-wash); }
.ael-ic { display: inline-flex; flex: none; width: 18px; height: 18px; align-items: center; justify-content: center; color: var(--ael-glow); }
.ael-ic svg { width: 16px; height: 16px; display: block; }
.ael-fact { flex: 1; min-width: 0; font-size: 14px; color: var(--ael-fg); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.hist .ael-fact { white-space: normal; line-height: 1.35; }
.ael-fact b { font-weight: 600; color: var(--ael-fg-strong); font-variant-numeric: tabular-nums; }
.ael-fact .ael-dim { color: var(--ael-muted); font-size: 12.5px; }
.ael-line-off .ael-fact, .ael-line-wait .ael-fact { color: var(--ael-muted); white-space: normal; }
.ael-chev { flex: none; width: 16px; height: 16px; color: var(--ael-dim); transition: transform 0.18s ease; }
.ael-chev svg { width: 16px; height: 16px; display: block; }
.ael-line.ael-open .ael-chev { transform: rotate(180deg); color: var(--ael-muted); }
.ael-line.ael-flash { animation: ael-flash 0.7s ease-out; }
@keyframes ael-flash { 0%, 35% { background: var(--ael-accent); } 100% { background: transparent; } }
.ael-panel { display: none; padding: 2px 14px 12px; border-top: 1px solid var(--ael-divider); color: var(--ael-fg); font-size: 14px; }
.ael-panel.ael-on { display: block; }
.ael-panel.ael-in { animation: ael-open 0.18s ease-out; }
@keyframes ael-open { from { opacity: 0; transform: translateY(-4px); } to { opacity: 1; transform: none; } }
.ael-ph { margin: 10px 0 6px; }
.ael-ph b { display: block; font-size: 14px; font-weight: 600; color: var(--ael-fg-strong); }
.ael-ph span { display: block; font-size: 12.5px; color: var(--ael-muted); margin-top: 3px; line-height: 1.45; }
.ael-wait { font-size: 13px; color: var(--ael-muted); padding: 12px 0; line-height: 1.4; }
.ael-ledger { margin: 0; }
.ael-lr { display: flex; align-items: baseline; gap: 14px; padding: 10px 0; border-bottom: 1px solid var(--ael-divider); }
.ael-lr.ael-last { border-bottom: 0; }
.ael-lr .ael-l { flex: 1; min-width: 0; font-size: 14px; color: var(--ael-fg); }
.ael-lr .ael-l .ael-dim { color: var(--ael-muted); font-size: 12px; }
.ael-lr b { font-size: 15px; font-weight: 600; color: var(--ael-fg-strong); font-variant-numeric: tabular-nums; white-space: nowrap; }
.ael-lr b .ael-dim { font-weight: 400; font-size: 12px; color: var(--ael-muted); }
.ael-ledger.ael-two .ael-lr b { text-align: right; }
.ael-lr s { width: 88px; font-size: 12px; color: var(--ael-muted); text-align: right; text-decoration: none; font-variant-numeric: tabular-nums; white-space: nowrap; }
.ael-hero b { color: var(--ael-accent-text); }
.ael-go { display: flex; align-items: center; justify-content: center; gap: 8px; width: 100%; height: 44px; padding: 0 16px; margin: 8px 0 10px; border: 0; border-radius: var(--ael-radius); background: var(--ael-accent); color: var(--ael-accent-ink); font: inherit; font-size: 15px; font-weight: 600; cursor: pointer; white-space: nowrap; }
.ael-go:hover { background: var(--ael-accent-hover); }
.ael-go:disabled { cursor: wait; }
.ael-go .ael-ic { width: 16px; height: 16px; color: var(--ael-accent-ink); }
.ael-go .ael-ic svg { width: 16px; height: 16px; }
.ael-go svg path:last-child { stroke: var(--ael-accent); }
.ael-go.ael-busy::before { content: ""; display: inline-block; width: 13px; height: 13px; border-radius: 50%; border: 2px solid var(--ael-ring); border-top-color: var(--ael-accent-ink); animation: ael-spin 0.8s linear infinite; }
@keyframes ael-spin { to { transform: rotate(360deg); } }
/* the quiet button (Leave early, Stay protected): outlined, so it reads as a button on the amber panel and on the plain row alike, under the filled Lock in and above the plain Details link */
.ael-go.ael-quiet { display: inline-flex; width: auto; height: 40px; margin: 0; padding: 0 14px; border: 1px solid var(--ael-edge); background: transparent; color: var(--ael-fg-strong); font-size: 14px; }
.ael-go.ael-quiet:hover { border-color: var(--ael-edge-hover); background: var(--ael-bg-raise); }
.ael-go.ael-pillgo { display: inline-flex; width: auto; min-height: 44px; height: auto; margin: 0; padding: 9px 20px 9px 14px; border-radius: 999px; font-size: 15px; white-space: normal; text-align: left; }
.ael-offer-acts { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; margin: 12px 0 2px; }
.ael-offer-acts .ael-links { margin-left: auto; font-size: 13.5px; color: var(--ael-muted); white-space: nowrap; }
.ael-offer-acts.ael-tight { margin-top: 6px; }
.ael-offer-acts.ael-tight .ael-fine { margin: 0; }
.ael-tg { display: inline-flex; align-items: center; gap: 3px; min-height: 36px; color: var(--ael-muted); text-decoration: none; font-size: 13.5px; font-weight: 500; padding: 8px 2px; white-space: nowrap; cursor: pointer; background: none; border: 0; font-family: inherit; }
@media (pointer: coarse) { .ael-tg, .gbar .f, .note .x { min-height: 44px; } .mi { min-height: 46px; } }
.ael-tg:hover, .ael-tg[aria-expanded="true"] { color: var(--ael-fg-strong); }
.ael-tgc { display: inline-flex; width: 14px; height: 14px; transition: transform 0.18s ease; }
.ael-tgc svg { width: 14px; height: 14px; display: block; }
.ael-tg[aria-expanded="true"] .ael-tgc { transform: rotate(180deg); }
.ael-details { margin: 10px 0 2px; padding-top: 8px; border-top: 1px solid var(--ael-divider); }
.ael-drows { display: grid; grid-template-columns: max-content 1fr; column-gap: 14px; row-gap: 8px; align-items: baseline; font-size: 13px; line-height: 1.45; margin: 0 0 8px; }
/* a label is small capitals in grey, its value is full size and bright: told apart at a glance, side by side or stacked */
.ael-dl { color: var(--ael-dim); font-size: 10.5px; font-weight: 600; letter-spacing: 0.07em; text-transform: uppercase; white-space: nowrap; }
.ael-dv { color: var(--ael-fg); min-width: 0; overflow-wrap: anywhere; }
.ael-full { padding: 0; min-height: 32px; margin-top: 6px; color: var(--ael-soft); }
.ael-full .ael-tgc { transform: rotate(-90deg); }
.ael-dv b { font-weight: 600; color: var(--ael-fg-strong); }
.ael-dv .ael-dim { color: var(--ael-muted); }
.ael-dv code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; }
.ael-dwide { grid-column: 1 / -1; }
.ael-rgrid { display: flex; flex-direction: column; gap: 5px; font-size: 12.5px; line-height: 1.4; margin: 0 0 6px; }
.ael-rg { display: grid; grid-template-columns: 8.5em 1fr; column-gap: 10px; align-items: baseline; }
.ael-rg > span { color: var(--ael-muted); }
.ael-rg > b { font-weight: 500; color: var(--ael-soft); overflow-wrap: anywhere; }
.ael-shape-row { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; margin: 12px 0 0; }
.ael-shape { display: inline-flex; border: 1px solid var(--ael-edge); border-radius: 10px; padding: 3px; background: var(--ael-bg-deep); gap: 2px; max-width: 100%; }
.ael-shape-b { appearance: none; border: 1px solid transparent; border-radius: 7px; background: transparent; color: var(--ael-muted); font: inherit; font-size: 13px; font-weight: 500; line-height: 1.2; padding: 7px 12px; cursor: pointer; white-space: nowrap; min-height: 34px; text-align: center; }
.ael-shape-b:hover { color: var(--ael-fg-strong); }
.ael-shape-b[aria-pressed="true"] { border-color: var(--ael-accent); background: var(--ael-accent-wash-2); color: var(--ael-fg-strong); font-weight: 600; }
.ael-fine { font-size: 12.5px; color: var(--ael-muted); text-align: left; margin: 0 0 4px; line-height: 1.45; }
/* a rule on a position (stake back, stop loss): the pill beside Lock in, the section it opens, the strip a closed row carries */
.ael-bird { flex: none; width: 15px; height: 15px; display: block; }
.ael-rule { appearance: none; display: inline-flex; flex: none; align-items: center; gap: 6px; min-height: 44px; padding: 0 12px 0 9px; border: 1px solid var(--ael-accent-line); border-radius: 999px; background: transparent; color: var(--ael-fg-strong); font: inherit; font-size: 13.5px; font-weight: 600; white-space: nowrap; cursor: pointer; transition: background 0.12s, border-color 0.12s; }
.ael-rule:hover { background: var(--ael-accent-wash); border-color: var(--ael-accent); }
.ael-rule[aria-expanded="true"], .ael-rule.ael-set { background: var(--ael-accent-wash-2); border-color: var(--ael-accent); }
.ael-rules { margin: 12px 0 4px; padding: 2px 12px 10px; border-radius: var(--ael-radius); background: linear-gradient(var(--ael-accent), var(--ael-accent)) top / 100% 2px no-repeat, var(--ael-bg-deep); font-variant-numeric: tabular-nums; }
.ael-panel > .ael-rules:first-child { margin-top: 12px; }
.ael-rl { padding: 10px 0; border-bottom: 1px solid var(--ael-divider); }
.ael-rt { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px 10px; min-height: 30px; }
.ael-rt b { font-size: 14px; font-weight: 600; color: var(--ael-fg-strong); white-space: nowrap; }
.ael-rn { font-size: 12.5px; color: var(--ael-dim); }
.ael-rd { margin-top: 3px; font-size: 12.5px; color: var(--ael-muted); line-height: 1.45; }
.ael-rd b { font-weight: 600; color: var(--ael-soft); }
.ael-rl.ael-ron .ael-rd, .ael-rl.ael-ron .ael-rd b { color: var(--ael-accent-text); }
.ael-sw { appearance: none; flex: none; position: relative; width: 44px; height: 26px; padding: 0; border: 1px solid var(--ael-border-hover); border-radius: 999px; background: var(--ael-bg-raise); cursor: pointer; transition: background 0.15s, border-color 0.15s; }
.ael-sw i { position: absolute; top: 2px; left: 2px; width: 20px; height: 20px; border-radius: 50%; background: var(--ael-muted); transition: transform 0.15s, background 0.15s; }
.ael-sw[aria-checked="true"] { background: var(--ael-accent); border-color: var(--ael-accent); }
.ael-sw[aria-checked="true"] i { background: var(--ael-accent-ink); transform: translateX(18px); }
.ael-sw:disabled, .ael-chips button:disabled { cursor: default; opacity: 0.45; }
.ael-chips { display: inline-flex; flex: none; gap: 6px; }
.ael-chips button { appearance: none; min-width: 48px; min-height: 30px; padding: 0 10px; border: 1px solid var(--ael-border-hover); border-radius: 999px; background: transparent; color: var(--ael-soft); font: inherit; font-size: 13px; font-weight: 600; font-variant-numeric: tabular-nums; white-space: nowrap; cursor: pointer; }
.ael-chips button:hover:not(:disabled) { border-color: var(--ael-accent-line); color: var(--ael-fg-strong); }
.ael-chips button[aria-pressed="true"] { background: var(--ael-accent); border-color: var(--ael-accent); color: var(--ael-accent-ink); }
.ael-rules .ael-fine { margin: 8px 0 0; font-size: 12px; color: var(--ael-dim); }
.ael-rules .ael-fine.ael-err { color: #ffb4b4; }
.ael-rstrip { appearance: none; display: flex; align-items: center; gap: 7px; width: 100%; min-height: 30px; padding: 5px 12px 5px 11px; border: 0; border-top: 1px solid var(--ael-divider); background: var(--ael-accent-wash); color: var(--ael-accent-text); font: inherit; font-size: 12.5px; font-weight: 600; font-variant-numeric: tabular-nums; text-align: left; cursor: pointer; }
button.ael-rstrip:hover { background: var(--ael-accent-wash-2); }
.ael-rstrip.ael-rend { background: transparent; color: var(--ael-dim); font-weight: 500; cursor: default; }
.ael-rstrip.ael-rend .ael-bird { filter: grayscale(1); opacity: 0.6; }
@media (pointer: coarse) { .ael-chips button { min-height: 36px; min-width: 52px; } .ael-rstrip { min-height: 36px; } }
.ael-fine.ael-err { color: #ffb4b4; }
/* the third-party line that closes every open panel: one small centred line, with room to spare at 375px */
.ael-disclose { font-size: 11px; color: var(--ael-dim); text-align: center; margin: 12px 0 0; line-height: 1.4; letter-spacing: 0.01em; }
.ael-fine.ael-warn { color: var(--ael-accent-text); }
.ael-leave { margin: 12px 0 2px; padding: 10px 12px 8px; border: 1px solid var(--ael-border); border-radius: var(--ael-radius); background: var(--ael-bg-deep); }
.ael-leave-h { display: flex; align-items: baseline; gap: 10px; margin: 0 0 2px; flex-wrap: wrap; }
.ael-leave-h b { font-size: 14px; font-weight: 600; color: var(--ael-fg-strong); }
.ael-leave-h span { font-size: 12.5px; color: var(--ael-muted); }
.ael-leave-acts { display: flex; align-items: center; gap: 8px; margin: 8px 0 8px; }
.ael-leave-acts .ael-go { margin: 0; flex: 1; }
.ael-leave-acts .ael-go.ael-quiet { flex: none; }
.ael-acts { display: flex; align-items: center; gap: 10px; margin: 10px 0 0; }
.ael-acts .ael-go.ael-quiet { flex: none; }
@media (max-width: 640px) {
  .top { gap: 12px; padding-left: 14px; padding-right: 14px; height: 52px; }
  .brand .vmark { height: 19px; }
  .brand .app { font-size: 14px; }
  .brand .app img { height: 16px; }
  .menu-b { width: 36px; height: 36px; }
  /* the tab bar already names the page */
  h1.pg { display: none; }
  .tabs { top: calc(52px + env(safe-area-inset-top)); gap: 0; padding: 8px 14px; }
  .tabs button { flex: 1; padding: 9px 0; border-radius: 8px; font-size: 13.5px; }
  .tabs button[aria-selected="true"] { background: var(--ael-bg-raise); box-shadow: inset 0 0 0 1px var(--ael-edge); }
  .tabs button[aria-selected="true"]::after { display: none; }
  .day-h { top: calc(52px + 53px + var(--gctl, 0px) + env(safe-area-inset-top)); }
  .gctl { top: calc(52px + 53px + env(safe-area-inset-top)); margin: -8px -14px 4px; padding: 8px 14px; }
  /* more leagues than fit scroll sideways, out to the edge of the screen, where a cut chip says there are more */
  .gctl .gbar { margin-right: -14px; padding-right: 14px; }
  .main { padding: 16px 14px 32px; }
  h1 { font-size: 20px; margin-bottom: 12px; }
  /* the balance stays in view while the rows scroll, one line: who, then the figure; the credit lands where the eye already is */
  .bal { position: sticky; top: calc(52px + 53px + env(safe-area-inset-top)); z-index: 2; padding: 9px 12px; gap: 8px 10px; flex-wrap: nowrap; align-items: center; margin-bottom: 14px; box-shadow: 0 10px 18px -12px rgba(0, 0, 0, 0.9); }
  .bal .fig { flex: 1; display: flex; align-items: baseline; white-space: nowrap; font-size: 13px; }
  .bal .fig b { margin-left: auto; }
  .bal b { font-size: 16px; }
  .bal .av, .bal .r { display: none; }
  .bal .delta { margin-left: 6px; padding: 1px 7px; font-size: 12px; }
  .tally { padding: 9px 12px; gap: 8px 10px; flex-wrap: nowrap; align-items: center; margin-bottom: 14px; }
  .tally[aria-expanded="true"] { flex-wrap: wrap; }
  .tally .fig { font-size: 12px; }
  .tally b { font-size: 16px; }
  .pos { padding: 14px 0 12px; }
  .pos-t .name { font-size: 15px; }
  .pos .pays { font-size: 14px; }
  .pos .ael-row { margin-left: 0; }
  .ael-lr s { width: 72px; }
  .ael-offer-acts .ael-go.ael-pillgo { flex: 1; justify-content: center; }
  .ael-drows { grid-template-columns: 1fr; row-gap: 1px; }
  .ael-drows .ael-dl { margin-top: 9px; }
  .ael-drows .ael-dl:first-child { margin-top: 0; }
  .ael-leave-acts { flex-wrap: wrap; }
  .ael-leave-acts .ael-go.ael-quiet { flex: 1; }
  /* the shape: the label on its own line, the three choices in three equal cells across the panel; a nowrap pill row overflowed the panel's edge on older Safari, where the system font runs wider */
  .ael-shape-row { flex-direction: column; align-items: stretch; gap: 6px; }
  .ael-shape { display: grid; grid-auto-flow: column; grid-auto-columns: minmax(0, 1fr); width: 100%; box-sizing: border-box; }
  .ael-shape-b { min-width: 0; padding: 7px 4px; font-size: 12.5px; overflow: hidden; text-overflow: ellipsis; }
  .foot { justify-content: center; text-align: center; gap: 2px 14px; padding: 16px 14px calc(24px + env(safe-area-inset-bottom)); font-size: 12px; }
  .sheet { align-items: flex-end; padding: 0; }
  .sheet-c { max-width: none; max-height: 88vh; border-radius: 16px 16px 0 0; border-bottom: 0; padding: 20px 18px calc(18px + env(safe-area-inset-bottom)); animation: ael-up 0.22s ease-out; }
  .game { padding-left: 12px; }
  /* a tile is the mark, the name and the action on one row, and, without the buy ticket, the two price chips under them */
  .side { flex-wrap: wrap; row-gap: 8px; column-gap: 10px; }
  .side .sn { flex: 1; min-width: 0; }
  .side .buy, .side .have { order: 3; flex: none; margin-left: auto; }
  .side .px { order: 4; flex-basis: 100%; flex-wrap: wrap; }
  .connect { margin-top: 14px; padding: 22px 18px 16px; }
  .toast { max-width: calc(100% - 28px); border-radius: 14px; bottom: calc(24px + env(safe-area-inset-bottom)); padding: 10px 14px; font-size: 13.5px; }
  .toast .tt { white-space: normal; text-align: left; line-height: 1.35; }
}
@media (max-width: 400px) {
  .ael-fact { white-space: normal; line-height: 1.3; }
  .tally .vs { display: none; }
  .pos-t .evt { white-space: normal; overflow: visible; text-overflow: clip; line-height: 1.3; }
  .ael-line { gap: 10px; padding: 8px 10px 8px 7px; }
  .ael-tag { padding: 4px 9px 4px 7px; font-size: 12px; gap: 5px; }
  .ael-line-off .ael-tag, .ael-line-wait .ael-tag { padding: 4px 9px; }
  .pos-t .name { font-size: 14.5px; }
  .pos .pays { font-size: 13.5px; }
  .ael-lr s { width: 64px; }
}
@media (max-width: 340px) {
  .brand .app { display: none; }
}
`;

const JS = String.raw`
(() => {
  const CFG = window.AEL_CFG || {};
  const VN = CFG.venueName || "STX";
  const POLL_POS_MS = 15000, REQUOTE_MS = 60000, REQUOTE_LIVE_MS = 5000, POLL_ACCT_MS = 30000, POLL_GAMES_LIVE_MS = 30000;
  const TIER_ORDER = ["wide", "balanced", "tight"];
  const TIER_WORDS = { wide: "Max upside", balanced: "Balanced", tight: "Max floor" };
  const SHIELD = '<span class="ael-ic"><svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2.5 4.5 5.6v6.2c0 4.6 3.1 8.6 7.5 9.7 4.4-1.1 7.5-5.1 7.5-9.7V5.6L12 2.5z"/><path d="m8.8 12.2 2.1 2.1 4.3-4.6" fill="none" stroke="#000" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></span>';
  const CHEV = '<span class="ael-chev"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m4 6 4 4 4-4"/></svg></span>';
  const TGC = '<span class="ael-tgc"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m4 6 4 4 4-4"/></svg></span>';
  const OUT = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 3H3v10h10v-3M9 3h4v4M13 3 7 9"/></svg>';
  const CLOCK = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><circle cx="8" cy="8" r="6.2"/><path d="M8 4.5V8l2.4 1.6"/></svg>';
  const INFO = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><circle cx="8" cy="8" r="6.4"/><path d="M8 7.2v4"/><path d="M8 4.9v.2"/></svg>';
  const TICK = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m3.5 8.5 3 3 6-7"/></svg>';
  const LAYERS = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" aria-hidden="true"><path d="M8 2.5 14 5.5 8 8.5 2 5.5z"/><path d="m2 8.5 6 3 6-3"/><path d="m2 11.5 6 3 6-3"/></svg>';
  const WARN = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 2.5 1.8 13.5h12.4z"/><path d="M8 6.5v3.2M8 11.6v.2"/></svg>';
  const CHECK = '<svg viewBox="0 0 24 24" fill="none" stroke="#1a1200" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>';
  const DISCLOSE = '<div class="ael-disclose">Lock in by Atticus, a third party; not a product of ' + VN + '.</div>';
  const BIRD = '<img class="ael-bird" src="/app/bird.png" alt="">';
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  const usd = (c) => (c < 0 ? "-" : "") + "$" + (Math.abs(c) / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const signed = (c) => (c >= 0 ? "+" : "-") + "$" + (Math.abs(c) / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const cents = (c) => c + "\u00a2";
  const TZ = "America/New_York";
  const fmtAt = (iso) => { const d = new Date(iso); if (isNaN(d)) return ""; return d.toLocaleString("en-US", { weekday: "short", hour: "numeric", minute: "2-digit", timeZone: TZ }).replace(",", "") + " ET"; };
  const fmtClock = (iso) => { const d = new Date(iso); if (isNaN(d)) return ""; return d.toLocaleString("en-US", { hour: "numeric", minute: "2-digit", timeZone: TZ }); };
  const fmtDay = (iso) => { const d = new Date(iso); if (isNaN(d)) return ""; return d.toLocaleString("en-US", { month: "short", day: "numeric", timeZone: TZ }); };
  const dayKey = (iso) => { const d = new Date(iso); if (isNaN(d)) return ""; return d.toLocaleDateString("en-CA", { timeZone: TZ }); };
  const dayLabel = (key) => {
    const today = dayKey(new Date().toISOString());
    const tomorrow = dayKey(new Date(Date.now() + 86400000).toISOString());
    if (key === today) return ["Today", ""];
    if (key === tomorrow) return ["Tomorrow", ""];
    const d = new Date(key + "T12:00:00-05:00");
    return [d.toLocaleDateString("en-US", { weekday: "long", timeZone: TZ }), d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: TZ })];
  };
  const ago = (ms) => { const s = Math.max(0, Math.round((Date.now() - ms) / 1000)); if (s < 8) return "just now"; if (s < 60) return s + "s ago"; const m = Math.round(s / 60); if (m < 60) return m + " min ago"; return fmtClock(new Date(ms).toISOString()); };
  const nickOf = (side) => { const w = String(side || "").trim().split(/\s+/); return w.length ? w[w.length - 1] : "Your side"; };
  const minsTo = (iso) => Math.round((Date.parse(iso) - Date.now()) / 60000);
  const initials = (name) => { const w = String(name || "").replace(/[^A-Za-z0-9 ]/g, "").trim().split(/\s+/).filter(Boolean); if (!w.length) return "?"; if (w.length === 1) return w[0].slice(0, 3).toUpperCase(); return w.map((x) => x[0]).join("").slice(0, 3).toUpperCase(); };
  const hue = (name) => { let h = 0; for (const ch of String(name || "")) h = (h * 31 + ch.charCodeAt(0)) % 360; return h; };
  const markHtml = (name, cls) => '<span class="mark' + (cls ? " " + cls : "") + '" style="background:hsl(' + hue(name) + ' 38% 32%)">' + esc(initials(name)) + "</span>";
  const PARLAY_MARK = '<span class="mark parlay">' + LAYERS + "</span>";
  /** the other club, from the venue's "Away at Home" title and our side: "at Home" or "vs Away" */
  const opponentWords = (side, event) => {
    const e = String(event || ""), s = String(side || "");
    if (!e || !s) return e;
    const at = e.indexOf(" at ");
    if (at < 0) return e;
    const away = e.slice(0, at).trim(), home = e.slice(at + 4).trim();
    if (away === s || away.endsWith(s) || s.endsWith(away)) return "at " + home;
    if (home === s || home.endsWith(s) || s.endsWith(home)) return "vs " + away;
    return e;
  };
  const api = async (path, method, body) => {
    try {
      const r = await fetch(path, { method: method || "GET", credentials: "same-origin", cache: "no-store", headers: Object.assign({ accept: "application/json", "x-member-app": "1" }, body !== undefined ? { "content-type": "application/json" } : {}), body: body !== undefined ? JSON.stringify(body) : undefined });
      let json = null; try { json = await r.json(); } catch (e) { json = null; }
      // an order whose cancel the venue did not confirm: the words stay on Portfolio until dismissed
      if (json && typeof json.leftOpen === "string" && json.leftOpen) { S.leftOpen = json.leftOpen; paintNotes(); }
      return { ok: true, status: r.status, json };
    } catch (e) { return { ok: false, status: 0, json: null, error: String(e) }; }
  };
  const words = (p, fallback) => (p && (p.message || p.error)) || fallback;
  const refusalWords = (p) => {
    const code = p && (p.code || p.error);
    switch (code) {
      case "member_not_connected": return ["Not connected", "Connect your " + VN + " account first."];
      case "member_scope": return ["Reconnect " + VN, words(p, "Your connection does not allow orders.")];
      case "member_terms": return [VN + " terms", words(p, VN + " needs you to accept its terms first.")];
      case "member_ip": return ["Not sent", VN + " refused the order from our server's address; our allow-list on " + VN + " isn't set yet. Nothing was locked. We're on it."];
      case "not_held": return ["Unavailable", "This position is not in your " + VN + " account any more."];
      case "size": case "too_small": return ["Unavailable", words(p, "The position is too small to lock in.")];
      case "no_bids": case "no_offers": return ["No bids", "No one is bidding for this side on " + VN + " right now."];
      case "market_too_close_to_start": return ["Too close", "This game starts too soon; locks close " + (S.cutoff || 45) + " minutes before the start."];
      case "market_not_active": return S.inPlay ? ["Final", words(p, "This game is over.")] : ["In play", "The game has started; the lock is pre-game only."];
      case "market_suspended": return ["Paused", words(p, VN + " has paused this market for the moment; try again in a few seconds.")];
      case "not_offered": return ["Not listed", "This game isn't listed for Lock in."];
      case "not_filled": return p.leftOpen ? ["Check " + VN, VN + " filled none of it. " + p.leftOpen] : ["Not locked", VN + " filled none of it; nothing changed. Try again."];
      case "already_on_record": return ["Locked in", "This market is already locked."];
      case "lock_in_flight": return ["One moment", "This position is being locked right now."];
      case "venue_unreachable": return ["Unavailable", VN + " could not be reached."];
      case "combo_quotes_unavailable": return ["Not yet", VN + " isn't running combos here yet."];
      case "combo_idle": return ["Lock in", "Tap for " + VN + "'s price."];
      case "combo_waiting": return ["Waiting", words(p, "No firm on " + VN + " has priced this ticket yet.")];
      case "combo_unavailable": return ["Unavailable", words(p, VN + " is not pricing this ticket right now.")];
      case "price_moved": return ["Price moved", p && p.cashCents ? VN + "'s price is now " + usd(p.cashCents) + ". Tap again to lock at that." : VN + "'s price moved; nothing was locked. Tap again to lock at the new one."];
      case "combo_not_booked": case "combo_busy": case "combo_maker_refused": case "combo_unknown": case "insufficient_balance": return ["Not locked", words(p, VN + " did not take the order; nothing was locked.")];
      case "combo_missed": return ["Missed", "A leg missed; the ticket has settled its way."];
      case "combo_settling": return ["All hit", "Every leg hit; " + VN + " is settling it."];
      case "quote_lapsed": return ["Price lapsed", VN + "'s price lapsed before the tap reached it; nothing was locked."];
      case "combo_no_buyback": return ["Stays to settlement", "A combo lock has nothing to buy back from."];
      case "terms_not_accepted": return ["Terms", p && p.terms ? "Read and accept the terms at the top of this page to lock in." : words(p, "Lock in is not open right now: the terms are being updated.")];
      case "venue_refused": return ["Unavailable", words(p, VN + " refused the order.")];
      default: return ["Unavailable", words(p, "Lock in isn't available on this position right now.")];
    }
  };
  const reasonWords = (p) => {
    switch (p.reason) {
      case "parlay": return ["Parlay", "Rides to settlement on " + VN + ".", "parlay"];
      case "league_not_covered": return ["Not covered", "This league isn't covered yet.", ""];
      case "market_not_covered": return ["Not covered", "Only game-winner positions can be locked in.", ""];
      case "no_protectable_market": return ["Not listed", "This game isn't listed for Lock in.", ""];
      case "market_unknown": return ["Unavailable", VN + " didn't describe this market.", ""];
      case "market_lookup_failed": return ["Unavailable", VN + " didn't describe this market just now.", ""];
      default: return ["Unavailable", "Lock in isn't available on this position.", ""];
    }
  };

  const S = { tab: "portfolio", screen: "", member: null, account: null, acctAt: 0, positions: [], posAt: 0, posErr: null, cutoff: 45, inPlay: false, games: null, gamesErr: null, gLeague: "all", gAll: false, history: null, st: new Map(), flash: null, flashOk: null, flashOkUntil: 0, flashErr: null, pulse: 0, delta: null, connecting: false, terms: null, termsBusy: false, termsErr: null, leftOpen: null, cover: null };
  const main = document.getElementById("main");
  const tabs = document.getElementById("tabs");
  const toastEl = document.getElementById("toast");
  // every row opens on Max upside; a shape picked on one row carries to the rows opened after it this visit, and no further (a remembered Max floor had been greeting members as the default)
  let pickedTier = "wide";
  const rememberTier = (t) => { pickedTier = t; };
  const stateOf = (ticker) => { let st = S.st.get(ticker); if (!st) { st = { open: false, tier: pickedTier, quote: null, quoteAt: 0, details: false, lock: null, rcpt: null, leave: false, leaveQ: null, busy: null, err: null, justNow: false, ms: 0, cashAfter: null }; S.st.set(ticker, st); } return st; };
  const standalone = () => (window.matchMedia && window.matchMedia("(display-mode: standalone)").matches) || window.navigator.standalone === true;
  const phone = () => window.matchMedia && window.matchMedia("(max-width: 640px)").matches;

  // ---- keyed painting: patch what changed, keep the rest ----
  // compared against the last string written, not the browser's own serialisation of it (which
  // differs: entities, attribute order), so an unchanged row is never touched
  const setHtml = (el, html) => { if (el && el.__h !== html) { el.innerHTML = html; el.__h = html; return true; } return false; };
  /** reconcile a container's children with a list: one child per key, in order; new children are made, stale ones removed, kept ones patched in place */
  const syncList = (container, items, keyOf, cls, patch) => {
    if (!container) return;
    const have = new Map();
    for (const el of Array.from(container.children)) have.set(el.getAttribute("data-k"), el);
    let i = 0;
    for (const it of items) {
      const k = keyOf(it);
      let el = have.get(k);
      if (!el) { el = document.createElement("div"); el.className = cls; el.setAttribute("data-k", k); }
      have.delete(k);
      patch(el, it);
      if (container.children[i] !== el) container.insertBefore(el, container.children[i] || null);
      i++;
    }
    have.forEach((el) => el.remove());
  };
  let toastT = 0;
  const toast = (html, quiet) => {
    if (!toastEl) return;
    toastEl.classList.toggle("quiet", !!quiet);
    toastEl.innerHTML = '<span class="tk" aria-hidden="true"></span><span class="tt">' + html + "</span>"; toastEl.hidden = false;
    requestAnimationFrame(() => toastEl.classList.add("on"));
    clearTimeout(toastT);
    toastT = setTimeout(() => { toastEl.classList.remove("on"); setTimeout(() => { toastEl.hidden = true; }, 250); }, 3600);
  };

  // ---- the connect screen ----
  const connectHtml = (why) => {
    const m = S.member || {};
    const reason = m.reason === "grant_revoked" ? "Your " + VN + " connection was revoked. Connect again when you are ready." : m.reason === "account_pending" ? "Your " + VN + " account is still pending on their side; connect again once it is open." : m.reason === "refresh_failed" ? "Your " + VN + " connection lapsed. Connect again to continue." : "";
    return '<div class="connect"><h2>Lock in your ' + esc(VN) + ' positions</h2>' +
      "<p>Take cash out of a position you hold on " + esc(VN) + ". Keep it, win or lose.</p>" +
      (CFG.demo ? '<p class="demo-l"><b>Demo.</b> ' + esc(VN) + " paper money, not real money.</p>" : "") +
      (why ? '<div class="denied">' + WARN + "<div><b>" + esc(VN) + " didn't connect</b>" + esc(why) + " Nothing is connected; your account is untouched.</div></div>" : "") +
      (reason ? '<div class="ael-fine" style="margin-bottom:12px;text-align:left">' + esc(reason) + "</div>" : "") +
      '<button type="button" class="ael-go" id="connect">' + SHIELD + "Connect " + esc(VN) + " account</button>" +
      '<div class="ael-fine">You sign in on ' + esc(VN) + "'s own page. This page never sees your login. " + '<button type="button" class="lnk" id="connect-how">How it works</button></div>' + DISCLOSE + "</div>";
  };
  const connectingHtml = (done) => '<div class="connect connecting">' + (done ? '<div class="ok">' + CHECK + "</div><h2>" + esc(VN) + " connected</h2><p>Reading your positions…</p>" : '<div class="spin"></div><h2>Connecting your ' + esc(VN) + " account…</h2><p>One moment.</p>") + "</div>";
  const connect = async () => {
    const b = document.getElementById("connect") || document.getElementById("reconnect");
    if (b) { b.disabled = true; b.classList.add("ael-busy"); b.textContent = "Opening " + VN + "…"; }
    const r = await api("/api/shadow/member/connect");
    if (r.ok && r.json && r.json.ok && r.json.url) { location.href = r.json.url; return; }
    S.screen = ""; S.flashErr = r.status === 404 ? "This service is not set up for " + VN + " accounts." : words(r.json, "The service could not start the connection.");
    render();
  };
  const disconnect = async () => {
    const r = await api("/api/shadow/member/disconnect", "POST", {});
    if (r.ok && r.json && r.json.member) S.member = r.json.member;
    S.positions = []; S.account = null; S.games = null; S.history = null; S.buys = null; S.st.clear(); S.posAt = 0;
    render();
  };

  // ---- quotes and the slip ----
  const quoteFor = async (p, force) => {
    const st = stateOf(p.ticker);
    // a combo's price is the venue's firms' answer to a request the service keeps open: an open row reads it every few seconds
    // (the read costs the venue nothing), a closed one once a minute; a new request is asked for on the first look, an open row and a tap
    const every = p.combo ? (st.open ? REQUOTE_LIVE_MS : REQUOTE_MS) : isLive(p) && st.quote && st.quote.ok ? REQUOTE_LIVE_MS : REQUOTE_MS;
    if (!force && st.quote && Date.now() - st.quoteAt < every) return;
    if (st.closedNow && Date.now() - st.closedNow.at < 8000) return;
    if (st.quoting) return;
    st.quoting = true;
    const ask = p.combo && (force || st.open || !st.asked);
    st.asked = true;
    const r = await api("/api/shadow/quote?ticker=" + encodeURIComponent(p.ticker) + "&contracts=" + p.contracts + (p.entryCents != null ? "&entry=" + p.entryCents : "") + "&venue=stx" + (ask ? "&ask=1" : ""));
    st.quoting = false;
    if (st.busy) return;
    st.quoteAt = Date.now();
    st.quote = r.ok ? (r.json || { ok: false, code: "unavailable" }) : { ok: false, code: "venue_unreachable" };
    if (st.quote.ok && !(st.quote.quote.tiers && st.quote.quote.tiers[st.tier])) st.tier = st.quote.quote.tier;
    paintRow(p);
  };
  const tierOf = (st) => { const q = st.quote && st.quote.quote; if (!q) return null; return (q.tiers && q.tiers[st.tier]) || q; };
  const outcomes = (t) => ({ floor: t.floorTotalCents, cap: t.capTotalCents, cash: t.cashNowCents != null ? t.cashNowCents : t.creditCents || 0 });
  // whole cents and whole hundredths of a contract only: nothing here multiplies a decimal by a decimal
  const hundredths = (contracts) => Math.round(contracts * 100);
  // the size the shape asks for is the server's own figure (the share rounded down, at least one); the same rule here when a quote carries none
  const wantOf = (st, contracts, t) => { if (t && t.wantContracts != null) return t.wantContracts; const h = hundredths(contracts) * (TIER_ORDER.indexOf(st.tier) + 2) * 20; return Math.max(1, (h - h % 10000) / 10000); };
  // a combo's two ends are the ticket's, not a club's: every leg in, or one out
  const slipRows = (nick, o, n, sale, combo) => {
    return '<div class="ael-ledger">' +
      '<div class="ael-lr"><span class="ael-l">' + (combo ? "All legs hit" : esc(nick) + " win") + '</span><b>' + usd(o.cap) + '</b><s>of ' + usd(hundredths(n)) + '</s></div>' +
      '<div class="ael-lr ael-hero"><span class="ael-l">' + (combo ? "A leg misses" : esc(nick) + " lose") + '</span><b>' + usd(o.floor) + '</b><s>instead of $0</s></div>' +
      '<div class="ael-lr ael-last"><span class="ael-l">In your ' + esc(VN) + ' balance</span><b>' + signed(o.cash) + '</b><s></s></div>' +
      "</div>";
  };
  // a combo locked whole has one figure, win or lose; beside it, what riding the ticket pays
  // under them, what the ticket cost, so the three figures a holder weighs are in one place
  const wholeRows = (o, n, paid) => '<div class="ael-ledger ael-two">' +
    '<div class="ael-lr ael-hero"><span class="ael-l">Win or lose, yours to keep</span><b>' + usd(o.cash) + '</b></div>' +
    '<div class="ael-lr' + (paid != null ? "" : " ael-last") + '"><span class="ael-l">Without the lock</span><b>$0 or ' + usd(hundredths(n)) + '</b></div>' +
    (paid != null ? '<div class="ael-lr ael-last"><span class="ael-l">You paid</span><b>' + usd(paid) + "</b></div>" : "") +
    "</div>";
  const isWhole = (p, t) => !!(p.combo && t && t.keptContracts === 0);
  const shapeHtml = (st) => {
    const q = st.quote.quote;
    const tiers = TIER_ORDER.filter((k) => q.tiers && q.tiers[k]);
    if (tiers.length < 2) return "";
    return '<div class="ael-shape-row"><div class="ael-shape" role="group" aria-label="Shape">' + tiers.map((k) => '<button type="button" class="ael-shape-b" data-tier="' + k + '" aria-pressed="' + (st.tier === k) + '">' + TIER_WORDS[k] + "</button>").join("") + "</div></div>";
  };
  const rulesGrid = (p, t) => {
    const tails = (t && t.tails) || (p && p.tails) || [];
    if (!tails.length) return "";
    return '<div class="ael-rgrid">' + tails.map((t) => '<div class="ael-rg"><span>' + esc(t.branch === "tie" ? "tie" : t.branch === "postponed" ? "postponement" : t.branch === "abandoned" ? "called off" : t.branch === "corrected" ? "corrected result" : t.branch) + "</span><b>" + esc(t.text) + "</b></div>").join("") + "</div>";
  };
  const termsWords = (p) => {
    const r = p && p.rules; const first = r && (r.tie || r.postponed);
    return first && first.asOf ? VN + " rules read " + esc(first.asOf) + " · the sentences under Rules; checked again at settlement" : VN + "'s own rules for the riding contracts; checked again at settlement";
  };
  const saleWords = (ms) => {
    if (!ms) return "";
    const order = ms.orderId ? " · " + VN + " order <code>" + esc(String(ms.orderId).slice(0, 8)) + "…</code>" : "";
    return "<b>Locked " + ms.soldContracts + " of " + (ms.soldContracts + ms.keptContracts) + " at " + cents(ms.avgPriceCents) + "</b>" + order + " · " + (ms.keptContracts > 0 ? ms.keptContracts + " still riding" : "nothing riding") + (ms.feeCents ? ' <span class="ael-dim">· ' + VN + " fee " + usd(ms.feeCents) + "</span>" : "");
  };
  // Details is the row's own figures, three or four short lines. How the lock works on this position, the rules for a tie or a
  // game called off and the terms are kept in full one tap further (fullHtml), so the panel stays short and nothing is left out.
  const detailsHtml = (p, st, locked, src0, when) => {
    const src = locked ? (src0 || st.rcpt || st.lock || p.lock || {}) : st.quote;
    let rows = positionRows(p);
    if (!locked) {
      const t = tierOf(st);
      rows += '<div class="ael-dl">Lock</div><div class="ael-dv"><b>' + t.soldContracts + " of " + p.contracts + "</b> at about " + cents(t.avgPriceCents) + (typeof t.sharePercent === "number" ? " · locks " + t.sharePercent + "% of your position" : "") + "</div>";
    } else {
      const ms = src.memberSale;
      if (ms) rows += '<div class="ael-dl">Locked</div><div class="ael-dv"><b>' + ms.soldContracts + " of " + (ms.soldContracts + ms.keptContracts) + "</b> at " + cents(ms.avgPriceCents) + (when ? " · " + when : "") + "</div>";
      else if (when) rows += '<div class="ael-dl">Locked</div><div class="ael-dv">' + when + "</div>";
      // a lock a rule placed: which rule, and the price it was set at (the receipt carries it on its lock)
      const mr = src.memberRule || (src.lock && src.lock.memberRule);
      if (mr) rows += '<div class="ael-dl">Rule</div><div class="ael-dv"><b>' + ruleTag(mr.kind) + "</b> · set at " + (mr.atCashCents != null ? usd(mr.atCashCents) + " for the ticket" : cents(mr.atCents)) + "</div>";
      // on Portfolio the panel's own third line says what landed in the balance; a History row has no panel above it
      if (ms && src0) rows += '<div class="ael-dl">Cash</div><div class="ael-dv"><b>' + usd(ms.cashNowCents) + "</b> in your " + esc(VN) + ' balance <span class="ael-dim">· ' + esc(ms.status || "filled") + "</span></div>";
      if (src.memberBuyBack) rows += '<div class="ael-dl">Bought back</div><div class="ael-dv"><b>' + src.memberBuyBack.boughtContracts + " at " + cents(src.memberBuyBack.avgPriceCents) + "</b> · cost " + usd(src.memberBuyBack.costCents) + "</div>";
      if (src.venueSettlement) rows += '<div class="ael-dl">' + esc(VN) + ' settled</div><div class="ael-dv"><b>' + esc(src.venueSettlement.result || "") + "</b>" + (src.venueSettlement.payoutCents != null ? " · " + usd(src.venueSettlement.payoutCents) + " on the riding contracts" : "") + "</div>";
    }
    rows += '<div class="ael-dwide"><button type="button" class="ael-tg ael-full" data-full="' + (locked ? "locked" : "offer") + '">' + (locked ? "The order and " : "How it works and ") + esc(VN) + " rules" + TGC + "</button></div>";
    return '<div class="ael-details"><div class="ael-drows">' + rows + "</div></div>";
  };
  // one lock in full, for the sheet: how it works on this position (or the order as it filled), the rules, the terms.
  // The other venues' prices (compared) stay in the record, not on the page: the position is here and the lock fills here.
  const fullHtml = (p, st, locked, src0) => {
    const q = st.quote;
    const src = locked ? (src0 || st.rcpt || st.lock || p.lock || {}) : (q || {});
    const t = locked ? null : tierOf(st);
    let h = '<h2 id="full-h">This lock, in full</h2>';
    if (t) {
      const o = outcomes(t);
      h += "<h3>How it works</h3>" + (isWhole(p, t)
        ? "<p>The lock takes cash out of the whole ticket at " + esc(VN) + "'s cash out price, the best its firms are naming for it; " + usd(o.cash) + " lands in your " + esc(VN) + " balance when the lock fills. Nothing rides after that.</p><p>Win or lose, the " + usd(o.cash) + " is yours. You never get less than the price shown: if it has moved under it, nothing locks and the row shows the new price. There is no fee of ours; " + esc(VN) + "'s own fee on the order comes off the cash.</p>"
        : "<p>The lock takes " + t.soldContracts + " of your " + p.contracts + " contracts " + (p.combo ? "at " + esc(VN) + "'s cash out price, the best its firms are naming for this ticket; " : "on " + esc(VN) + "'s book now, at the best prices there; ") + usd(o.cash) + " lands in your " + esc(VN) + " balance when the lock fills. The other " + t.keptContracts + " ride to the game as they always did.</p><p>Lose, and you keep the " + usd(o.cash) + ". Win, and each contract you keep pays $1 on top: " + usd(o.cap) + " all in. No one else is on the other side, nothing is hedged for you, and there is no fee.</p>") +
        (p.startsIso && !q.live ? "<h3>When</h3><p>" + windowWords(p) + ".</p>" : "") +
        (q.live ? "<h3>During the game</h3>" + (p.combo ? "<p>A leg is on, so the price moves. You never get less than the price shown; if it has moved under it, nothing locks and the row shows the new price." : "<p>The game is on, so the price moves. You never get less than the price shown; if the price moves away first, fewer or none lock and the row says so.") + (Number(q.inPlayDelaySec) > 0 ? " " + esc(VN) + " holds in-play orders " + Number(q.inPlayDelaySec) + "s before they can match." : "") + "</p>" : "");
    }
    const ms = locked ? src.memberSale : null;
    if (ms) h += "<h3>The order</h3><p>" + saleWords(ms) + "</p>" + (ms.keptContracts > 0 ? "<h3>Still riding</h3><p>" + ms.keptContracts + " contracts. Each pays $1 if it wins (" + usd(ms.capTotalCents - ms.floorTotalCents) + " in all), $0 if it loses, as they always did.</p>" : "<h3>Still riding</h3><p>Nothing. The cash is yours whatever the legs do.</p>");
    const bb = locked ? src.memberBuyBack : null;
    if (bb) h += "<h3>Bought back</h3><p>" + bb.boughtContracts + " at " + cents(bb.avgPriceCents) + " · cost " + usd(bb.costCents) + (bb.orderId ? " · " + esc(VN) + " order <code>" + esc(String(bb.orderId).slice(0, 8)) + "…</code>" : "") + "</p>";
    // a combo settles under the venue's own combo rules, one sentence; a single has the league's sentences for a tie, a postponement, a game called off, a corrected result
    const comboRec = p.combo || !!(ms && ms.combo);
    const rules = comboRec ? "<p>" + esc((src && src.comboNote) || (ms && ms.keptContracts === 0 ? "Nothing rides after this lock: the cash is yours whatever the legs do." : VN + " settles the riding contracts by its own combo rules: a voided leg drops out and the ticket re-prices. The contracts you locked stay locked.")) + "</p>" : rulesGrid(src, t);
    if (rules) h += "<h3>" + esc(VN) + " rules</h3>" + rules;
    h += "<h3>Terms</h3><p>" + termsWords(src) + "</p>";
    return h + '<div class="links"><button type="button" class="lnk" data-how="1">How Lock in works</button><a href="/app/privacy">Privacy</a>' + (CFG.recordUrl ? '<a href="' + esc(CFG.recordUrl) + '" rel="noopener">Public record</a>' : "") + "</div>";
  };

  // ---- leaving early: the buy-back ----
  const leaveHtml = (p, st) => {
    const q = st.leaveQ;
    if (!q) return '<div class="ael-leave"><div class="ael-wait">Pricing the buy-back from ' + esc(VN) + "'s offers…</div></div>";
    if (!(q.ok && q.unwind && q.unwind.buyBack)) { const w = refusalWords(q); return '<div class="ael-leave"><div class="ael-ph"><b>' + esc(w[0] === "Unavailable" ? "Can't leave right now" : w[0]) + "</b><span>" + esc(w[1]) + '</span></div><div class="ael-leave-acts"><button type="button" class="ael-go ael-quiet" data-act="stay">Keep the lock</button></div></div>'; }
    const u = q.unwind, bb = u.buyBack;
    const net = u.closeNetCents;
    return '<div class="ael-leave"><div class="ael-leave-h"><b>Buy back ' + bb.contracts + " at " + cents(bb.avgPriceCents) + "</b><span>costs " + usd(bb.costCents) + (bb.contracts < bb.wantContracts ? " · only " + bb.contracts + " of " + bb.wantContracts + " offered" : "") + "</span></div>" +
      // no note column in this narrower box: a fixed-width note ("in your balance") ran past the box's edge on a phone
      '<div class="ael-ledger"><div class="ael-lr"><span class="ael-l">Locked for</span><b>' + usd(u.cashNowCents) + '</b></div><div class="ael-lr ael-hero"><span class="ael-l">Net to your ' + esc(VN) + ' balance</span><b>' + signed(net) + '</b></div><div class="ael-lr ael-last"><span class="ael-l">Staying</span><b>' + usd(u.stayFloorCents) + " or " + usd(u.stayCapCents) + "</b></div></div>" +
      '<div class="ael-leave-acts"><button type="button" class="ael-go" data-act="leave">' + (st.busy === "leave" ? BUSYW : "Buy back " + bb.contracts + " at " + cents(bb.avgPriceCents)) + '</button><button type="button" class="ael-go ael-quiet" data-act="stay">Stay locked in</button></div>' +
      '<div class="ael-fine">Whole again, without the lock · the net above is the round trip' + (q.lastIso ? " · until " + esc(fmtAt(q.lastIso)) : isLive(p) ? " · live price, never more than shown" : "") + "</div></div>";
  };

  // ---- one position's line and panel ----
  const inertLine = (kind, tone) => kind === "wait" || (kind === "off" && tone !== "parlay" && tone !== "hist");
  const lineHtml = (kind, tag, fact, open, tone) => '<button type="button" class="ael-line ael-line-' + kind + (open ? " ael-open" : "") + (tone ? " t-" + tone : "") + '"' + (inertLine(kind, tone) ? ' tabindex="-1"' : "") + '><span class="ael-tag">' + (kind === "on" || kind === "offer" ? SHIELD : "") + "<b>" + tag + "</b></span><span class=\"ael-fact\">" + fact + "</span>" + (inertLine(kind, tone) ? "" : CHEV) + "</button>";
  // the game is on and the service locks in play: the row quotes every few seconds and says so
  // a combo's next decision is its next open leg: live when a leg is on now, "starts" at the next unplayed leg's tip-off
  // (a leg final from last night does not make the ticket live or started); a single is its game
  const comboLegs = (p) => (p.legs && p.legs.length ? p.legs : null);
  const nextStartOf = (p) => { const legs = comboLegs(p); if (!legs) return p.startsIso; const open = legs.filter((l) => (l.state === "pending" || l.state === "live") && l.startsIso).map((l) => l.startsIso).sort(); return open[0] || p.startsIso; };
  // what the ticket is worth now against what it cost: the venue's top bid on every contract (the last trade on a combo, which has no bids)
  const worthOf = (p) => { const px = p.bidCents != null ? p.bidCents : p.lastCents; if (px == null || !p.contracts || p.costCents == null) return null; const h = hundredths(p.contracts) * px; const worth = (h - h % 100) / 100; return { worth, px, bid: p.bidCents != null, since: worth - p.costCents }; };
  const sinceWords = (c) => (c > 0 ? "up " : "down ") + usd(Math.abs(c));
  const isLive = (p) => { if (!S.inPlay || !p.ticker) return false; const legs = comboLegs(p); if (legs) return legs.some((l) => l.state === "live"); return !!(p.startsIso && Date.parse(p.startsIso) <= Date.now()); };
  const timing = (p) => {
    if (!p.startsIso || S.inPlay) return null;
    const m = minsTo(p.startsIso);
    if (m <= 0) return ["In play", "The game has started; the lock is pre-game only.", "live"];
    if (m < (S.cutoff || 45)) return ["Too close", "Starts in " + m + " min; locks close " + (S.cutoff || 45) + " minutes before the start.", "close"];
    return null;
  };
  const legsHtml = (p) => {
    const legs = p.legs || [];
    if (!legs.length) return "";
    const word = { live: "Live", won: "Hit", lost: "Missed", void: "Void" };
    return '<div class="legs-h">' + legs.length + " legs</div><div class=\"legs\">" + legs.map((l) => {
      const done = l.state === "won" || l.state === "lost" || l.state === "void";
      const sub = (l.event ? esc(opponentWords(l.side, l.event)) : "") + (done ? (l.event ? " · " : "") + "Final" : l.startsIso ? (l.event ? " · " : "") + esc(fmtAt(l.startsIso)) : "");
      const right = l.state === "pending" ? (l.priceCents != null ? '<span class="lp">' + cents(l.priceCents) + "</span>" : "")
        : '<span class="ls ' + esc(l.state) + '">' + word[l.state] + (l.state === "live" && l.priceCents != null ? ' <span class="lp">' + cents(l.priceCents) + "</span>" : "") + "</span>";
      return '<div class="leg"><span class="ld ' + esc(l.state) + '"></span><span class="ln">' + esc(l.side) + (sub ? "<small>" + sub + "</small>" : "") + "</span>" + right + "</div>";
    }).join("") + "</div>";
  };
  // ---- a rule on a position: stake back, a stop loss (set once; the service places the order when the price is reached) ----
  const rst = (st) => st.rl || (st.rl = { err: null });
  const ruleOn = (p) => (p.rule && p.rule.state === "watching" ? p.rule : null);
  const ruleTag = (k) => (k === "stake_back" || k === "back" ? "Stake back" : "Stop loss");
  // what a closed row says of its rule: the prices it waits for, or, for a day, that it ended on its own
  // a rule in a few words: a single pick's prices; on a combo, the last pick and the cash for the whole ticket
  const ruleBits = (r, brief) => { const bits = []; if (r.back) bits.push(r.combo ? (brief ? "Stake back" : "Stake back at the last pick") : "Stake back " + cents(r.back.atCents)); if (r.stop) bits.push("Stop " + (r.combo ? usd(r.stop.cashCents) : cents(r.stop.atCents))); return bits.join(" · "); };
  const RULE_END = { not_filled: "no fill", balance: "balance short", over_cap: "over the buy limit", stop_met: "already at the stop" };
  // what a closed row says of its rule: what it waits for, or, for a day, that it ended on its own
  const ruleStrip = (p) => {
    const r = p.rule;
    if (!r) return "";
    if (r.state === "watching") return '<button type="button" class="ael-rstrip" data-rstrip="1" aria-label="Edit the rule">' + BIRD + "<span>" + ruleBits(r) + (r.stopOff ? " · Stop ended" : "") + (r.stopWaiting ? " · no " + esc(VN) + " price" : "") + "</span></button>";
    if (r.state === "ended") return '<div class="ael-rstrip ael-rend">' + BIRD + "<span>Rule ended · " + (RULE_END[r.why] || "position changed") + "</span></div>";
    return "";
  };
  const rulePill = (p, st) => (p.rulePlan ? '<button type="button" class="ael-rule' + (ruleOn(p) ? " ael-set" : "") + '" data-tg="ruleOpen" aria-expanded="' + !!st.ruleOpen + '">' + BIRD + (ruleOn(p) ? "Rule on" : "Set a rule") + "</button>" : "");
  // the pill and its section inside a combo's panel that has no Lock in button to sit beside
  const ruleFoot = (p, st) => (p.rulePlan ? '<div class="ael-offer-acts">' + rulePill(p, st) + "</div>" + (st.ruleOpen ? rulesHtml(p, st) : "") : "");
  // the two rows, drawn the same wherever a rule is: on a position (saved on the tap), on a buy ticket and on the combo slip
  // (sent with the buy). A single pick's stop is a price; a combo's is cash for the whole ticket. On a position the stop's row
  // says where it stands now (o.now: a combo's cash out, a single pick's bid), so a level is read against it.
  const ruleRows = (plan, backOn, stopPct, o) => {
    const combo = !!plan.combo, none = '<span class="ael-rn">Not on this ' + (combo ? "ticket" : "pick") + "</span>";
    const back = '<div class="ael-rl' + (backOn ? " ael-ron" : "") + '"><div class="ael-rt"><b>Stake back</b>' + (plan.back ? '<button type="button" class="ael-sw" role="switch" aria-checked="' + backOn + '" aria-label="Stake back" data-rback="1"><i></i></button>' : none) + "</div>" +
      (plan.back ? '<div class="ael-rd">' + (combo ? "At the last pick · <b>" + usd(plan.back.backCents) + "</b> back if it misses" : (o.ready ? "Ready now" : "At " + cents(plan.back.atCents)) + " · <b>" + usd(plan.back.backCents) + "</b> back, the rest rides") + "</div>" : "") + "</div>";
    const picked = stopPct != null ? (plan.stops.find((s) => s.percent === stopPct) || o.stop || null) : null;
    const now = o.now != null && plan.stops.length ? "<b>" + (combo ? usd(o.now) : cents(o.now)) + "</b>" : "";
    // a level the ticket's cash out is already at cannot be picked: it would be refused
    const met = (s) => !!s.met || (combo && o.now != null && o.now <= s.cashCents);
    const chips = plan.stops.map((s) => '<button type="button" data-rstop="' + s.percent + '" aria-pressed="' + (stopPct === s.percent) + '"' + (met(s) && stopPct !== s.percent ? " disabled" : "") + ">" + (combo ? usd(s.cashCents) : cents(s.atCents)) + "</button>").join("");
    const stopLine = picked ? (combo ? "Whole ticket out at <b>" + usd(picked.cashCents) + "</b>" + (now ? " · now " + now : " or under") : "At " + cents(picked.atCents) + " · about <b>" + usd(picked.aboutCents) + "</b> back" + (now ? " · now " + now : "")) : now ? (o.stopOff ? "Ended · already at the stop · now " : "Now ") + now : o.stopOff ? "Ended · already at the stop" : "";
    const stop = '<div class="ael-rl' + (picked ? " ael-ron" : "") + '"><div class="ael-rt"><b>Stop loss</b>' + (chips ? '<span class="ael-chips" role="group" aria-label="Stop loss ' + (combo ? "amount" : "price") + '">' + chips + "</span>" : none) + "</div>" +
      (stopLine ? '<div class="ael-rd">' + stopLine + "</div>" : "") + "</div>";
    return '<div class="ael-rules">' + back + stop + (o.err ? '<div class="ael-fine ael-err">' + esc(o.err) + "</div>" : "") +
      (o.waiting ? '<div class="ael-fine ael-warn">' + esc(VN) + " is not pricing this ticket right now, so the stop cannot run. It asks again on its own.</div>" : "") +
      (picked ? '<div class="ael-fine">A stop is final. ' + (combo ? "A combo's price swings, so it can run on a ticket that would have won." : "If the pick comes back after it runs, it wins without you.") + "</div>" : "") +
      (combo && backOn ? '<div class="ael-fine">Stake back buys the other team from your ' + esc(VN) + " balance</div>" : "") +
      '<div class="ael-fine">' + (o.withBuy ? "Set when the buy fills · runs" : "Runs") + " with this page closed" + (backOn && picked && !o.withBuy ? " · first to run ends the other" : "") + "</div></div>";
  };
  // the section on a position: a change saves on the tap; nothing here places an order
  const rulesHtml = (p, st) => {
    const plan = p.rulePlan;
    if (!plan) return "";
    const r = ruleOn(p);
    // where the position stands now: a combo's cash out for the whole ticket (the price on this row when one stands, else the
    // one the service last read), a single pick's best bid
    const t = plan.combo && st.quote && st.quote.ok ? tierOf(st) : null;
    const now = plan.combo ? (t && isWhole(p, t) && t.cashNowCents != null ? t.cashNowCents : plan.nowCents != null ? plan.nowCents : null) : p.bidCents != null ? p.bidCents : null;
    return ruleRows(plan, !!(r && r.back), r && r.stop ? r.stop.percent : null, { ready: !plan.combo && plan.back && p.bidCents != null && p.bidCents >= plan.back.atCents, stop: r && r.stop, err: rst(st).err, now: now, stopOff: !!(r && r.stopOff), waiting: !!(r && r.stopWaiting) });
  };
  // ---- a rule asked for with a buy (the buy ticket, the combo slip): picked on the ticket, set by the service once the buy fills ----
  const withBuy = (plan, sel) => {
    if (!plan || !sel) return null;
    const back = sel.back && plan.back ? plan.back : null;
    const stop = sel.stop != null ? plan.stops.find((x) => x.percent === sel.stop && !x.met) || null : null;
    return back || stop ? { combo: !!plan.combo, back: back, stop: stop } : null;
  };
  const withBuyAsk = (plan, sel) => { const w = withBuy(plan, sel); return w ? { stakeBack: !!w.back, stop: w.stop ? w.stop.percent : null } : null; };
  const withBuyHtml = (plan, sel, attr) => {
    if (!plan || !(plan.back || plan.stops.length)) return "";
    const w = withBuy(plan, sel);
    return '<div class="tk-rule"><button type="button" class="ael-rule' + (w ? " ael-set" : "") + '" ' + attr + ' aria-expanded="' + !!sel.open + '">' + BIRD + "<span>" + (w ? ruleBits(w, true) : "Set a rule") + "</span></button></div>" +
      (sel.open ? ruleRows(plan, !!(w && w.back), w && w.stop ? w.stop.percent : null, { withBuy: true }) : "");
  };
  // what a finished buy says of the rule asked for with it: on, or not on and why (the buy stands either way)
  const withBuyDone = (d) => (d.rule ? '<div class="ael-fine tk-ruled">' + BIRD + "<span>Rule on · " + ruleBits(d.rule) + "</span></div>" : d.ruleError ? '<div class="ael-fine ael-warn">Rule not set · ' + esc(d.ruleError) + "</div>" : "");
  const withBuyBind = (root, sel, busy, paint) => {
    const sw = root.querySelector(".ael-rules [data-rback]"); if (sw) sw.onclick = () => { if (busy()) return; sel.back = !sel.back; paint(); };
    root.querySelectorAll(".ael-rules [data-rstop]").forEach((x) => { x.onclick = () => { if (busy()) return; const pct = Number(x.getAttribute("data-rstop")); sel.stop = sel.stop === pct ? null : pct; paint(); }; });
  };
  const ruleSave = async (p, next) => {
    const st = stateOf(posKey(p)), x = rst(st);
    // one order or one change at a time on a row: while it is out, a read of the positions leaves the row as drawn
    if (st.busy) return;
    p = currentPos(p);
    const plan = p.rulePlan;
    if (!plan) return;
    const prev = p.rule;
    st.busy = "rule"; x.err = null;
    // drawn at once, as asked; the service's answer replaces it
    const stopPlan = next.stop != null ? plan.stops.find((s) => s.percent === next.stop) : null;
    const backNext = next.stakeBack && plan.back ? plan.back : null;
    p.rule = backNext || stopPlan ? { state: "watching", combo: !!plan.combo, back: backNext, stop: stopPlan || null } : undefined;
    paintRow(p);
    const r = await api("/api/shadow/member/rule", "POST", { ticker: p.ticker, stakeBack: !!next.stakeBack, stop: next.stop == null ? null : next.stop });
    st.busy = null; st.doneAt = Date.now();
    const cur = currentPos(p);
    if (r.ok && r.json && r.json.ok) cur.rule = r.json.rule || undefined;
    else { cur.rule = prev; x.err = !r.ok ? "The service could not be reached." : r.json && r.json.code === "terms_not_accepted" ? "Accept the terms at the top of this page first." : words(r.json, "The rule could not be set."); }
    paintRow(cur);
  };
  // a rule that ran, or ended on its own, while nobody was looking: said once on this device
  const NEWS_KEY = "ael-rule-news";
  const ruleNews = (news) => {
    if (!news || !news.length) return;
    let seen = []; try { seen = JSON.parse(localStorage.getItem(NEWS_KEY) || "[]"); } catch (e) { seen = []; }
    const fresh = news.filter((n) => seen.indexOf(n.id) < 0);
    if (!fresh.length) return;
    try { localStorage.setItem(NEWS_KEY, JSON.stringify(news.map((n) => n.id).concat(seen).slice(0, 40))); } catch (e) {}
    const n = fresh[0], who = n.combo ? "your combo" : esc(nickOf(n.side));
    toast(n.ran === "cover" ? "Stake back ran · bought <b>" + esc(nickOf(n.coverSide)) + "</b> · " + usd(n.spentCents || 0) + (n.partial ? " · part filled" : "")
      : n.ran ? ruleTag(n.ran) + " ran · " + who + " · <b>" + usd(n.cashCents) + "</b> back"
      : (n.stopOnly ? "Stop ended · " : "Rule ended · ") + who + " · " + (RULE_END[n.why] || "no fill"), !n.ran);
    if (fresh.some((f) => f.ran)) { void loadAccount(true); if (S.history) void loadHistory(); }
  };

  // the word budget: a closed row is the tag, one figure and at most six words; a helper line inside an open
  // panel is one line at 375px (about 45 characters); anything longer belongs under Details or in How it works
  const rowHtml = (p) => {
    const st = stateOf(p.ticker || p.id);
    const nick = nickOf(p.side);
    const lock = p.lock && p.lock.status !== "closed" ? p.lock : null;
    let line, panel = "", inPanel = false;
    if (!p.ticker) {
      const w = reasonWords(p);
      if (w[2] === "parlay") {
        const legs = p.legs || [], n = legs.length;
        const hit = legs.filter((l) => l.state === "won").length, live = legs.filter((l) => l.state === "live").length, lost = legs.filter((l) => l.state === "lost");
        const nextIso = legs.filter((l) => l.state === "pending" && l.startsIso).map((l) => l.startsIso).sort()[0];
        let fact;
        if (!n) fact = esc(w[1]);
        else if (lost.length) fact = "<b>Missed</b> · " + esc(lost.map((l) => nickOf(l.side)).join(", "));
        else if (hit === n) fact = "<b>All " + n + " hit</b> · settles on " + esc(VN);
        else if (live) fact = "<b>" + live + " live</b> · " + hit + " of " + n + " hit";
        else if (hit) fact = "<b>" + hit + " of " + n + " hit</b>" + (nextIso ? " · next " + esc(fmtAt(nextIso)) : "");
        else fact = "<b>" + n + " legs</b>" + (nextIso ? " · first tips " + esc(fmtAt(nextIso)) : "");
        // one line under the legs; the why lives behind Details, like every other row
        const why = st.details ? '<div class="ael-details"><div class="ael-drows">' + positionRows(p) + '<div class="ael-dl">Why</div><div class="ael-dv">' + esc(VN) + "'s combo market has no resting prices, so a combo cannot be locked in part the way a single pick can.</div>" + '<div class="ael-dl">Last pick</div><div class="ael-dv">' + (S.cover ? "Once one pick is left and every other pick is in, you can keep the ticket open here and buy the other team in the last game." : "Locking in the last open pick on its own is a separate step; it is not on this page yet.") + "</div></div></div>" : "";
        return '<div class="ael-box">' + lineHtml("off", esc(w[0]), fact, st.open, "parlay") + (st.open && n ? '<div class="ael-panel ael-on">' + legsHtml(p) + '<div class="ael-offer-acts ael-tight"><span class="ael-fine">Rides to settlement on ' + esc(VN) + '.</span><span class="ael-links"><button type="button" class="ael-tg" data-tg="details" aria-expanded="' + st.details + '">Details' + TGC + "</button></span></div>" + why + "</div>" : "") + "</div>";
      }
      return '<div class="ael-box">' + lineHtml("off", esc(w[0]), esc(w[1]), false, w[2]) + "</div>";
    }
    if (lock && lock.status === "settled") {
      const won = lock.result === "win" || lock.result === "yes";
      line = lineHtml("on", "Settled", (p.combo ? (won ? "All legs hit: " : "A leg missed: ") : nick + (won ? " won: " : " lost: ")) + "<b>" + usd(won ? lock.capTotalCents || lock.protectedCents : lock.floorTotalCents || lock.protectedCents) + "</b> all in", st.open);
      panel = st.open ? '<div class="ael-panel ael-on">' + detailsHtml(p, st, true) + "</div>" : "";
    } else if (lock) {
      const ms = lock.memberSale || {};
      // a combo locked whole: one figure, nothing riding (the ticket leaves Portfolio at the next read and stays on History)
      const wholeDone = !!(p.combo && ms.keptContracts === 0);
      // a lock a rule placed carries the rule's name; the figures read the same as a lock by hand
      line = lineHtml("on", lock.memberRule ? ruleTag(lock.memberRule.kind) : "Locked in", wholeDone ? "<b>" + usd(lock.floorTotalCents) + "</b> for the whole ticket, win or lose" : "<b>" + usd(lock.floorTotalCents) + "</b> or <b>" + usd(lock.capTotalCents) + "</b>", st.open);
      if (st.open) {
        const meta = [esc(fmtAt(lock.at))];
        if (st.justNow && st.ms) meta.push("filled " + (st.ms < 100 ? "at once" : "in " + (st.ms / 1000).toFixed(1) + "s"));
        // a lock that filled in part says so on the panel; when and how fast it filled is behind Details
        const part = ms.requestedContracts != null && ms.soldContracts < ms.requestedContracts ? '<div class="ael-fine" style="margin-top:8px">' + ms.soldContracts + " of the " + ms.requestedContracts + " asked filled; the rest rides</div>" : "";
        // a combo lock has nothing to buy back from (no offers on a combo market): no Leave early, the legs in its place
        panel = '<div class="ael-panel ael-on">' + (wholeDone ? wholeRows({ cash: ms.cashNowCents || 0 }, ms.soldContracts, null) : slipRows(nick, { floor: lock.floorTotalCents, cap: lock.capTotalCents, cash: ms.cashNowCents || 0 }, ms.soldContracts + ms.keptContracts, true, p.combo)) +
          (st.leave && !p.combo ? leaveHtml(p, st) : "") +
          (!st.leave || p.combo ? '<div class="ael-acts ael-offer-acts">' + (p.combo ? '<span class="ael-fine">' + (wholeDone ? "Yours whatever the legs do." : "Stays to settlement.") + "</span>" : '<button type="button" class="ael-go ael-quiet" data-act="leave-open">Leave early</button>') + '<span class="ael-links"><button type="button" class="ael-tg" data-tg="details" aria-expanded="' + st.details + '">Details' + TGC + "</button></span></div>" : "") +
          (p.combo ? legsHtml(p) : "") +
          part +
          (st.details ? detailsHtml(p, st, true, null, meta.join(" · ")) : "") + "</div>";
      }
    } else if (p.combo && (coverOn(p) || p.cover) && !(st.quote && st.quote.ok)) {
      // one pick left and no cash out price standing (or none offered here): the row is still open for business, on the last game
      const code = st.quote && st.quote.code;
      const waiting = code === "combo_waiting" || code === "combo_idle" || !st.quote;
      line = lineHtml("offer", "Last leg", coverFact(p) || "Keep the ticket, add a floor", st.open);
      if (st.open) { panel = '<div class="ael-panel ael-on">' + coverHtml(p, st, true) + (waiting && comboAsked(st) ? '<div class="ael-fine" style="margin-top:10px">No cash out price from ' + esc(VN) + " yet; this row updates when there is one.</div>" : "") + ruleFoot(p, st) + legsHtml(p) + "</div>"; inPanel = !!(st.ruleOpen && p.rulePlan); }
    } else if (st.closedNow && !(st.quote && st.quote.ok)) {
      // the row closes on the leave; this line holds the receipt until the fresh offer takes its place
      const c = st.closedNow;
      line = lineHtml("off", "Not locked", "Bought back " + c.contracts + " at " + cents(c.avgPriceCents) + " · net <b>" + signed(c.netCents) + "</b>", false);
    } else if (timing(p) && !(st.quote && st.quote.ok)) {
      const w = timing(p);
      line = lineHtml("off", w[0], esc(w[1]), false, w[2]);
    } else if (!st.quote) {
      line = lineHtml("wait", "Lock in", p.combo ? "Asking " + esc(VN) + " for a price…" : "Pricing from " + esc(VN) + "'s book…", false);
    } else if (p.combo && !st.quote.ok && (st.quote.code === "combo_idle" || st.quote.code === "combo_waiting")) {
      // a combo with no price standing: the row stays a Lock in row. Tapping it asks the venue's firms; an open one says it is waiting on them
      const waiting = st.quote.code === "combo_waiting" || !!st.quoting;
      line = lineHtml("offer", "Lock in", waiting ? "Waiting on a price from " + esc(VN) + "…" : "Tap for " + esc(VN) + "'s price", st.open);
      if (st.open) { panel = '<div class="ael-panel ael-on"><div class="ael-wait">' + (waiting ? "Waiting on a price from " + esc(VN) + ". No firm has answered yet; this row updates when one does." : "Asking " + esc(VN) + " for a price…") + "</div>" + ruleFoot(p, st) + legsHtml(p) + "</div>"; inPanel = !!(st.ruleOpen && p.rulePlan); }
    } else if (!st.quote.ok) {
      const w = refusalWords(st.quote);
      line = lineHtml("off", w[0], esc(w[1]), false, w[0] === "In play" ? "live" : w[0] === "Too close" || w[0] === "Paused" ? "close" : "");
    } else {
      const t = tierOf(st), o = outcomes(t);
      const takers = "bids";
      const limited = t.depthLimited ? ' <span class="ael-dim">· ' + VN + "'s " + takers + " take " + t.soldContracts + " of " + wantOf(st, p.contracts, t) + "</span>" : "";
      const live = !!st.quote.live, delay = live ? Number(st.quote.inPlayDelaySec) || 0 : 0;
      const whole = isWhole(p, t);
      line = p.combo && p.cover ? lineHtml("offer", "Last leg", coverFact(p), st.open) : lineHtml("offer", "Lock in", whole && coverOn(p) ? "Cash out <b>" + usd(o.cash) + "</b> or keep it open" : whole ? "<b>" + usd(o.cash) + "</b> for the whole ticket, win or lose." : "Still get <b>" + usd(o.floor) + "</b> if " + (p.combo ? "a leg misses." : esc(nick) + " lose.") + limited, st.open);
      if (st.open) {
        const busy = st.busy === "lock";
        panel = '<div class="ael-panel ael-on">' + (whole ? wholeRows(o, p.contracts, p.costCents) : slipRows(nick, o, p.contracts, false, p.combo)) +
          shapeHtml(st) +
          (p.combo ? '<div class="ael-fine" style="margin-top:8px">' + esc(VN) + "'s cash out price · never less than shown" + (whole ? "" : " · the rest rides") + "</div>" + (CFG.demo ? '<div class="ael-fine">Demo price · may not match a real market</div>' : "") : "") +
          (live && !p.combo ? '<div class="ael-fine ael-live" style="margin-top:8px">Live price · never less than shown</div>' : "") +
          (t.depthLimited ? '<div class="ael-fine ael-warn" style="margin-top:8px">' + esc(VN) + "'s " + takers + " take " + t.soldContracts + " of " + wantOf(st, p.contracts, t) + " · the rest rides</div>" : "") +
          '<div class="ael-offer-acts"><button type="button" class="ael-go ael-pillgo' + (busy ? " ael-busy" : "") + '" data-act="lock"' + (busy ? " disabled" : "") + ">" + (busy ? BUSYW : SHIELD + "Lock in") + "</button>" + rulePill(p, st) + '<span class="ael-links"><button type="button" class="ael-tg" data-tg="details" aria-expanded="' + st.details + '">Details' + TGC + "</button></span></div>" +
          (st.err ? '<div class="ael-fine ael-err">' + esc(st.err) + "</div>" : "") +
          (st.ruleOpen ? rulesHtml(p, st) : "") +
          (p.combo ? coverHtml(p, st, false) + legsHtml(p) : "") +
          (!S.inPlay && p.startsIso ? '<div class="ael-fine" style="margin-top:8px">Lock in until ' + cutoffClock(p) + "</div>" : "") +
          (st.details ? detailsHtml(p, st, false) : "") + "</div>";
        inPanel = !!(st.ruleOpen && p.rulePlan);
      }
    }
    // a row with no offer standing (no bids this second, a pause) still shows its rule and lets it be changed
    if (!panel && !lock && st.ruleOpen && p.rulePlan) panel = '<div class="ael-panel ael-on">' + rulesHtml(p, st) + "</div>";
    return '<div class="ael-box">' + line + (lock || inPanel ? "" : ruleStrip(p)) + panel + "</div>";
  };
  const posKey = (p) => p.ticker || p.id;
  // the row's position as the page holds it now (a read may have replaced the object a button was bound to)
  const currentPos = (p) => S.positions.find((x) => posKey(x) === posKey(p)) || p;
  const rowEl = (p) => document.querySelector('.pos[data-k="' + CSS.escape(posKey(p)) + '"] .ael-row');
  // what a busy button says changes every second or so; its words sit in one span that is filled in place, so the row is not
  // rebuilt for them (rebuilding it restarted the spinner and, before, the panel's fade: the section flickered while locking)
  const BUSYW = '<span class="ael-bw"></span>';
  const putRow = (el, p) => {
    const had = !!el.querySelector(".ael-panel");
    // an amount being typed keeps the caret when the row's words change under it
    const typing = document.activeElement && el.contains(document.activeElement) && document.activeElement.hasAttribute("data-cother");
    if (setHtml(el, rowHtml(p))) {
      bindRow(el, p);
      if (typing) { const again = el.querySelector("[data-cother]"); if (again) { again.focus(); try { again.setSelectionRange(again.value.length, again.value.length); } catch (e) {} } }
      // the fade is for a panel that opens, not for one whose words changed
      const panel = el.querySelector(".ael-panel");
      if (panel && !had) panel.classList.add("ael-in");
    }
    const bw = el.querySelector(".ael-bw");
    if (bw) { const w = stateOf(posKey(p)).busyWords || "Working…"; if (bw.textContent !== w) bw.textContent = w; }
  };
  const paintRow = (p) => {
    const el = rowEl(p);
    if (!el) return;
    putRow(el, p);
    const head = el.parentElement && el.parentElement.querySelector(".pos-h-wrap");
    if (head) setHtml(head, posHead(p));
    if (S.flash && S.flash === p.ticker) { S.flash = null; const l = el.querySelector(".ael-line"); if (l) l.classList.add("ael-flash"); }
  };
  const bindRow = (el, p) => {
    const st = stateOf(posKey(p));
    const line = el.querySelector(".ael-line");
    if (line && !line.classList.contains("ael-line-wait") && !(line.classList.contains("ael-line-off") && !line.classList.contains("t-parlay"))) line.onclick = () => { st.open = !st.open; if (!st.open) st.ruleOpen = false; if (st.open && p.lock && p.lock.status !== "closed" && !st.rcpt && p.ticker) loadReceipt(p); paintRow(p); if (st.open && p.combo && !(p.lock && p.lock.status !== "closed") && !(st.quote && st.quote.ok)) void quoteFor(p, true); if (st.open) coverStart(p); };
    el.querySelectorAll("[data-camt]").forEach((b) => { b.onclick = () => { cvOf(st).other = ""; clearTimeout(cvT); coverSetSpend(p, Number(b.getAttribute("data-camt"))); }; });
    const cother = el.querySelector("[data-cother]"); if (cother) cother.oninput = () => coverOther(p, cother.value);
    const cgo = el.querySelector("[data-cgo]"); if (cgo) cgo.onclick = () => void coverNow(p);
    el.querySelectorAll("[data-tg]").forEach((b) => { b.onclick = (e) => { e.stopPropagation(); const k = b.getAttribute("data-tg"); st[k] = !st[k]; paintRow(p); }; });
    el.querySelectorAll("[data-full]").forEach((b) => { b.onclick = (e) => { e.stopPropagation(); openFull(fullHtml(p, st, b.getAttribute("data-full") === "locked")); }; });
    // the rule: the strip opens the section (and the row, when it has an offer); the switch and the prices save on the tap
    const strip = el.querySelector("[data-rstrip]"); if (strip) strip.onclick = () => { const offer = !!(st.quote && st.quote.ok); if (offer) { st.ruleOpen = true; st.open = true; } else st.ruleOpen = !st.ruleOpen; paintRow(currentPos(p)); };
    const rback = el.querySelector("[data-rback]"); if (rback) rback.onclick = () => { const c = currentPos(p), r = ruleOn(c); void ruleSave(c, { stakeBack: !(r && r.back), stop: r && r.stop ? r.stop.percent : null }); };
    el.querySelectorAll("[data-rstop]").forEach((b) => { b.onclick = () => { const c = currentPos(p), r = ruleOn(c), pct = Number(b.getAttribute("data-rstop")); void ruleSave(c, { stakeBack: !!(r && r.back), stop: r && r.stop && r.stop.percent === pct ? null : pct }); }; });
    el.querySelectorAll(".ael-shape-b").forEach((b) => { b.onclick = () => { st.tier = b.getAttribute("data-tier"); rememberTier(st.tier); paintRow(p); }; });
    el.querySelectorAll("[data-act]").forEach((b) => {
      b.onclick = () => {
        const a = b.getAttribute("data-act");
        if (a === "lock") void lockIn(p);
        else if (a === "leave-open") { st.leave = true; st.leaveQ = null; paintRow(p); void leaveQuote(p); }
        else if (a === "stay") { st.leave = false; paintRow(p); }
        else if (a === "leave") void leaveNow(p);
      };
    });
  };
  const loadReceipt = async (p) => {
    const st = stateOf(p.ticker);
    const r = await api("/api/shadow/receipt?ticker=" + encodeURIComponent(p.ticker));
    if (r.ok && r.json && r.json.ok) { st.rcpt = r.json; paintRow(p); }
  };
  const lockIn = async (p) => {
    const st = stateOf(p.ticker);
    if (st.busy) return;
    p = currentPos(p);
    st.busy = "lock"; st.err = null;
    const delay = st.quote && st.quote.live ? Number(st.quote.inPlayDelaySec) || 0 : 0;
    const stages = p.combo ? ["Asking " + VN + "…", "Taking " + VN + "'s price…", ...(delay ? ["In " + VN + "'s " + delay + "s in-play hold…"] : []), "Writing the record…"] : ["Pricing from " + VN + "'s book…", delay ? "In " + VN + "'s " + delay + "s in-play hold…" : "Locking at the price shown…", delay ? "Locking at the price shown…" : "Writing the record…"];
    let i = 0; st.busyWords = stages[0]; paintRow(p);
    const tick = setInterval(() => { i = Math.min(i + 1, stages.length - 1); st.busyWords = stages[i]; paintRow(p); }, delay ? Math.max(900, (delay * 1000) / 2) : 900);
    const t0 = Date.now();
    // a combo: the firm's amount this row showed rides with the tap and is the least the lock takes
    const rfq = p.combo && st.quote && st.quote.ok ? st.quote.rfq : null;
    const shown = rfq ? { rfqId: rfq.id, amount: rfq.amount } : undefined;
    const r = await api("/api/shadow/lock", "POST", { ticker: p.ticker, contracts: p.contracts, entryCents: p.entryCents, tier: st.tier || undefined, venue: "stx", shown });
    clearInterval(tick);
    st.busy = null; st.doneAt = Date.now();
    if (r.ok && r.json && r.json.ok) {
      st.justNow = true; st.ms = Date.now() - t0; st.rcpt = null; st.details = false; st.cashAfter = null;
      p.lock = { at: r.json.at, status: "open", contracts: r.json.contracts, floorCents: r.json.floorCents, capCents: r.json.capCents, creditCents: 0, route: "member_sale", floorTotalCents: r.json.floorTotalCents, capTotalCents: r.json.capTotalCents, memberSale: r.json.memberSale, compared: r.json.compared, tails: r.json.tails, rules: r.json.rules, comboNote: r.json.comboNote };
      st.lock = r.json; st.open = true; S.flash = p.ticker;
      paintRow(p); paintTabs();
      const ms = r.json.memberSale || {};
      toast("Locked in · <b>" + signed(ms.cashNowCents || 0) + "</b> to your " + esc(VN) + " balance");
      setTimeout(() => void loadPositions(true), 1500);
      if (p.combo) { S.history = null; void loadHistory(); }
      setTimeout(async () => { await loadAccount(true); const a = S.account; if (a && a.balance && a.balance.accountCents != null) { st.cashAfter = a.balance.accountCents; creditBalance(ms.cashNowCents || 0); paintRow(p); } }, 1200);
      return;
    }
    const w = refusalWords(r.json || { code: r.ok ? "unavailable" : "venue_unreachable" });
    st.err = w[1];
    if (r.json && r.json.code === "not_filled") st.quoteAt = 0;
    paintRow(p);
    if (p.combo) void quoteFor(p, true);
  };
  const leaveQuote = async (p) => {
    const st = stateOf(p.ticker);
    const r = await api("/api/shadow/unwind/quote?ticker=" + encodeURIComponent(p.ticker));
    st.leaveQ = r.ok ? (r.json || { ok: false }) : { ok: false, code: "venue_unreachable" };
    paintRow(p);
  };
  const leaveNow = async (p) => {
    const st = stateOf(p.ticker);
    if (st.busy) return;
    p = currentPos(p);
    st.busy = "leave";
    const stages = ["Pricing the buy-back…", "Buying back on " + VN + "…", "Closing the record…"];
    let i = 0; st.busyWords = stages[0]; paintRow(p);
    const tick = setInterval(() => { i = Math.min(i + 1, stages.length - 1); st.busyWords = stages[i]; paintRow(p); }, 900);
    const r = await api("/api/shadow/unwind", "POST", { ticker: p.ticker });
    clearInterval(tick);
    st.busy = null; st.doneAt = Date.now();
    if (r.ok && r.json && r.json.ok) {
      const u = r.json.unwind || {}, bb = u.buyBack || {}, back = r.json.memberBuyBack || {};
      st.closedNow = { at: Date.now(), contracts: bb.contracts != null ? bb.contracts : back.boughtContracts || 0, avgPriceCents: bb.avgPriceCents != null ? bb.avgPriceCents : back.avgPriceCents || 0, costCents: bb.costCents != null ? bb.costCents : back.costCents || 0, cashCents: u.cashNowCents || 0, netCents: u.closeNetCents || 0 };
      // the row folds to its line and forgets what was open in the panel, so the offer that follows opens clean
      st.leave = false; st.open = false; st.details = false; st.quote = null; st.quoteAt = 0; st.rcpt = null; st.lock = null; st.cashAfter = null;
      p.lock = null;
      paintRow(p); paintTabs();
      toast("Left early · <b>" + signed(st.closedNow.netCents) + "</b> net to your " + esc(VN) + " balance");
      setTimeout(() => void loadPositions(true), 1500);
      setTimeout(() => { void loadAccount(true).then(() => creditBalance(-(st.closedNow.costCents || 0))); }, 1200);
      S.history = null; void loadHistory();
      return;
    }
    st.leaveQ = r.json || { ok: false, code: r.ok ? "unavailable" : "venue_unreachable" };
    paintRow(p);
  };

  // ---- a combo's last pick, with the ticket left open (only when the service says so: S.cover) ----
  // One pick left and the rest in: under the cash out, the member may buy the other team in the last game for an amount
  // they name. It is the buy ticket's order: the service answers with what the venue's offers give, the tap sends back what
  // was shown, and the service sends that order or answers with the new price. The ticket itself is not touched.
  const cvOf = (st) => st.cv || (st.cv = { spend: 0, other: "", quote: null, quoteAt: 0, loading: false, err: null, errCode: null, busy: false, moved: false, done: null, seq: 0 });
  const coverOn = (p) => !!(S.cover && p.combo && p.lastLeg && !(p.lock && p.lock.status !== "closed"));
  const comboAsked = (st) => !!(st.quote && (st.quote.code === "combo_waiting" || st.quote.code === "combo_idle"));
  const openLeg = (p) => (p.legs || []).find((l) => l.state === "pending" || l.state === "live") || null;
  // the two clubs of the last game: the pick left open, and the one a cover buys
  const coverClubs = (p, q) => { const l = openLeg(p) || {}; return { pick: nickOf((p.lastLeg && p.lastLeg.side) || l.side || "your pick"), opp: nickOf((p.cover && p.cover.side) || (q && q.side) || (p.lastLeg && p.lastLeg.opponent) || l.opponent || "the other team") }; };
  const coverFact = (p) => { if (!p.cover) return ""; return "<b>" + usd(p.cover.payoutCents) + "</b> or <b>" + usd(p.payoutCents) + "</b> · ticket open"; };
  const coverQuote = async (p, quiet) => {
    const st = stateOf(posKey(p)), c = cvOf(st);
    if (!c.spend || c.busy) return;
    const seq = ++c.seq;
    if (!quiet) { c.loading = true; c.err = null; c.errCode = null; paintRow(currentPos(p)); }
    const r = await api("/api/shadow/member/cover/quote?ticker=" + encodeURIComponent(p.ticker) + "&spend=" + c.spend);
    if (seq !== c.seq || c.busy) return;
    c.loading = false; c.quoteAt = Date.now();
    if (r.ok && r.json && r.json.ok) { c.quote = r.json.cover; c.err = null; c.errCode = null; }
    else { c.quote = null; c.err = buyWords(r); c.errCode = (r.json && (r.json.code || r.json.error)) || null; }
    paintRow(currentPos(p));
  };
  // the row opens priced at the first amount; one that already holds the other team waits for an amount to be picked
  const coverStart = (p) => {
    if (!coverOn(p)) return;
    const c = cvOf(stateOf(posKey(p)));
    c.done = null; c.moved = false;
    if (!c.spend && !c.other && !p.cover) c.spend = S.cover.picksCents[0];
    if (c.spend) void coverQuote(p, false);
  };
  const coverSetSpend = (p, centsOrNull) => {
    const c = cvOf(stateOf(posKey(p)));
    c.moved = false; c.done = null;
    if (centsOrNull == null) { c.spend = 0; c.quote = null; c.err = null; c.errCode = null; c.seq++; c.loading = false; paintRow(currentPos(p)); return; }
    c.spend = centsOrNull; c.quote = null; void coverQuote(p, false);
  };
  let cvT = 0;
  const coverOther = (p, raw) => {
    const cfg = S.cover; if (!cfg) return;
    const c = cvOf(stateOf(posKey(p)));
    c.other = raw;
    clearTimeout(cvT);
    cvT = setTimeout(() => {
      const bad = (msg) => { c.spend = 0; c.quote = null; c.seq++; c.loading = false; c.err = msg; c.errCode = null; paintRow(currentPos(p)); };
      const t = String(c.other || "").trim().replace(/^\$/, "");
      if (!t) { coverSetSpend(p, null); return; }
      if (!/^\d{1,5}(\.\d{1,2})?$/.test(t)) { bad("Enter an amount in dollars, like 20 or 12.50."); return; }
      const parts = t.split(".");
      const n = Number(parts[0]) * 100 + (parts[1] ? Number((parts[1] + "0").slice(0, 2)) : 0);
      if (n < cfg.minOrderCents || n > cfg.maxOrderCents) { bad("One order here is from " + dollars(cfg.minOrderCents) + " to " + dollars(cfg.maxOrderCents) + "."); return; }
      coverSetSpend(p, n);
    }, 450);
  };
  const coverNow = async (p) => {
    p = currentPos(p);
    const st = stateOf(posKey(p)), c = cvOf(st), q = c.quote;
    if (c.busy || st.busy || !q || !c.spend) return;
    c.busy = true; st.busy = "cover"; c.err = null; c.errCode = null; c.moved = false; c.seq++; paintRow(p);
    const r = await api("/api/shadow/member/cover", "POST", { ticker: p.ticker, spendCents: c.spend, shown: { venueContracts: q.venueContracts, limitPriceCents: q.limitPriceCents } });
    c.busy = false; st.busy = null; st.doneAt = Date.now();
    if (r.ok && r.json && r.json.ok) {
      const d = r.json.cover || {};
      c.done = Object.assign({ partial: !!r.json.partial, leftOpen: r.json.leftOpen || null }, d); c.quote = null; c.other = ""; c.spend = 0;
      // the row says what is held at once; the positions are read again a moment later
      const had = p.cover || { contracts: 0, costCents: 0, payoutCents: 0 };
      p.cover = { side: d.side || had.side, contracts: had.contracts + (d.boughtContracts || 0), costCents: had.costCents + (d.costCents || 0), payoutCents: had.payoutCents + (d.payoutCents || 0), canEndLevel: !!d.canEndLevel };
      paintRow(p);
      toast("Bought <b>" + esc(d.boughtContracts) + "</b> " + esc(nickOf(d.side)) + " · the ticket stays open");
      setTimeout(() => void loadPositions(true), 1500);
      setTimeout(() => { void loadAccount(true).then(() => creditBalance(-((d.costCents || 0) + (d.feeCents || 0)))); }, 1200);
      S.history = null; void loadHistory();
      return;
    }
    if (r.ok && r.json && r.json.code === "price_moved" && r.json.cover) { c.quote = r.json.cover; c.quoteAt = Date.now(); c.moved = true; paintRow(p); return; }
    c.err = buyWords(r); c.errCode = (r.json && (r.json.code || r.json.error)) || null;
    // it prices again by itself, unless the order may still be open at the venue: then the words stay
    if (c.errCode === "not_filled") { c.quote = null; if (!(r.json && r.json.leftOpen)) void coverQuote(p, true); }
    paintRow(p);
  };
  // the section under a ticket's cash out (alone: there is no cash out block above it)
  const coverHtml = (p, st, alone) => {
    const held = p.cover || null, on = coverOn(p);
    if (!held && !on) return "";
    const c = cvOf(st), cfg = S.cover, q = c.quote;
    const n = coverClubs(p, q), opp = esc(n.opp), pick = esc(n.pick);
    const a = S.account && S.account.balance;
    const avail = q && q.availableCents != null ? q.availableCents : a && a.availableCents != null ? a.availableCents : null;
    let h = '<div class="cv"><div class="tk-h"><b>' + (held ? "Ticket open · you hold " + opp + " too" : alone ? "Keep the ticket open" : "Or keep the ticket open") + "</b>" + (on && avail != null ? "<span>" + usd(avail) + " available</span>" : "") + "</div>";
    if (c.done) {
      const d = c.done;
      h += '<div class="ael-fine cv-done">' + TICK + "<span>Bought <b>" + esc(d.boughtContracts) + "</b> " + esc(nickOf(d.side)) + " at " + cents(d.avgPriceCents) + " · <b>" + usd(d.costCents || 0) + "</b>" + (d.feeCents ? " · " + esc(VN) + " fee " + usd(d.feeCents) : "") + "</span></div>" +
        (d.partial ? '<div class="ael-fine">' + esc(VN) + " filled " + esc(d.boughtContracts) + " of " + esc(d.requestedContracts) + " at this price" + (d.leftOpen ? ". " + esc(d.leftOpen) : "; the rest was cancelled.") + "</div>" : "");
    }
    if (held) {
      h += '<div class="ael-ledger ael-two">' +
        '<div class="ael-lr ael-hero"><span class="ael-l">If ' + opp + " win</span><b>" + usd(held.payoutCents) + "</b></div>" +
        '<div class="ael-lr"><span class="ael-l">If ' + pick + " win</span><b>" + usd(p.payoutCents) + "</b></div>" +
        '<div class="ael-lr ael-last"><span class="ael-l">' + opp + " cost you</span><b>" + usd(held.costCents) + "</b></div></div>" +
        (held.canEndLevel ? '<div class="ael-fine">If the game ends level, neither pays.</div>' : "") +
        (alone ? "" : '<div class="ael-fine">A cash out closes the ticket; your ' + opp + " contracts stay in your account.</div>");
    } else h += '<div class="ael-fine">Buy ' + opp + " in the last game. If " + pick + " lose, " + opp + " pay you. If " + pick + " win, the ticket pays as before.</div>";
    if (!on || !cfg) return h + "</div>";
    const picks = cfg.picksCents.map((x) => '<button type="button" class="tk-amt" data-camt="' + x + '" aria-pressed="' + (c.spend === x && !c.other) + '"' + (c.busy ? " disabled" : "") + ">" + dollars(x) + "</button>").join("");
    const other = '<label class="tk-other' + (c.other ? " on" : "") + '"><span>$</span><input type="text" inputmode="decimal" autocomplete="off" maxlength="8" placeholder="Other" aria-label="Another amount, in dollars" data-cother="1" value="' + esc(c.other) + '"' + (c.busy ? " disabled" : "") + "></label>";
    let body = "";
    if (q) {
      body = (c.moved ? '<div class="ael-fine ael-warn">' + esc(VN) + "'s offers moved; nothing was sent. This is the price now.</div>" : "") +
        '<div class="ael-ledger ael-two">' +
        '<div class="ael-lr ael-hero"><span class="ael-l">If ' + opp + " win</span><b>" + usd((q.heldPayoutCents || 0) + q.payoutCents) + "</b></div>" +
        '<div class="ael-lr"><span class="ael-l">If ' + pick + " win</span><b>" + usd(q.ticketPayoutCents) + "</b></div>" +
        '<div class="ael-lr ael-last"><span class="ael-l">Costs <span class="ael-dim">' + esc(q.contracts) + " " + opp + " at about " + cents(q.avgCentsPerDollar) + "</span></span><b>" + usd(q.costCents) + "</b></div></div>" +
        (q.canEndLevel ? '<div class="ael-fine">If the game ends level, neither pays.</div>' : "") +
        (q.full ? '<div class="ael-fine">That is as much as the ticket pays; more would be a bet on ' + opp + ".</div>" : q.depthLimited ? '<div class="ael-fine">' + esc(VN) + "'s offers have " + esc(q.contracts) + " contracts right now; this is all of them.</div>" : "") +
        '<div class="ael-fine' + (q.live ? " ael-live" : "") + '">Your own order on ' + esc(VN) + (q.live ? " · live price" : "") + " · at most " + usd(q.maxCostCents) + " · " + esc(VN) + "'s fee, if any, on top</div>";
    } else if (c.loading) body = '<div class="tk-wait">Pricing from ' + esc(VN) + "'s offers…</div>";
    else if (!c.spend && !c.err) body = '<div class="tk-wait">' + (held ? "Add more: pick an amount." : "Pick an amount.") + "</div>";
    const err = c.err ? '<div class="ael-fine ael-err">' + esc(c.err) + "</div>" : "";
    // beside a cash out this is the second choice, so its button is the quiet one; a ticket that already holds the other team shows no button until an amount is picked
    const go = held && !c.spend && !c.other && !c.busy ? "" : '<button type="button" class="ael-go' + (alone ? "" : " ael-quiet") + (c.busy ? " ael-busy" : "") + '" data-cgo="1"' + (c.busy || !q ? " disabled" : "") + ">" + (c.busy ? "Buying on " + esc(VN) + "…" : q ? "Buy " + opp + " · " + usd(q.costCents) : "Buy " + opp) + "</button>";
    return h + '<div class="tk-amts">' + picks + other + "</div>" + body + err + go + "</div>";
  };

  // ---- the portfolio ----
  const posHead = (p) => {
    const parlay = p.reason === "parlay";
    const sold = p.lock && p.lock.status === "open" && p.lock.memberSale && p.lock.memberSale.soldContracts > 0 ? p.lock.memberSale.soldContracts : 0;
    const tm = p.ticker ? timing(p) : null;
    const legs = p.legs || [];
    const name = parlay ? esc((legs.length ? legs.length + "-leg " : "") + "Combo") : esc(p.side || "Position") + "<small>to win</small>";
    const live = isLive(p);
    const evt = parlay ? (legs.length ? esc(legs.map((l) => nickOf(l.side)).join(" · ")) : esc(p.event || "")) : "<b>" + esc(opponentWords(p.side, p.event)) + "</b>" + (live ? ' <span class="nb">· <span class="live-tag"><i></i>Live</span></span>' : p.startsIso ? ' <span class="nb">· ' + esc(fmtAt(p.startsIso)) + "</span>" : "");
    const w = p.ticker && !(p.lock && p.lock.status !== "closed") ? worthOf(p) : null;
    // a combo has no book: what it has done since it was bought is the firms' price for it, once the row has one, against what it cost
    let sinceC = w ? w.since : 0;
    if (p.combo) { const st = stateOf(posKey(p)); const t = !(p.lock && p.lock.status !== "closed") && st.quote && st.quote.ok ? tierOf(st) : null; sinceC = t && isWhole(p, t) && p.costCents != null ? outcomes(t).cash - p.costCents : 0; }
    const since = sinceC ? '<span class="since ' + (sinceC > 0 ? "up" : "dn") + '">' + sinceWords(sinceC) + "</span>" : "";
    return '<div class="pos-h">' + (parlay ? PARLAY_MARK : markHtml(p.side)) + '<div class="pos-t"><div class="name">' + name + '</div><div class="evt">' + evt + '</div></div><div class="pays"><small>pays</small>' + usd(p.payoutCents) + since + "</div></div>";
  };
  // the figures behind the row, as the first Details rows: the position in one line (contracts, what was sold, the average, a parlay's
  // multiplier), then the lock window; never on the closed row, never at the top of the open panel, where they pushed the offer down
  const positionRows = (p) => {
    if (!p.ticker) return "";
    const parlay = p.reason === "parlay";
    const sold = p.lock && p.lock.status === "open" && p.lock.memberSale && p.lock.memberSale.soldContracts > 0 ? p.lock.memberSale.soldContracts : 0;
    const bits = ["<b>" + p.contracts + "</b> contracts"];
    if (sold) bits.push("<b>" + sold + "</b> locked");
    if (p.costCents != null) bits.push("paid " + usd(p.costCents) + (p.entryCents != null ? " (avg " + cents(p.entryCents) + ")" : ""));
    else if (p.entryCents != null) bits.push("avg " + cents(p.entryCents));
    const w = !sold && !(p.lock && p.lock.status !== "closed") ? worthOf(p) : null;
    if (parlay && p.multiplier) bits.push((Math.round(p.multiplier * 100) / 100) + "× payout");
    // a parlay whose legs carry no dates: the ticket's own date, which STX sets to its last leg; legs with dates show them in the list
    if (parlay && p.startsIso && !(p.legs || []).some((l) => l.startsIso)) bits.push("last leg " + esc(fmtAt(p.startsIso)));
    let rows = '<div class="ael-dl">Position</div><div class="ael-dv">' + bits.join(" · ") + "</div>";
    // what it is worth now is its own short line; when it can be locked is in the lock's full sheet, and under the button when there is a deadline
    if (w) rows += '<div class="ael-dl">Worth</div><div class="ael-dv"><b>' + usd(w.worth) + "</b> at " + esc(VN) + "'s " + cents(w.px) + (w.bid ? " bid" : " last trade") + (w.since ? " · " + sinceWords(w.since) : "") + "</div>";
    return rows;
  };
  const windowWords = (p) => S.inPlay ? (isLive(p) ? (p.combo ? "While a leg is on" : "While the game is on") : "Before or during the game") : "Until " + cutoffClock(p);
  const cutoffClock = (p) => esc(fmtClock(Date.parse(p.startsIso) - (S.cutoff || 45) * 60000));
  const patchPos = (el, p) => {
    if (!el.firstChild) el.innerHTML = '<div class="pos-h-wrap"></div><div class="ael-row"></div>';
    el.classList.toggle("muted", !p.ticker);
    setHtml(el.querySelector(".pos-h-wrap"), posHead(p));
    putRow(el.querySelector(".ael-row"), p);
  };
  const BAL = esc(VN) + (CFG.demo ? " demo balance" : " balance");
  const balanceHtml = () => {
    const a = S.account;
    if (!a) return '<div class="bal"><span>' + BAL + "</span>" + '<span class="sk" style="width:90px;height:18px"></span></div>';
    if (a.balanceScope === false) return '<div class="bal"><span>' + BAL + '</span><span>not shared with this page yet</span><span class="r"><button type="button" class="lnk" id="reconnect">Reconnect to show it</button></span></div>';
    const b = a.balance || {};
    const pulse = Date.now() - S.pulse < 2000 ? " pulse" : "";
    const delta = S.delta && Date.now() - S.delta.at < 6000 ? '<span class="delta' + (S.delta.cents < 0 ? " neg" : "") + '">' + signed(S.delta.cents) + "</span>" : "";
    return '<div class="bal"><span class="fig' + pulse + '">' + BAL + ' <b id="bal-fig">' + (b.accountCents != null ? usd(b.accountCents) : "n/a") + "</b>" + delta + "</span>" + (b.availableCents != null && b.availableCents !== b.accountCents ? '<span class="av">available ' + usd(b.availableCents) + "</span>" : "") + '<span class="r" id="bal-at"></span></div>';
  };
  const stampBalance = () => { const a = document.getElementById("bal-at"); if (a) a.textContent = S.acctAt ? "updated " + ago(S.acctAt) : ""; };
  const paintBalance = () => { const el = document.getElementById("bal"); if (el && setHtml(el, balanceHtml())) { const rc = document.getElementById("reconnect"); if (rc) rc.onclick = () => void connect(); } stampBalance(); };
  // the balance after a lock or a buy-back: the figure counts from where it was to where it is, a signed badge beside it for a few seconds
  const creditBalance = (cents) => {
    const a = S.account, b = a && a.balance;
    if (!b || b.accountCents == null || !cents) return;
    S.delta = { cents, at: Date.now() }; S.pulse = Date.now();
    paintBalance();
    const fig = document.getElementById("bal-fig");
    const to = b.accountCents, from = to - cents, t0 = performance.now(), ms = 650;
    const step = (t) => { const k = Math.min(1, (t - t0) / ms), e = 1 - Math.pow(1 - k, 3); if (fig && fig.isConnected) fig.textContent = usd(Math.round(from + (to - from) * e)); if (k < 1) requestAnimationFrame(step); };
    if (fig) requestAnimationFrame(step);
    setTimeout(() => { S.delta = null; paintBalance(); }, 6200);
  };
  // the three steps: the empty portfolio's words (and the top of How it works, in the page's own HTML)
  const TSTEPS = '<ol class="tsteps"><li><span><b>Buy a side</b> on ' + esc(VN) + "</span></li><li><span><b>Tap Lock in</b> here</span></li><li><span><b>Keep the floor</b>, win or lose</span></li></ol>";
  const skeleton = (n) => { let h = ""; for (let i = 0; i < n; i++) h += '<div class="skrow"><div class="sk a"></div><div class="sk b"></div><div class="sk c"></div></div>'; return h; };
  const portfolioScaffold = () => {
    main.innerHTML = '<h1 class="pg">Portfolio</h1>' + '<div id="bal"></div><div id="notes"></div><div id="grp-live" class="rows"></div><h2 class="grp" id="grp-rest-h" hidden>Cannot be locked in</h2><div id="grp-rest" class="rows"></div><div id="empty"></div><div class="status" id="pos-at"></div>';
    paintBalance();
  };
  const paintNotes = () => {
    const el = document.getElementById("notes");
    if (S.screen !== "portfolio" || !el) return;
    let notes = "";
    if (S.flashOk && Date.now() < S.flashOkUntil) notes += '<div class="note ok">' + esc(S.flashOk) + "</div>";
    if (S.posErr) notes += '<div class="note err">' + esc(S.posErr) + "</div>";
    if (S.leftOpen) notes += '<div class="note err"><p>' + esc(S.leftOpen) + '</p><button type="button" class="x" id="left-open-x" aria-label="Dismiss">×</button></div>';
    notes += termsHtml();
    if (setHtml(el, notes)) {
      const ta = document.getElementById("terms-go"); if (ta) ta.onclick = () => void acceptTerms();
      const lx = document.getElementById("left-open-x"); if (lx) lx.onclick = () => { S.leftOpen = null; paintNotes(); };
    }
  };
  const syncPortfolio = () => {
    if (S.screen !== "portfolio") return;
    paintBalance();
    const list = S.positions;
    // both groups: a live game (or a live leg) first, then whatever starts next; the venue's own order breaks ties
    const byStart = (a, b) => (isLive(b) - isLive(a)) || (Date.parse(nextStartOf(a) || 0) || 0) - (Date.parse(nextStartOf(b) || 0) || 0);
    const live = list.filter((p) => p.ticker && p.lock && p.lock.status !== "closed").sort(byStart);
    const offer = list.filter((p) => p.ticker && !(p.lock && p.lock.status !== "closed") && !timing(p)).sort(byStart);
    const rest = list.filter((p) => !p.ticker || (!(p.lock && p.lock.status !== "closed") && timing(p)));
    paintNotes();
    syncList(document.getElementById("grp-live"), live.concat(offer), posKey, "pos", patchPos);
    document.getElementById("grp-rest-h").hidden = !rest.length;
    syncList(document.getElementById("grp-rest"), rest, posKey, "pos", patchPos);
    const empty = document.getElementById("empty");
    if (setHtml(empty, list.length ? "" : S.posAt ? '<div class="empty">' + TSTEPS + "<p>No open positions in your " + esc(VN) + ' account yet · <a href="#games" data-tab="games">see the games</a> · <a href="#" id="empty-how">how it works</a></p></div>' : skeleton(3))) {
      empty.querySelectorAll("[data-tab]").forEach((a) => { a.onclick = (e) => { e.preventDefault(); showTab("games"); }; });
      const eh = document.getElementById("empty-how"); if (eh) eh.onclick = (e) => { e.preventDefault(); openHow(); };
    }
    setHtml(document.getElementById("pos-at"), S.posAt ? "Positions updated " + esc(ago(S.posAt)) : "");
    offer.forEach((p) => void quoteFor(p, false));
  };

  // ---- the games ----
  const gameKey = (g) => g.event + "|" + g.startIso;
  // the heading the games that are on sit under: it sorts ahead of every date
  const LIVE_DAY = "0-live";
  const gamesScaffold = () => {
    // with the buy ticket on (CFG.buy) a row is the club and its price: no chips, so no line above them and nothing to explain
    // without it: one line, and what the two chips mean behind the ? beside the heading
    main.innerHTML = (CFG.buy ? '<h1 class="pg">Games</h1>' : '<h1>Games<button type="button" class="qm" id="g-help" aria-expanded="false" aria-label="What bid and floor mean">' + INFO + "</button></h1>" + '<p class="sub" id="g-sub">Buy a side on ' + esc(VN) + ". It lands here with its Lock in line.</p>" + '<p class="sub help" id="g-help-p" hidden><b>Bid</b> is ' + esc(VN) + "'s best bid right now. <b>Floor</b> is what a Max floor lock keeps per contract on a loss.</p>") + '<div class="gctl none" id="gctl"><div class="gmode" id="gmode" role="group" aria-label="One game or a combo"></div><div class="gbar" id="gbar" role="group" aria-label="League"></div></div><div id="glist"></div><div id="gmore"></div><div class="status" id="g-at"></div><div class="slip" id="gslip"></div><div class="slip-pad"></div>';
    const h = document.getElementById("g-help"), hp = document.getElementById("g-help-p");
    if (h && hp) h.onclick = () => { hp.hidden = !hp.hidden; h.setAttribute("aria-expanded", String(!hp.hidden)); };
  };
  const leagueWord = (l) => String(l || "").toUpperCase();

  // ---- the buy ticket (only when the service says it is on: G.buy.on) ----
  // One ticket open at a time, under the side it buys. The member names an amount; the service answers with what the venue's
  // offers give for it; the tap sends back what was shown, and the service sends that order or answers with the new price.
  const BUYS = new Map();
  const buyCfg = () => (S.games && S.games.buy && S.games.buy.on ? S.games.buy : null);
  const buyState = (ticker) => { let b = BUYS.get(ticker); if (!b) { b = { open: false, spend: 0, other: "", quote: null, quoteAt: 0, loading: false, err: null, errCode: null, busy: false, moved: false, done: null, details: false, seq: 0, rule: { open: false, back: false, stop: null } }; BUYS.set(ticker, b); } return b; };
  const buyWords = (r) => (r && r.ok ? words(r.json, VN + " could not be reached.") : "The service could not be reached.");
  const dollars = (c) => (c % 100 === 0 ? "$" + (c / 100).toLocaleString("en-US") : usd(c));
  const buyQuote = async (s, quiet) => {
    const b = buyState(s.ticker);
    if (!b.spend || b.busy) return;
    const seq = ++b.seq;
    if (!quiet) { b.loading = true; b.err = null; b.errCode = null; syncGames(); }
    const r = await api("/api/shadow/member/buy/quote?ticker=" + encodeURIComponent(s.ticker) + "&spend=" + b.spend);
    if (seq !== b.seq || b.busy) return;
    b.loading = false; b.quoteAt = Date.now();
    if (r.ok && r.json && r.json.ok) { b.quote = r.json.buy; b.err = null; b.errCode = null; }
    else { b.quote = null; b.err = buyWords(r); b.errCode = (r.json && (r.json.code || r.json.error)) || null; }
    syncGames();
  };
  const buyOpen = (s) => {
    const cfg = buyCfg(); if (!cfg) return;
    const b = buyState(s.ticker);
    const was = b.open;
    BUYS.forEach((x) => { if (!x.busy) { x.open = false; x.done = null; } });
    b.open = !was;
    if (b.open) { b.moved = false; if (!b.spend) b.spend = cfg.picksCents[0]; void buyQuote(s, false); }
    syncGames();
  };
  const buySetSpend = (s, centsOrNull) => {
    const b = buyState(s.ticker);
    b.moved = false;
    if (centsOrNull == null) { b.spend = 0; b.quote = null; b.err = null; b.errCode = null; b.seq++; b.loading = false; syncGames(); return; }
    b.spend = centsOrNull; b.quote = null; void buyQuote(s, false);
  };
  let otherT = 0;
  const buyOther = (s, raw) => {
    const cfg = buyCfg(); if (!cfg) return;
    const b = buyState(s.ticker);
    b.other = raw;
    clearTimeout(otherT);
    otherT = setTimeout(() => {
      const t = String(b.other || "").trim().replace(/^\$/, "");
      if (!t) { buySetSpend(s, null); return; }
      if (!/^\d{1,5}(\.\d{1,2})?$/.test(t)) { b.spend = 0; b.quote = null; b.seq++; b.loading = false; b.err = "Enter an amount in dollars, like 20 or 12.50."; b.errCode = null; syncGames(); return; }
      const parts = t.split(".");
      const c = Number(parts[0]) * 100 + (parts[1] ? Number((parts[1] + "0").slice(0, 2)) : 0);
      if (c < cfg.minOrderCents || c > cfg.maxOrderCents) { b.spend = 0; b.quote = null; b.seq++; b.loading = false; b.err = "One order here is from " + dollars(cfg.minOrderCents) + " to " + dollars(cfg.maxOrderCents) + "."; b.errCode = null; syncGames(); return; }
      buySetSpend(s, c);
    }, 450);
  };
  const buyNow = async (s) => {
    const b = buyState(s.ticker);
    const q = b.quote;
    if (b.busy || !q || !b.spend) return;
    b.busy = true; b.err = null; b.errCode = null; b.moved = false; b.seq++; syncGames();
    const rule = withBuyAsk(q.rulePlan, b.rule);
    const r = await api("/api/shadow/member/buy", "POST", Object.assign({ ticker: s.ticker, spendCents: b.spend, shown: { venueContracts: q.venueContracts, limitPriceCents: q.limitPriceCents } }, rule ? { rule: rule } : {}));
    b.busy = false;
    if (r.ok && r.json && r.json.ok) {
      const d = r.json.buy || {};
      b.done = Object.assign({ partial: !!r.json.partial, leftOpen: r.json.leftOpen || null, rule: r.json.rule || null, ruleError: r.json.ruleError || null }, d); b.quote = null; b.other = ""; b.spend = 0; b.rule = { open: false, back: false, stop: null };
      // the row says Held at once; the list itself is read again a moment later
      const row = ((S.games && S.games.games) || []).find((x) => x.ticker === s.ticker);
      if (row) row.held = true;
      syncGames();
      // the ticket has folded to its receipt and the game may have moved up its day (held games come first): the receipt stays in view
      const gel = Array.from(document.querySelectorAll("#glist .game")).find((el) => el.getAttribute("data-k") === gameKey(s));
      const receipt = gel && gel.querySelector(".ticket.done");
      if (receipt && receipt.scrollIntoView) { const box = receipt.getBoundingClientRect(); if (box.top < 160 || box.bottom > window.innerHeight) receipt.scrollIntoView({ block: "center" }); }
      toast("Bought <b>" + esc(d.boughtContracts) + "</b> " + esc(nickOf(d.side || s.side)) + " · <b>" + usd(d.costCents || 0) + "</b> from your " + esc(VN) + " balance");
      setTimeout(() => void loadPositions(true), 1200);
      setTimeout(() => { void loadAccount(true).then(() => creditBalance(-((d.costCents || 0) + (d.feeCents || 0)))); }, 1200);
      setTimeout(() => void loadGames(), 1800);
      void loadHistory();
      return;
    }
    if (r.ok && r.json && r.json.code === "price_moved" && r.json.buy) { b.quote = r.json.buy; b.quoteAt = Date.now(); b.moved = true; syncGames(); return; }
    b.err = buyWords(r); b.errCode = (r.json && (r.json.code || r.json.error)) || null;
    // the ticket prices again by itself, unless the order may still be open at the venue: then the words stay
    if (b.errCode === "not_filled") { b.quote = null; if (!(r.json && r.json.leftOpen)) void buyQuote(s, true); }
    syncGames();
  };
  const ticketHtml = (s) => {
    const cfg = buyCfg();
    const b = BUYS.get(s.ticker);
    if (!b || !(b.open || b.done) || comboMode()) return "";
    const v = s.venue || {};
    const nick = esc(nickOf(s.side));
    if (b.done) {
      const d = b.done;
      return '<div class="ticket done"><div class="tk-h"><b>' + TICK + "Bought " + esc(d.boughtContracts) + " " + nick + " to win</b><span>" + cents(d.avgPriceCents) + " each · " + usd(d.costCents || 0) + (d.feeCents ? " · " + esc(VN) + " fee " + usd(d.feeCents) : "") + "</span></div>" +
        (d.partial ? '<div class="ael-fine">' + esc(VN) + " filled " + esc(d.boughtContracts) + " of " + esc(d.requestedContracts) + " at this price" + (d.leftOpen ? ". " + esc(d.leftOpen) : "; the rest was cancelled.") + "</div>" : "") +
        '<div class="ael-fine">Pays <b>' + usd(d.payoutCents || 0) + "</b> if " + nick + " win.</div>" + withBuyDone(d) +
        '<div class="ael-leave-acts"><button type="button" class="ael-go" data-tab="portfolio">' + (d.rule ? "See it on Portfolio" : "Lock it in on Portfolio") + '</button><button type="button" class="ael-go ael-quiet" data-bx="' + esc(s.ticker) + '">Done</button></div></div>';
    }
    if (!cfg) return "";
    const a = S.account && S.account.balance;
    const avail = b.quote && b.quote.availableCents != null ? b.quote.availableCents : a && a.availableCents != null ? a.availableCents : null;
    const picks = cfg.picksCents.map((c) => '<button type="button" class="tk-amt" data-amt="' + c + '" aria-pressed="' + (b.spend === c && !b.other) + '"' + (b.busy ? " disabled" : "") + ">" + dollars(c) + "</button>").join("");
    const other = '<label class="tk-other' + (b.other ? " on" : "") + '"><span>$</span><input type="text" inputmode="decimal" autocomplete="off" maxlength="8" placeholder="Other" aria-label="Another amount, in dollars" data-other="' + esc(s.ticker) + '" value="' + esc(b.other) + '"' + (b.busy ? " disabled" : "") + "></label>";
    let body = "", more = "";
    const q = b.quote;
    if (q) {
      body = (b.moved ? '<div class="ael-fine ael-warn">' + esc(VN) + "'s offers moved; nothing was sent. This is the price now.</div>" : "") +
        '<div class="ael-lr"><span class="ael-l">You get</span><b>' + esc(q.contracts) + ' contracts <span class="ael-dim">about ' + cents(q.avgCentsPerDollar) + " each</span></b></div>" +
        '<div class="ael-lr ael-last ael-hero"><span class="ael-l">Pays if ' + nick + " win</span><b>" + usd(q.payoutCents) + "</b></div>" +
        (q.depthLimited ? '<div class="ael-fine">' + esc(VN) + "'s offers cover " + esc(q.contracts) + " contracts right now; this is all of them.</div>" : "") +
        // the game is on: the price moves, the order shown is still the most it can cost, and the venue may hold it first
        (q.live ? '<div class="ael-fine ael-live">Live price · never more than shown' + (Number(q.inPlayDelaySec) > 0 ? " · " + esc(VN) + " hold " + Number(q.inPlayDelaySec) + "s" : "") + "</div>" : "");
      // what the order is, to the cent, and what a lock would then keep: one tap away, never in the way of the button
      more = '<div class="tk-more"><button type="button" class="ael-tg" data-btg="' + esc(s.ticker) + '" aria-expanded="' + !!b.details + '">Details' + TGC + "</button></div>" +
        (b.details ? '<div class="ael-details"><div class="ael-drows">' +
          '<div class="ael-dl">Cost</div><div class="ael-dv"><b>' + usd(q.costCents) + "</b>" + (q.maxCostCents > q.costCents ? ", never more than " + usd(q.maxCostCents) : "") + "</div>" +
          '<div class="ael-dl">Order</div><div class="ael-dv">One limit order in your own ' + esc(VN) + " account, at the price shown or better. " + esc(VN) + "'s own fee, if any, is on top.</div>" +
          (q.lockFloorCents != null ? '<div class="ael-dl">Lock in</div><div class="ael-dv">A Max floor lock at ' + esc(VN) + "'s bids now would keep <b>" + usd(q.lockFloorCents) + "</b> of it if " + nick + " lose.</div>" : "") +
          (v.url ? '<div class="ael-dl">Or</div><div class="ael-dv"><a href="' + esc(v.url) + '" target="_blank" rel="noopener">buy on ' + esc(VN) + OUT + "</a></div>" : "") +
          "</div></div>" : "");
    } else if (b.loading) body = '<div class="tk-wait">Pricing from ' + esc(VN) + "'s offers…</div>";
    else if (!b.spend && !b.err) body = '<div class="tk-wait">Pick an amount.</div>';
    const err = b.err ? '<div class="ael-fine ael-err">' + esc(b.err) + (b.errCode === "terms_not_accepted" ? ' <a href="#" data-tab="portfolio">Open Portfolio</a>' : "") + "</div>" : "";
    const go = '<button type="button" class="ael-go' + (b.busy ? " ael-busy" : "") + '" data-bgo="' + esc(s.ticker) + '"' + (b.busy || !q ? " disabled" : "") + ">" + (b.busy ? (q && q.live && Number(q.inPlayDelaySec) > 0 ? "In " + esc(VN) + "'s " + Number(q.inPlayDelaySec) + "s in-play hold…" : "Buying on " + esc(VN) + "…") : q ? "Buy " + esc(q.contracts) + " · " + usd(q.costCents) : "Buy") + "</button>";
    return '<div class="ticket"><div class="tk-h"><b>Buy ' + nick + " to win</b>" + (avail != null ? "<span>" + usd(avail) + " available</span>" : "") + "</div>" +
      '<div class="tk-amts">' + picks + other + "</div>" + body + err + (q ? withBuyHtml(q.rulePlan, b.rule, 'data-brule="' + esc(s.ticker) + '"') : "") +
      '<div class="ael-leave-acts">' + go + '<button type="button" class="ael-go ael-quiet" data-bx="' + esc(s.ticker) + '"' + (b.busy ? " disabled" : "") + ">Cancel</button></div>" + more + "</div>";
  };
  const bindTickets = (gel, g) => {
    const side = (t) => g.sides.find((x) => x.ticker === t);
    gel.querySelectorAll("[data-buy]").forEach((el) => { el.onclick = () => { const s = side(el.getAttribute("data-buy")); if (s) buyOpen(s); }; });
    gel.querySelectorAll("[data-pick]").forEach((el) => { el.onclick = () => { const s = side(el.getAttribute("data-pick")); if (s) comboPick(s); }; });
    gel.querySelectorAll("[data-bx]").forEach((el) => { el.onclick = () => { const b = BUYS.get(el.getAttribute("data-bx")); if (b && !b.busy) { b.open = false; b.done = null; b.err = null; b.errCode = null; b.moved = false; syncGames(); } }; });
    gel.querySelectorAll("[data-bgo]").forEach((el) => { el.onclick = () => { const s = side(el.getAttribute("data-bgo")); if (s) void buyNow(s); }; });
    gel.querySelectorAll("[data-btg]").forEach((el) => { el.onclick = () => { const b = BUYS.get(el.getAttribute("data-btg")); if (b) { b.details = !b.details; syncGames(); } }; });
    gel.querySelectorAll("[data-brule]").forEach((el) => { el.onclick = () => { const b = BUYS.get(el.getAttribute("data-brule")); if (b && !b.busy) { b.rule.open = !b.rule.open; syncGames(); } }; });
    gel.querySelectorAll(".ticket").forEach((tk) => {
      const inp = tk.querySelector("[data-other]");
      const s = inp ? side(inp.getAttribute("data-other")) : null;
      if (!s) return;
      tk.querySelectorAll("[data-amt]").forEach((el) => { el.onclick = () => { const b = buyState(s.ticker); b.other = ""; clearTimeout(otherT); buySetSpend(s, Number(el.getAttribute("data-amt"))); }; });
      inp.oninput = () => buyOther(s, inp.value);
      withBuyBind(tk, buyState(s.ticker).rule, () => buyState(s.ticker).busy, syncGames);
    });
  };
  // ---- building a combo (only when the service says combos are live: G.combo.on) ----
  // Combo mode turns each side's button into a pick. The slip at the foot holds the picks and the stake; the service asks the
  // venue's firms and the slip shows what they answer. The tap sends back the amount shown: that price or better, or nothing.
  const CB = { on: false, picks: [], spend: 0, other: "", q: null, loading: false, err: null, errCode: null, busy: false, moved: false, lapsed: false, done: null, seq: 0, polling: false, rule: { open: false, back: false, stop: null } };
  const comboCfg = () => (buyCfg() && S.games.combo && S.games.combo.on ? S.games.combo : null);
  const comboMode = () => !!(comboCfg() && CB.on);
  const comboPicked = (ticker) => CB.picks.some((p) => p.ticker === ticker);
  const comboReady = () => { const c = comboCfg(); return !!c && CB.picks.length >= c.minLegs && CB.spend > 0; };
  // the request the slip was showing is let go at the venue, so no firm is left pricing a slip that has changed
  const comboLetGo = () => { const q = CB.q; CB.q = null; CB.moved = false; CB.lapsed = false; CB.seq++; CB.loading = false; if (q && q.rfqId) void api("/api/shadow/member/combo/cancel", "POST", { rfqId: q.rfqId }); };
  const comboAsk = async () => {
    if (!comboReady() || CB.busy) return;
    const seq = ++CB.seq;
    CB.loading = true; CB.err = null; CB.errCode = null; CB.lapsed = false; CB.q = null; syncGames();
    const r = await api("/api/shadow/member/combo/quote", "POST", { legs: CB.picks.map((p) => p.ticker), stakeCents: CB.spend });
    if (seq !== CB.seq) return;
    CB.loading = false;
    if (r.ok && r.json && r.json.ok) CB.q = r.json.combo;
    else { CB.err = buyWords(r); CB.errCode = (r.json && (r.json.code || r.json.error)) || null; }
    syncGames();
  };
  let comboT = 0;
  const comboChanged = () => {
    clearTimeout(comboT);
    CB.done = null; CB.err = null; CB.errCode = null;
    comboLetGo();
    if (comboReady()) { CB.loading = true; comboT = setTimeout(() => void comboAsk(), 350); }
    syncGames();
  };
  const comboPick = (s) => {
    const c = comboCfg(); if (!c || CB.busy) return;
    const k = gameKey(s);
    if (comboPicked(s.ticker)) CB.picks = CB.picks.filter((p) => p.ticker !== s.ticker);
    else {
      // one pick per game: the other side of the same game is replaced
      const rest = CB.picks.filter((p) => p.game !== k);
      if (rest.length >= c.maxLegs) { toast("A combo takes up to <b>" + esc(c.maxLegs) + "</b> picks"); return; }
      CB.picks = rest.concat([{ ticker: s.ticker, side: s.side, game: k }]);
      if (!CB.spend && !CB.other) CB.spend = buyCfg().picksCents[0];
    }
    comboChanged();
  };
  const comboSetMode = (on) => {
    if (CB.busy || CB.on === on) return;
    CB.on = on;
    BUYS.forEach((x) => { if (!x.busy) { x.open = false; x.done = null; } });
    if (on) comboChanged();
    else { clearTimeout(comboT); comboLetGo(); syncGames(); }
  };
  const comboClear = () => { if (CB.busy) return; CB.picks = []; CB.other = ""; CB.rule = { open: false, back: false, stop: null }; comboChanged(); };
  const comboSpend = (centsOrNull) => { CB.spend = centsOrNull == null ? 0 : centsOrNull; comboChanged(); };
  const comboOther = (raw) => {
    const cfg = buyCfg(); if (!cfg) return;
    CB.other = raw;
    clearTimeout(otherT);
    otherT = setTimeout(() => {
      const t = String(CB.other || "").trim().replace(/^\$/, "");
      if (!t) { comboSpend(null); return; }
      const bad = (m) => { CB.spend = 0; comboChanged(); CB.err = m; syncGames(); };
      if (!/^\d{1,5}(\.\d{1,2})?$/.test(t)) { bad("Enter an amount in dollars, like 20 or 12.50."); return; }
      const parts = t.split(".");
      const c = Number(parts[0]) * 100 + (parts[1] ? Number((parts[1] + "0").slice(0, 2)) : 0);
      if (c < cfg.minOrderCents || c > cfg.maxOrderCents) { bad("One order here is from " + dollars(cfg.minOrderCents) + " to " + dollars(cfg.maxOrderCents) + "."); return; }
      comboSpend(c);
    }, 450);
  };
  // the firms' answer can move while the slip is open: it is read again every few seconds, and a request that has run out says so
  const comboPoll = async () => {
    if (S.screen !== "games" || !comboMode() || !CB.q || CB.busy || CB.done || CB.polling || CB.loading) return;
    const q = CB.q;
    if (Date.parse(q.untilIso) <= Date.now()) { CB.q = null; CB.lapsed = true; syncGames(); return; }
    CB.polling = true;
    const seq = CB.seq;
    const r = await api("/api/shadow/member/combo/quote?rfq=" + encodeURIComponent(q.rfqId));
    CB.polling = false;
    if (seq !== CB.seq || CB.busy) return;
    if (r.ok && r.json && r.json.ok) CB.q = r.json.combo;
    else if (r.ok && r.json && r.json.code === "quote_lapsed") { CB.q = null; CB.lapsed = true; }
    syncGames();
  };
  const comboBuy = async () => {
    const q = CB.q;
    if (CB.busy || !q || !q.best) return;
    CB.busy = true; CB.err = null; CB.errCode = null; CB.moved = false; CB.seq++; syncGames();
    const rule = withBuyAsk(q.rulePlan, CB.rule);
    const r = await api("/api/shadow/member/combo/buy", "POST", Object.assign({ rfqId: q.rfqId, amount: q.best.amount }, rule ? { rule: rule } : {}));
    CB.busy = false;
    if (r.ok && r.json && r.json.ok) {
      const d = r.json.buy || {};
      CB.done = Object.assign({ partial: !!r.json.partial, leftOpen: r.json.leftOpen || null, legs: CB.picks.length, rule: r.json.rule || null, ruleError: r.json.ruleError || null }, d); CB.q = null; CB.picks = []; CB.other = ""; CB.rule = { open: false, back: false, stop: null };
      syncGames();
      setTimeout(() => void loadPositions(true), 1200);
      setTimeout(() => { void loadAccount(true).then(() => creditBalance(-((d.costCents || 0) + (d.feeCents || 0)))); }, 1200);
      void loadHistory();
      return;
    }
    const j = (r.ok && r.json) || {};
    const code = j.code || j.error || null;
    // the request is still open at the venue only when the answer carries it; otherwise the slip asks again
    CB.q = j.build || null;
    if (code === "price_moved" && j.build) { CB.moved = true; syncGames(); return; }
    CB.err = buyWords(r); CB.errCode = code;
    syncGames();
  };
  const slipHtml = () => {
    const c = comboCfg(), cfg = buyCfg();
    if (!c || !cfg || !CB.on) return "";
    if (CB.done) {
      const d = CB.done;
      return '<div class="ticket done"><div class="tk-h"><b>' + TICK + "Bought a " + esc(d.legs) + "-leg combo</b><span>" + usd(d.costCents || 0) + (d.feeCents ? " · " + esc(VN) + " fee " + usd(d.feeCents) : "") + "</span></div>" +
        '<div class="ael-fine">' + esc((d.picks || []).map(nickOf).join(" + ")) + "</div>" +
        (d.partial ? '<div class="ael-fine">' + esc(VN) + " filled " + esc(d.boughtContracts) + " of " + esc(d.requestedContracts) + " at this price" + (d.leftOpen ? ". " + esc(d.leftOpen) : "; the rest was cancelled.") + "</div>" : "") +
        '<div class="ael-fine">Pays <b>' + usd(d.payoutCents || 0) + "</b> if all " + esc(d.legs) + " win.</div>" + withBuyDone(d) +
        '<div class="ael-leave-acts"><button type="button" class="ael-go" data-tab="portfolio">See it on Portfolio</button><button type="button" class="ael-go ael-quiet" data-cx="1">Done</button></div></div>';
    }
    const n = CB.picks.length;
    if (!n) return "";
    const a = S.account && S.account.balance;
    const avail = CB.q && CB.q.availableCents != null ? CB.q.availableCents : a && a.availableCents != null ? a.availableCents : null;
    const chips = CB.picks.map((p) => '<button type="button" class="slip-pk" data-unpick="' + esc(p.ticker) + '" aria-label="Take ' + esc(p.side) + ' out"' + (CB.busy ? " disabled" : "") + ">" + esc(nickOf(p.side)) + "<i>×</i></button>").join("");
    const head = '<div class="tk-h"><b>Combo · ' + n + (n === 1 ? " pick" : " picks") + "</b>" + (avail != null ? "<span>" + usd(avail) + " available</span>" : "") + '</div><div class="slip-pks">' + chips + "</div>";
    const clear = '<button type="button" class="ael-go ael-quiet" data-cx="1"' + (CB.busy ? " disabled" : "") + ">Clear</button>";
    if (n < c.minLegs) return '<div class="ticket">' + head + '<div class="tk-wait">Add ' + (c.minLegs - n === 1 ? "one more game" : (c.minLegs - n) + " more games") + ". A combo is " + esc(c.minLegs) + " to " + esc(c.maxLegs) + ' picks and pays only if all of them win.</div><div class="ael-leave-acts">' + clear + "</div></div>";
    const picks = cfg.picksCents.map((x) => '<button type="button" class="tk-amt" data-camt="' + x + '" aria-pressed="' + (CB.spend === x && !CB.other) + '"' + (CB.busy ? " disabled" : "") + ">" + dollars(x) + "</button>").join("");
    const other = '<label class="tk-other' + (CB.other ? " on" : "") + '"><span>$</span><input type="text" inputmode="decimal" autocomplete="off" maxlength="8" placeholder="Other" aria-label="Another amount, in dollars" data-cother="1" value="' + esc(CB.other) + '"' + (CB.busy ? " disabled" : "") + "></label>";
    const q = CB.q, b = q && q.best;
    let body = "";
    if (b) body = (CB.moved ? '<div class="ael-fine ael-warn">' + esc(VN) + "'s price moved; nothing was sent. This is the price now.</div>" : "") +
      '<div class="ael-lr ael-last ael-hero"><span class="ael-l">Pays if all ' + n + " win</span><b>" + usd(b.payoutCents) + "</b></div>" +
      '<div class="ael-fine">Costs up to <b>' + usd(b.maxCostCents) + "</b> from your " + esc(VN) + " balance; " + esc(VN) + "'s own fee, if any, is on top. This price or better, or nothing is bought.</div>" +
      (q.live ? '<div class="ael-fine ael-live">A pick is live · the price moves' + (Number(q.inPlayDelaySec) > 0 ? " · " + esc(VN) + " hold " + Number(q.inPlayDelaySec) + "s" : "") + "</div>" : "");
    else if (CB.loading) body = '<div class="tk-wait">Asking ' + esc(VN) + "'s firms for a price…</div>";
    else if (q) body = '<div class="tk-wait">No price from ' + esc(VN) + "'s firms yet. Still asking…</div>";
    else if (!CB.spend && !CB.err) body = '<div class="tk-wait">Pick an amount.</div>';
    else if (CB.lapsed && !CB.err) body = '<div class="tk-wait">That price ran out.</div>';
    const err = CB.err ? '<div class="ael-fine ael-err">' + esc(CB.err) + (CB.errCode === "terms_not_accepted" ? ' <a href="#" data-tab="portfolio">Open Portfolio</a>' : "") + "</div>" : "";
    // with no request open and a stake named, the one button asks the firms again
    const go = !q && !CB.loading && CB.spend > 0
      ? '<button type="button" class="ael-go" data-cask="1">Ask again</button>'
      : '<button type="button" class="ael-go' + (CB.busy ? " ael-busy" : "") + '" data-cgo="1"' + (CB.busy || !b ? " disabled" : "") + ">" + (CB.busy ? (q && q.live && Number(q.inPlayDelaySec) > 0 ? "In " + esc(VN) + "'s " + Number(q.inPlayDelaySec) + "s in-play hold…" : "Buying on " + esc(VN) + "…") : b ? "Buy combo · " + usd(b.maxCostCents) : "Buy combo") + "</button>";
    return '<div class="ticket">' + head + '<div class="tk-amts">' + picks + other + "</div>" + body + err + (b ? withBuyHtml(q.rulePlan, CB.rule, 'data-crule="1"') : "") + '<div class="ael-leave-acts">' + go + clear + "</div></div>";
  };
  const syncSlip = () => {
    const el = document.getElementById("gslip");
    if (!el) return;
    // the amount field keeps its focus and caret across a repaint of the slip
    const typing = !!(document.activeElement && document.activeElement.getAttribute && document.activeElement.getAttribute("data-cother"));
    if (!setHtml(el, slipHtml())) return;
    el.querySelectorAll("[data-tab]").forEach((x) => { x.onclick = (e) => { e.preventDefault(); showTab("portfolio"); }; });
    el.querySelectorAll("[data-unpick]").forEach((x) => { x.onclick = () => { if (CB.busy) return; const t = x.getAttribute("data-unpick"); CB.picks = CB.picks.filter((p) => p.ticker !== t); comboChanged(); }; });
    el.querySelectorAll("[data-camt]").forEach((x) => { x.onclick = () => { CB.other = ""; clearTimeout(otherT); comboSpend(Number(x.getAttribute("data-camt"))); }; });
    el.querySelectorAll("[data-cx]").forEach((x) => { x.onclick = () => comboClear(); });
    el.querySelectorAll("[data-cgo]").forEach((x) => { x.onclick = () => void comboBuy(); });
    el.querySelectorAll("[data-cask]").forEach((x) => { x.onclick = () => void comboAsk(); });
    el.querySelectorAll("[data-crule]").forEach((x) => { x.onclick = () => { if (CB.busy) return; CB.rule.open = !CB.rule.open; syncGames(); }; });
    withBuyBind(el, CB.rule, () => CB.busy, syncGames);
    const inp = el.querySelector("[data-cother]");
    if (inp) {
      inp.oninput = () => comboOther(inp.value);
      if (typing && document.activeElement !== inp) { inp.focus(); try { inp.setSelectionRange(inp.value.length, inp.value.length); } catch (e) {} }
    }
  };
  const syncGames = () => {
    if (S.screen !== "games") return;
    const G = S.games;
    const glist = document.getElementById("glist");
    if (S.gamesErr) { setHtml(glist, '<div class="note err">' + esc(S.gamesErr) + "</div>"); return; }
    if (!G) { setHtml(glist, skeleton(3)); return; }
    const B = buyCfg();
    // the switch shows only where a combo can be built; picks are kept while the member looks at single games and back
    const CM = comboMode();
    const gmode = document.getElementById("gmode");
    if (gmode && setHtml(gmode, comboCfg() ? '<button type="button" data-m="single" aria-pressed="' + !CM + '">Single</button><button type="button" data-m="combo" aria-pressed="' + CM + '">Combo</button>' : "")) {
      gmode.querySelectorAll("[data-m]").forEach((b) => { b.onclick = () => comboSetMode(b.getAttribute("data-m") === "combo"); });
    }
    syncSlip();
    // the amount field keeps its focus and caret across a repaint of its row
    const focused = document.activeElement && document.activeElement.getAttribute ? document.activeElement.getAttribute("data-other") : null;
    const all = G.games || [];
    const leagues = Array.from(new Set(all.map((g) => g.league))).sort();
    // the filter is the leagues, and only when there is more than one; the count is on the tab, held sides carry their own mark
    const bar = leagues.length > 1 ? [["all", "All"]].concat(leagues.map((l) => [l, leagueWord(l)])) : [];
    const gbar = document.getElementById("gbar");
    if (gbar) gbar.hidden = !bar.length;
    if (setHtml(gbar, bar.map(([k, w]) => '<button type="button" class="f" data-f="' + esc(k) + '" aria-pressed="' + (S.gLeague === k) + '">' + esc(w) + "</button>").join(""))) {
      document.querySelectorAll("#gbar [data-f]").forEach((b) => { b.onclick = () => { S.gLeague = b.getAttribute("data-f"); S.gAll = false; syncGames(); window.scrollTo({ top: 0 }); const on = document.querySelector('#gbar [aria-pressed="true"]'); if (on && on.scrollIntoView) on.scrollIntoView({ block: "nearest", inline: "nearest" }); }; });
    }
    // the bar shows when it has something in it; the day headings stick under it, so they are told how tall it is
    const gctl = document.getElementById("gctl");
    if (gctl) { gctl.classList.toggle("none", !comboCfg() && !bar.length); document.documentElement.style.setProperty("--gctl", gctl.offsetHeight + "px"); }
    const filtered = all.filter((g) => S.gLeague === "all" || g.league === S.gLeague);
    // by game, then by day; the games that are on come first, under their own heading, whatever day they started; held games first within a day
    const byGame = new Map();
    for (const g of filtered) { const k = gameKey(g); if (!byGame.has(k)) byGame.set(k, []); byGame.get(k).push(g); }
    const games = Array.from(byGame.values()).map((sides) => { const live = sides.some((s) => s.live); return { key: gameKey(sides[0]), sides, held: sides.some((s) => s.held), live: live, day: live ? LIVE_DAY : dayKey(sides[0].startIso), startIso: sides[0].startIso }; });
    games.sort((a, b) => a.day.localeCompare(b.day) || (b.held - a.held) || Date.parse(a.startIso) - Date.parse(b.startIso) || a.key.localeCompare(b.key));
    const days = Array.from(new Set(games.map((g) => g.day)));
    const dated = days.filter((d) => d !== LIVE_DAY);
    const shownDays = S.gAll || dated.length <= 2 ? days : days.filter((d) => d === LIVE_DAY).concat(dated.slice(0, 2));
    const hidden = games.filter((g) => !shownDays.includes(g.day)).length;
    const dayItems = shownDays.map((d) => ({ day: d, games: games.filter((g) => g.day === d) }));
    if (!games.length) { setHtml(glist, '<div class="empty">' + (all.length ? "Nothing here under this filter." : "Nothing to lock in on " + esc(VN) + " right now. Games appear here once both " + esc(VN) + " and this service list them.") + "</div>"); setHtml(document.getElementById("gmore"), ""); return; }
    if (glist.firstChild && glist.firstChild.className !== "day") glist.innerHTML = "";
    syncList(glist, dayItems, (d) => d.day, "day", (el, d) => {
      if (!el.firstChild) el.innerHTML = '<div class="day-h"></div><div class="dgames"></div>';
      const [w, sub] = d.day === LIVE_DAY ? ["Live now", ""] : dayLabel(d.day);
      setHtml(el.querySelector(".day-h"), esc(w) + (sub ? "<small>" + esc(sub) + "</small>" : ""));
      syncList(el.querySelector(".dgames"), d.games, (g) => g.key, "game", (gel, g) => {
        gel.classList.toggle("held", g.held);
        const first = g.sides[0];
        const until = S.inPlay ? null : first.startIso ? Math.min(Date.parse(first.startIso) - (S.cutoff || 45) * 60000, first.untilIso ? Date.parse(first.untilIso) : Infinity) : null;
        const html = '<div class="game-h">' + (leagues.length > 1 ? '<span class="chip lg">' + esc(leagueWord(first.league)) + "</span>" : "") + "<b>" + esc(first.event) + '</b><span class="gt">' + (g.live ? '<span class="live-tag"><i></i>Live</span>' : CLOCK + esc(fmtAt(first.startIso))) + "</span>" + (until ? '<span class="until">Lock in until ' + esc(fmtClock(until)) + "</span>" : "") + '</div><div class="sides">' +
          g.sides.map((s) => {
            const v = s.venue || {};
            // with the ticket on the row is the club and the price to buy at; the bid and the floor are in the ticket's Details
            const px = B ? "" : v.bestBidCents != null ? '<span class="chip price"><small>bid</small>' + cents(v.bestBidCents) + "</span>" + (v.floorFromCents != null ? '<span class="chip floor">floor ≈ <b>' + cents(v.floorFromCents) + "</b></span>" : "") : v.lastCents != null ? '<span class="chip">last ' + cents(v.lastCents) + "</span>" : '<span class="chip">no bid yet</span>';
            const bs = BUYS.get(s.ticker);
            // with the ticket on: a button that opens it, carrying the venue's best offer; off, or with nothing to buy at, the link to the venue as before
            // in combo mode the button is a pick: any side the venue is trading, held or not (a combo is its own ticket)
            const on = CM && comboPicked(s.ticker);
            const act = CM ? (v.trading !== false ? '<button type="button" class="buy" data-pick="' + esc(s.ticker) + '" aria-pressed="' + on + '">' + (on ? TICK + "Picked" : "Add" + (v.bestAskCents != null ? " <small>" + cents(v.bestAskCents) + "</small>" : "")) + "</button>" : "") : s.held ? '<a class="have" href="#" data-tab="portfolio">' + TICK + "Held</a>" : B && v.trading !== false && v.bestAskCents != null ? '<button type="button" class="buy" data-buy="' + esc(s.ticker) + '" aria-expanded="' + !!(bs && bs.open) + '">Buy <small>' + cents(v.bestAskCents) + "</small></button>" : v.url ? '<a class="buy" href="' + esc(v.url) + '" target="_blank" rel="noopener">Buy on ' + esc(VN) + OUT + "</a>" : "";
            return '<div class="side' + (s.held ? " held" : "") + '"><span class="mk">' + markHtml(s.side, "sm") + (B ? "" : s.home === true ? '<i title="home">H</i>' : s.home === false ? '<i title="away">A</i>' : "") + '</span><div class="sn">' + esc(s.side) + (B ? "" : "<small>" + (s.opponent ? (s.home === false ? "at " : "vs ") + esc(s.opponent) : "") + "</small>") + "</div>" + (px ? '<div class="px">' + px + "</div>" : "") + act + "</div>" + ticketHtml(s);
          }).join("") + "</div>";
        if (setHtml(gel, html)) { gel.querySelectorAll("[data-tab]").forEach((a) => { a.onclick = (e) => { e.preventDefault(); showTab("portfolio"); }; }); bindTickets(gel, g); }
      });
    });
    if (setHtml(document.getElementById("gmore"), hidden ? '<button type="button" class="more" id="gmore-b">Show ' + hidden + " more " + (hidden === 1 ? "game" : "games") + " on later days</button>" : "")) { const b = document.getElementById("gmore-b"); if (b) b.onclick = () => { S.gAll = true; syncGames(); }; }
    setHtml(document.getElementById("g-at"), G.readAt ? esc(VN) + " updated " + esc(ago(Date.parse(G.readAt))) : "");
    if (focused) { const again = glist.querySelector('[data-other="' + focused.replace(/"/g, "") + '"]'); if (again && document.activeElement !== again) { again.focus(); try { again.setSelectionRange(again.value.length, again.value.length); } catch (e) {} } }
  };

  // ---- the history ----
  const histWords = (r) => {
    const nick = nickOf(r.side);
    const combo = !!(r.memberSale && r.memberSale.combo);
    if (r.status === "settled") { const won = r.result === "yes" || r.result === "win"; return ["Settled", (combo ? (won ? "All legs hit · " : "A leg missed · ") : nick + (won ? " won · " : " lost · ")) + "<b>" + usd(won ? (r.capTotalCents || r.protectedCents || 0) : (r.floorTotalCents || r.protectedCents || 0)) + "</b> all in", won ? "on" : "off"]; }
    if (r.status === "closed") { const bb = r.memberBuyBack; return ["Left early", "net <b>" + signed(r.closeNetCents || 0) + "</b>" + (bb ? " · bought back " + bb.boughtContracts + " at " + cents(bb.avgPriceCents) : ""), "off"]; }
    if (r.status === "void") return ["Void", "the game was called off; the lock stands, the riding contracts were settled by " + VN, "off"];
    if (wholeLock(r)) return [r.memberRule ? ruleTag(r.memberRule.kind) : "Locked in", combo ? "<b>" + usd(r.floorTotalCents || 0) + "</b> for the whole ticket, win or lose" : "<b>" + usd(r.floorTotalCents || 0) + "</b> back · nothing riding", "on"];
    return [r.memberRule ? ruleTag(r.memberRule.kind) : "Locked in", "<b>" + usd(r.floorTotalCents || 0) + "</b> or <b>" + usd(r.capTotalCents || 0) + "</b>", "on"];
  };
  // a lock with nothing left riding (a combo locked whole, a stop that closed the position) has no row on Portfolio: History holds it from the start
  const wholeLock = (r) => !!(r.memberSale && r.memberSale.keptContracts === 0);
  const histHead = (r) => r.memberSale && r.memberSale.combo
    ? '<div class="pos-h">' + PARLAY_MARK + '<div class="pos-t"><div class="name">' + esc((r.memberSale.combo.legs ? r.memberSale.combo.legs + "-leg " : "") + "Combo") + '</div><div class="evt"><b>' + esc(r.event || "") + "</b>" + (r.eventTimeIso ? " · last leg " + esc(fmtAt(r.eventTimeIso)) : "") + "</div></div></div>"
    : '<div class="pos-h">' + markHtml(r.side) + '<div class="pos-t"><div class="name">' + esc(r.side) + '<small>to win</small></div><div class="evt"><b>' + esc(opponentWords(r.side, r.event)) + "</b>" + (r.eventTimeIso ? " · " + esc(fmtAt(r.eventTimeIso)) : "") + "</div></div></div>";
  const histKey = (r) => "h:" + r.ticker + ":" + r.at;
  // History is everything this page did for the member, newest first: the past locks and the buys from the Games tab
  const histItems = (past) => past.map((r) => ({ k: histKey(r), at: r.at, r })).concat((S.buys || []).map((b) => ({ k: "b:" + b.ticker + ":" + b.at, at: b.at, b }))).sort((x, y) => (Date.parse(y.at) || 0) - (Date.parse(x.at) || 0));
  const buyLineHtml = (b) => (b.picks && b.picks.length
    ? '<div class="pos-h">' + PARLAY_MARK + '<div class="pos-t"><div class="name">' + esc(b.picks.length + "-leg Combo") + '</div><div class="evt"><b>' + esc(b.picks.map(nickOf).join(" + ")) + "</b>" + (b.eventTimeIso ? " · last leg " + esc(fmtAt(b.eventTimeIso)) : "") + "</div></div></div>"
    : '<div class="pos-h">' + markHtml(b.side) + '<div class="pos-t"><div class="name">' + esc(b.side) + '<small>to win</small></div><div class="evt"><b>' + esc(opponentWords(b.side, b.event)) + "</b>" + (b.eventTimeIso ? " · " + esc(fmtAt(b.eventTimeIso)) : "") + "</div></div></div>") +
    '<div class="ael-row"><div class="ael-box">' + lineHtml("off", b.byRule ? "Stake back" : "Bought", "<b>" + esc(b.contracts) + "</b> at " + cents(b.avgPriceCents) + " · <b>" + usd(b.costCents) + '</b> <span class="ael-dim">· ' + (b.coverFor ? "for a combo's last leg · " : "") + esc(fmtAt(b.at)) + "</span>", false) + "</div></div>";
  const historyScaffold = () => { main.innerHTML = '<h1 class="pg">History</h1>' + '<div id="htally"></div><div id="hlist" class="rows"></div><div id="hempty"></div>'; };
  // what the locks have done, in money, against riding every ticket out: a loss paid the floor instead of $0, a win paid the cap instead
  // of the full payout, an early leave its round trip. The record's own settled figures, summed; nothing projected.
  const tallyHtml = (past) => {
    const isWin = (r) => r.result === "yes" || r.result === "win";
    const settled = past.filter((r) => r.status === "settled" && r.protectedCents != null);
    const left = past.filter((r) => r.status === "closed");
    if (!settled.length && !left.length) return "";
    const won = settled.filter(isWin), lost = settled.filter((r) => !isWin(r));
    const kept = lost.reduce((s, r) => s + (r.protectedCents || 0), 0);
    const gaveUp = won.reduce((s, r) => s + Math.max(0, (r.nakedCents || 0) - (r.protectedCents || 0)), 0);
    const leftNet = left.reduce((s, r) => s + (r.closeNetCents || 0), 0);
    const net = kept - gaveUp + leftNet;
    const bits = [];
    if (lost.length) bits.push(lost.length + (lost.length === 1 ? " loss paid <b>" : " losses paid <b>") + usd(kept) + "</b>, not $0");
    else bits.push("no loss yet");
    if (won.length) bits.push(won.length + (won.length === 1 ? " win gave up " : " wins gave up ") + usd(gaveUp));
    if (left.length) bits.push(left.length + " left early " + signed(leftNet));
    return '<button type="button" class="tally' + (net > 0 ? " up" : "") + '" aria-expanded="' + !!S.tallyOpen + '"><span class="tl">Lock in, so far</span><span class="fig"><span class="vs">vs riding it out</span><b>' + signed(net) + "</b>" + TGC + '</span><span class="tb">vs riding it out · ' + bits.join(" · ") + "</span></button>";
  };
  const syncHistory = () => {
    if (S.screen !== "history") return;
    const hlist = document.getElementById("hlist");
    if (!S.history) { setHtml(document.getElementById("hempty"), skeleton(2)); return; }
    const past = S.history.filter((r) => r.status !== "open" || wholeLock(r));
    if (setHtml(document.getElementById("htally"), tallyHtml(past))) { const t = document.querySelector("#htally .tally"); if (t) t.onclick = () => { S.tallyOpen = !S.tallyOpen; syncHistory(); }; }
    const items = histItems(past);
    setHtml(document.getElementById("hempty"), items.length ? "" : '<div class="empty">' + (CFG.buy ? "No buys or past locks yet.<br>Open locks are on Portfolio." : "No past locks yet.<br>Open ones are on Portfolio.") + "</div>");
    syncList(hlist, items, (it) => it.k, "hist", (el, it) => {
      if (it.b) { setHtml(el, buyLineHtml(it.b)); return; }
      const r = it.r;
      const st = stateOf(histKey(r));
      const w = histWords(r);
      const html = histHead(r) +
        '<div class="ael-row"><div class="ael-box">' + lineHtml(w[2], w[0], w[1], st.open, w[2] === "off" ? "hist" : "") + (st.open ? '<div class="ael-panel ael-on">' + detailsHtml({ contracts: r.contracts }, st, true, r, esc(fmtAt(r.at)) + (r.closedAt ? " · left " + esc(fmtAt(r.closedAt)) : r.settledAt ? " · settled " + esc(fmtAt(r.settledAt)) : "")) + "</div>" : "") + "</div></div>";
      if (setHtml(el, html)) {
        const line = el.querySelector(".ael-line");
        if (line) line.onclick = () => { st.open = !st.open; syncHistory(); };
        el.querySelectorAll("[data-full]").forEach((b) => { b.onclick = (e) => { e.stopPropagation(); openFull(fullHtml({ contracts: r.contracts }, st, true, r)); }; });
      }
    });
  };

  // ---- the frame ----
  let acctKey = null;
  const paintAcct = () => {
    const m = S.member || {};
    const key = [Boolean(m.connected), m.handle || "", m.avatarUrl || ""].join("|");
    if (key === acctKey) return;
    acctKey = key;
    const who = document.getElementById("menu-who");
    if (who) { who.hidden = !m.connected; who.innerHTML = m.connected ? (m.avatarUrl ? '<img src="' + esc(m.avatarUrl) + '" alt="">' : "") + "<b>" + (m.handle ? "@" + esc(m.handle) : esc(VN) + " connected") + "</b>" : ""; }
    const d = document.getElementById("disconnect"); if (d) {
      d.hidden = !m.connected;
      // disconnecting ends every rule: with one standing, the first tap says so and the second disconnects
      d.onclick = (e) => {
        const n = S.positions.filter((p) => ruleOn(p)).length;
        if (n && !d.hasAttribute("data-sure")) { e.stopPropagation(); d.setAttribute("data-sure", "1"); d.textContent = "Disconnect and end " + (n === 1 ? "your rule" : "your " + n + " rules"); return; }
        void disconnect();
      };
    }
  };
  const tabsHtml = () => {
    const live = S.positions.filter((p) => p.ticker && p.lock && p.lock.status !== "closed").length;
    const past = (S.history ? S.history.filter((r) => r.status !== "open").length : 0) + (S.buys ? S.buys.length : 0);
    const games = S.games ? new Set((S.games.games || []).map(gameKey)).size : 0;
    return [["portfolio", "Portfolio", live], ["games", "Games", games], ["history", "History", past]].map(([k, w, n]) => '<button type="button" role="tab" data-tab="' + k + '" aria-selected="' + (S.tab === k) + '">' + w + (n ? '<span class="n">' + n + "</span>" : "") + "</button>").join("");
  };
  const paintTabs = () => { if (setHtml(tabs, tabsHtml())) tabs.querySelectorAll("[data-tab]").forEach((b) => { b.onclick = () => showTab(b.getAttribute("data-tab")); }); };
  const screenOf = () => {
    if (!CFG.configured) return "off";
    const m = S.member;
    if (!m) return "checking";
    if (!m.connected) return "connect";
    if (S.connecting) return "connecting";
    return S.tab;
  };
  const render = () => {
    paintAcct();
    const screen = screenOf();
    const connected = S.member && S.member.connected && !S.connecting;
    tabs.hidden = !connected;
    if (connected) paintTabs();
    if (screen !== S.screen) {
      S.screen = screen;
      if (screen === "off") main.innerHTML = '<div class="connect"><h2>Not set up</h2><p>This service is not set up for ' + esc(VN) + " accounts.</p></div>";
      else if (screen === "checking") main.innerHTML = skeleton(2);
      else if (screen === "connect") { main.innerHTML = connectHtml(S.flashErr); S.flashErr = null; const c = document.getElementById("connect"); if (c) c.onclick = () => void connect(); const ch = document.getElementById("connect-how"); if (ch) ch.onclick = () => openHow(); }
      else if (screen === "connecting") main.innerHTML = connectingHtml(false);
      else if (screen === "portfolio") portfolioScaffold();
      else if (screen === "games") gamesScaffold();
      else if (screen === "history") historyScaffold();
    }
    if (screen === "portfolio") syncPortfolio();
    else if (screen === "games") syncGames();
    else if (screen === "history") syncHistory();
  };
  const showTab = (t) => {
    S.tab = t;
    try { history.replaceState(null, "", location.pathname + (t === "portfolio" ? "" : "#" + t)); } catch (e) {}
    render();
    if (t === "games" && !S.games) void loadGames();
    if (t === "history" && !S.history) void loadHistory();
    window.scrollTo({ top: 0 });
  };
  const loadMember = async () => {
    const r = await api("/api/shadow/member");
    if (r.ok && r.json && r.json.member) S.member = r.json.member;
    else if (r.ok && r.status === 404) S.member = { configured: false, connected: false, reason: "member_app_off" };
    else S.member = { configured: true, connected: false, reason: "unreachable" };
  };
  // THE USER TERMS: the service says whether a version is in force and whether this member has
  // accepted it. Until they have, the page asks once at the top; the acceptance is the member's
  // own tap, recorded by the service with the version shown here and the time.
  const termsDue = () => !!(S.terms && S.terms.asked && !S.terms.accepted && S.terms.version && S.terms.url);
  const termsHtml = () => termsDue()
    ? '<div class="note" id="terms-note"><p><b>Before you lock in:</b> read the <a href="' + esc(S.terms.url) + '" target="_blank" rel="noopener">terms</a> <span class="ael-dim">(version ' + esc(S.terms.version) + ")</span>. Your acceptance is recorded with the date." + (S.termsErr ? ' <span class="ael-fine ael-err">' + esc(S.termsErr) + "</span>" : "") + '</p><button type="button" class="ael-go" id="terms-go"' + (S.termsBusy ? " disabled" : "") + ">" + (S.termsBusy ? "Recording…" : "I accept the terms") + "</button></div>"
    : "";
  const loadTerms = async () => {
    const r = await api("/api/shadow/terms");
    if (r.ok && r.json && r.json.ok) { S.terms = r.json; const mt = document.getElementById("menu-terms"); if (mt) { mt.hidden = !r.json.url; if (r.json.url) mt.href = r.json.url; } if (S.screen === "portfolio") syncPortfolio(); }
  };
  const acceptTerms = async () => {
    if (!termsDue() || S.termsBusy) return;
    S.termsBusy = true; S.termsErr = null; syncPortfolio();
    const r = await api("/api/shadow/terms/accept", "POST", { version: S.terms.version });
    S.termsBusy = false;
    if (r.ok && r.json && r.json.ok) {
      S.terms = Object.assign({}, S.terms, { accepted: true, acceptedAt: r.json.acceptedAt });
      // every row was refused for this alone: price them again
      S.positions.forEach((p) => { const st = stateOf(posKey(p)); st.quote = null; st.quoteAt = 0; });
      syncPortfolio();
      S.positions.forEach((p) => { if (p.ticker && !(p.lock && p.lock.status !== "closed") && !timing(p)) void quoteFor(p, true); });
    } else { S.termsErr = (r.json && r.json.message) || "That did not go through. Try again."; await loadTerms(); syncPortfolio(); }
  };
  const loadAccount = async (fresh) => {
    if (!(S.member && S.member.connected)) return;
    const r = await api("/api/shadow/member/account" + (fresh ? "?fresh=1" : ""));
    if (r.ok && r.json && r.json.ok) { S.account = r.json; S.acctAt = Date.now(); if (r.json.member) S.member = r.json.member; paintAcct(); }
    else if (r.ok && r.json && r.json.member) { S.member = r.json.member; paintAcct(); }
  };
  const loadPositions = async (fresh) => {
    if (!(S.member && S.member.connected)) return;
    const began = Date.now();
    const r = await api("/api/shadow/positions" + (fresh ? "?fresh=1" : ""));
    if (r.ok && r.json && r.json.member) S.member = r.json.member;
    if (r.ok && r.json && r.json.ok) {
      if (r.json.cutoffMinutes) S.cutoff = r.json.cutoffMinutes;
      S.inPlay = !!r.json.inPlay;
      S.cover = r.json.cover && r.json.cover.on ? r.json.cover : null;
      const rows = (r.json.positions || []).filter((p) => p.venue === "stx");
      const before = new Map(S.positions.map((p) => [posKey(p), p]));
      // a row with an order out, or one whose order came back after this read began, keeps what the page holds: the read cannot know the order's result
      S.positions = rows.map((p) => { const key = posKey(p); const prev = before.get(key); const st = stateOf(key); if (prev && (st.busy || began <= (st.doneAt || 0))) return prev; const was = prev && prev.lock && prev.lock.status !== "closed"; const is = p.lock && p.lock.status !== "closed"; if (was && !is && !st.closedNow) { st.quote = null; st.quoteAt = 0; } if (is && st.closedNow) st.closedNow = null; return p; });
      S.posAt = Date.now(); S.posErr = null;
      ruleNews(r.json.rules && r.json.rules.news);
      // the service is still finding out whether the venue runs combos (its first look since a restart): read again shortly, twice at most
      if (r.json.comboRfqPending && (S.comboAsks || 0) < 2) { S.comboAsks = (S.comboAsks || 0) + 1; setTimeout(() => void loadPositions(false), 2500); }
    } else if (r.ok && r.json && r.json.error === "venue_read_failed") S.posErr = VN + " could not be read: " + (r.json.message || "");
    else if (!r.ok) S.posErr = "The service could not be reached.";
    if (S.connecting) { S.connecting = false; main.innerHTML = connectingHtml(true); S.screen = "connecting-done"; await new Promise((res) => setTimeout(res, 900)); }
    render();
  };
  const loadGames = async () => {
    const r = await api("/api/shadow/member/games");
    if (r.ok && r.json && r.json.ok) { S.games = r.json; S.gamesErr = null; }
    else S.gamesErr = r.ok ? words(r.json, VN + " could not be read.") : "The service could not be reached.";
    render();
  };
  const loadHistory = async () => {
    const r = await api("/api/shadow/member/history");
    if (r.ok && r.json && r.json.ok) { S.history = r.json.records || []; S.buys = r.json.buys || []; }
    render();
  };
  const refreshAll = async (fresh) => {
    if (!(S.member && S.member.connected)) { await loadMember(); render(); if (!(S.member && S.member.connected)) return; }
    await Promise.all([loadAccount(fresh), loadPositions(fresh), S.games ? loadGames() : Promise.resolve(), S.history ? loadHistory() : Promise.resolve()]);
    render();
  };

  // ---- pull to refresh (a phone, at the top) ----
  const ptr = document.getElementById("ptr");
  (() => {
    let y0 = null, pulling = false;
    const T = 72;
    document.addEventListener("touchstart", (e) => { if (window.scrollY <= 0 && e.touches.length === 1) { y0 = e.touches[0].clientY; pulling = false; } else y0 = null; }, { passive: true });
    document.addEventListener("touchmove", (e) => {
      if (y0 === null) return;
      const dy = e.touches[0].clientY - y0;
      if (dy > 12 && window.scrollY <= 0) { pulling = true; ptr.classList.add("ptr-on"); ptr.classList.toggle("ptr-ready", dy > T); ptr.querySelector(".ptr-t").textContent = dy > T ? "Release to refresh" : "Pull to refresh"; }
    }, { passive: true });
    document.addEventListener("touchend", async () => {
      if (y0 === null) return;
      const ready = ptr.classList.contains("ptr-ready");
      y0 = null;
      if (!pulling) return;
      if (!ready) { ptr.classList.remove("ptr-on", "ptr-ready"); return; }
      ptr.classList.add("ptr-busy"); ptr.querySelector(".ptr-t").textContent = "Refreshing…";
      await refreshAll(true);
      ptr.classList.remove("ptr-on", "ptr-ready", "ptr-busy");
    }, { passive: true });
  })();

  const start = async () => {
    const q = new URLSearchParams(location.search);
    if (q.get("connected") === "1") S.connecting = true;
    if (q.get("error")) S.flashErr = q.get("error");
    if (q.has("connected") || q.has("error") || q.has("source")) history.replaceState(null, "", location.pathname + location.hash);
    if (location.hash === "#games" || location.hash === "#history") S.tab = location.hash.slice(1);
    // a phone's browser tab: the menu offers the home screen, and How it works says how
    if (phone() && !standalone()) {
      const hs = document.getElementById("how-hs"), mh = document.getElementById("menu-hs");
      if (hs) { hs.innerHTML = "<h3>On your home screen</h3><p>" + (/iPhone|iPad/.test(navigator.userAgent) ? "Tap Share, then Add to Home Screen." : "Open the browser menu, then Add to Home screen.") + " One tap back here after a buy.</p>"; hs.hidden = false; }
      if (mh) { mh.hidden = false; mh.onclick = () => { openHow(true); if (hs && hs.scrollIntoView) hs.scrollIntoView({ block: "nearest" }); }; }
    }
    await loadMember();
    if (S.connecting && !(S.member && S.member.connected)) S.connecting = false;
    render();
    await Promise.all([loadAccount(false), loadPositions(false), loadTerms()]);
    void loadHistory();
    void loadGames();
    setInterval(() => void loadPositions(false), POLL_POS_MS);
    setInterval(() => void loadAccount(false).then(paintBalance), POLL_ACCT_MS);
    setInterval(() => { if (S.screen === "portfolio") S.positions.forEach((p) => { const st = stateOf(posKey(p)); if (p.ticker && !(p.lock && p.lock.status !== "closed") && !st.busy && (!st.open || p.combo) && !timing(p)) void quoteFor(p, false); }); }, 5000);
    // an open buy ticket is priced again every few seconds, quietly, so the tap is on a price the member has just seen
    // an open last-leg section keeps its price fresh the same way
    setInterval(() => { if (S.screen !== "portfolio" || !S.cover) return; S.positions.forEach((p) => { if (!coverOn(p)) return; const st = stateOf(posKey(p)), c = st.cv; if (st.open && c && !c.busy && c.spend && c.quote && Date.now() - c.quoteAt > 7000) void coverQuote(p, true); }); }, 4000);
    setInterval(() => { if (S.screen !== "games" || !buyCfg()) return; BUYS.forEach((b, ticker) => { if (b.open && !b.busy && !b.done && b.spend && Date.now() - b.quoteAt > 7000) { const s = ((S.games && S.games.games) || []).find((x) => x.ticker === ticker); if (s && !s.held) void buyQuote(s, true); } }); }, 4000);
    setInterval(() => void comboPoll(), 2500);
    // the list itself is read again while a game on it is on or about to start: a tile's price and its Live tag are then no older than the read
    setInterval(() => { if (S.screen !== "games" || document.hidden || !S.inPlay || !S.games) return; const soon = Date.now() + 10 * 60000; if ((S.games.games || []).some((g) => g.live || Date.parse(g.startIso) <= soon)) void loadGames(); }, POLL_GAMES_LIVE_MS);
    // the relative stamps, without repainting anything else
    setInterval(() => { stampBalance(); const b = document.getElementById("pos-at"); if (b && S.posAt) b.textContent = "Positions updated " + ago(S.posAt); const g = document.getElementById("g-at"); if (g && S.games && S.games.readAt) g.textContent = VN + " updated " + ago(Date.parse(S.games.readAt)); }, 10000);
    // back from the venue (a buy, a look at the balance) or from the home screen: read again at once
    let last = Date.now();
    const back = () => { if (document.visibilityState === "visible" && Date.now() - last > 2500) { last = Date.now(); void refreshAll(true); } };
    document.addEventListener("visibilitychange", back);
    window.addEventListener("focus", back);
    window.addEventListener("pageshow", (e) => { if (e.persisted) back(); });
  };
  // the sheets: How it works (the menu, the connect card and the empty portfolio open it) and one lock in full (Details' last line
  // opens it); ×, the backdrop or Esc close them
  const how = document.getElementById("how"), full = document.getElementById("full");
  let sheetFrom = null;
  const openSheet = (el) => { if (!el) return; if (!sheetFrom) sheetFrom = document.activeElement; el.hidden = false; document.body.style.overflow = "hidden"; const x = el.querySelector(".x"); if (x) x.focus(); };
  const closeSheet = (el) => { if (!el || el.hidden) return; el.hidden = true; document.body.style.overflow = ""; if (sheetFrom && sheetFrom.focus) sheetFrom.focus(); sheetFrom = null; };
  [how, full].forEach((el) => { if (el) el.addEventListener("click", (e) => { if (e.target === el || e.target.closest(".x")) closeSheet(el); }); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") { closeSheet(how); closeSheet(full); } });
  // How it works opens on its three steps; the rest is behind "The full details"
  const howMore = document.getElementById("how-more"), howFull = document.getElementById("how-full");
  const setHowFull = (on) => { if (!howMore || !howFull) return; howFull.hidden = !on; howMore.setAttribute("aria-expanded", String(on)); };
  if (howMore) howMore.onclick = () => setHowFull(howFull.hidden);
  const openHow = (all) => { setHowFull(all === true); openSheet(how); };
  const openFull = (html) => {
    const body = document.getElementById("full-b");
    if (!full || !body) return;
    body.innerHTML = html;
    const hb = body.querySelector("[data-how]");
    if (hb) hb.onclick = () => { full.hidden = true; openHow(true); };
    openSheet(full);
  };
  // the menu: one button in the top bar; a tap on an item, outside it, or Esc closes it
  const menuB = document.getElementById("menu-b"), menu = document.getElementById("menu");
  const closeMenu = () => {
    if (!menu || menu.hidden) return;
    menu.hidden = true; menuB.setAttribute("aria-expanded", "false");
    const d = document.getElementById("disconnect"); if (d && d.hasAttribute("data-sure")) { d.removeAttribute("data-sure"); d.textContent = "Disconnect " + VN; }
  };
  if (menuB && menu) {
    menuB.onclick = (e) => { e.stopPropagation(); menu.hidden = !menu.hidden; menuB.setAttribute("aria-expanded", String(!menu.hidden)); };
    menu.addEventListener("click", (e) => { if (e.target.closest(".mi")) closeMenu(); });
    document.addEventListener("click", (e) => { if (!menu.hidden && !menu.contains(e.target)) closeMenu(); });
    document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeMenu(); });
  }
  const aboutTg = document.getElementById("about-tg");
  if (aboutTg) aboutTg.onclick = () => openHow();
  void start();
})();
`;

/**
 * The on-chain demo page: a venue's own positions page with our Lock in button on every row,
 * in three sizes, and two rules a holder can set under it (stake back and a stop loss), in two
 * shells (a phone and a desktop table), for each of the three venues as the host.
 *
 * Each host is drawn in its own colours and its own words, read from its public site on
 * 13 November 2026: Polymarket a white page with a blue button and prices in cents, SX Bet a
 * dark navy page with a blue-to-green outlined button and decimal odds, Limitless a white page
 * with a lime button. A venue is named in text only: no logo and no mark of theirs is drawn.
 *
 * The page is one static document. It reads the figures from `api/positions` beside itself
 * every 30 seconds (demo.ts makes them) and prices nothing itself.
 *
 * What a reader sees is a position, what it is worth now, and what Lock in pays. How that is
 * arrived at is not on the page.
 *
 * Every row has a live Lock in button. A lock takes cash out of part of the position and leaves
 * the rest riding, as on the regulated lane: the button has the cash, and the line under it what
 * the rest pays on top if the pick wins. It comes in three sizes, Max upside, Balanced and Max
 * floor; the button is Balanced until a reader picks another (DEMO_DEFAULT_SIZE). The Details
 * toggle opens the three to pick from, with when the cash is paid (now, or when the game
 * settles) and what the position pays if the pick wins and if it loses. No size locks all of it.
 *
 * "Set a rule" under the button opens two rules in the row. Stake back: a switch; it runs when
 * the price is there, takes the stake out and leaves the rest riding. Stop loss: three levels to
 * pick from; it closes the position when the price falls to the one picked. A rule that is set
 * is one line under the button. The page runs the rules itself, against the figures each read
 * brings, while it is open: nothing is staged, so a rule set on a quiet game waits. A rule whose
 * price is already there runs at once.
 *
 * The rules are the one part of a row drawn as ours and not as the host's: "Set a rule" is a
 * pill with the Atticus finch and a gold outline (filled gold while its panel is open), the
 * panel has a gold line along its top, and a rule that is on is gold (the switch, the level
 * picked, the dot beside the line under the button). The words on the pill are the host's ink
 * on a white page, where gold letters that small are hard to read, and gold on SX Bet's dark
 * page. Each rule says what it does in one short line ("At 50c, $390.00 back, the rest rides"),
 * and a stop loss says nothing until a level is picked. The credit under a panel and under the
 * screen is the Atticus lockup, with no words beside it. The finch and the lockup are cut from
 * the lockup file (mark.ts); they are drawn once at the top of the page and used from there.
 *
 * A tap on Lock in, or a rule that runs, shows a short progress (a spinner and three words, a
 * few seconds) before the row reads done. Nothing is priced or placed in that time: it is the
 * wait a real one has.
 *
 * A row that is done has the same Details toggle. It opens a receipt of what was done: the
 * amounts, when it is paid, what the position pays if the pick wins and if it loses, and when
 * it ran. Nothing in it says how it was made.
 *
 * The founder's contact (email and Telegram) is on the page: beside the screen on a desktop,
 * under it on a phone, with a "Talk to us" link at the top of a phone that jumps to it.
 *
 * It opens on the phone. Links: ?view=desktop opens on the desktop table (on a wide window);
 * ?venue=polymarket, sx_bet or limitless opens on that host.
 *
 * Every line of a row is one line and stays inside the row. The pick has the start time beside
 * it; under it the opponent and the league ("vs Dallas Cowboys · NFL"), since the pick already
 * names its own team. On a phone, at any width from 320 points up and in whatever font the phone
 * has, each of the four figures takes the room its widest value on the list needs, so they stand
 * at the same place in every row, and they share what room is left between them; when a phone's
 * font makes them wider than the row, fit() steps the figures of every row down together until
 * they are inside it.
 *
 * The desktop table needs a window 1280 points wide or more to hold its columns: at that width
 * the largest figure a cell can hold is inside its column, and so is the line under the
 * button with the rules pill beside it (the largest, "$1,200.00 more if it wins", had 13 points
 * to spare in a column of 250 when measured in Inter). On a narrower window the page is the phone alone: the Mobile and Desktop switch is
 * not shown and ?view=desktop is not followed.
 */

import { DEMO_LOCK_SIZES, type DemoLockSize } from "./demo";
import { FINCH_PATH, FINCH_VIEWBOX, LOCKUP_VIEWBOX, MARK_GOLD, WORD_PATH } from "./mark";
import { VENUES, VENUE_SHORT, type Venue } from "./types";

export const DEMO_REFRESH_SEC = 30;
/** the size a row's button locks until a reader picks another */
export const DEMO_DEFAULT_SIZE: DemoLockSize = "balanced";
/** what the page calls each size: the regulated lane's own names */
export const DEMO_SIZE_NAMES: Record<DemoLockSize, string> = { upside: "Max upside", balanced: "Balanced", floor: "Max floor" };
/** the words the button shows while a lock or a rule runs, in order */
export const DEMO_LOCK_STAGES = ["Pricing", "Executing", "Confirming"] as const;
/** how long each word stays, in milliseconds, before a little jitter */
export const DEMO_STAGE_MS = 800;
export const DEMO_CONTACT_EMAIL = "michael@atticustrade.com";
export const DEMO_CONTACT_TELEGRAM = "willialso";

const MAILTO = `mailto:${DEMO_CONTACT_EMAIL}?subject=${encodeURIComponent("Lock in on-chain demo")}`;
const TELEGRAM = `https://t.me/${DEMO_CONTACT_TELEGRAM}`;
const contactHtml = (id: string): string =>
  `<div class="contact"${id ? ` id="${id}"` : ""}><b>Talk to us</b><p>Add Lock in to your venue.</p>` +
  `<div class="cbtns"><a href="${MAILTO}">Email</a><a class="alt" href="${TELEGRAM}" target="_blank" rel="noopener noreferrer">Telegram</a></div>` +
  `<small>${DEMO_CONTACT_EMAIL} · @${DEMO_CONTACT_TELEGRAM}</small></div>`;

interface HostLook {
  /** the top bar's tabs, and which one is open */
  nav: string[];
  on: number;
  /** what the venue calls the page */
  title: string;
  /** the five column heads: the position, its price, what was paid, what it pays, what it is worth */
  cols: [string, string, string, string, string];
  /** true when the venue shows decimal odds rather than a price in cents */
  odds: boolean;
}

const LOOK: Record<Venue, HostLook> = {
  polymarket: { nav: ["Markets", "Portfolio", "Activity"], on: 1, title: "Portfolio", cols: ["Market", "Avg \u2192 Now", "Bet", "To win", "Value"], odds: false },
  sx_bet: { nav: ["Sports", "My bets", "Activity"], on: 1, title: "My bets", cols: ["Bet", "Odds", "Stake", "Payout", "Value"], odds: true },
  limitless: { nav: ["Markets", "Portfolio", "Leaderboard"], on: 1, title: "Portfolio", cols: ["Market", "Entry \u2192 Now", "Invested", "To win", "Value"], odds: false },
};

export function renderOnchainDemoHtml(): string {
  const hosts = JSON.stringify(VENUES.map((v) => ({ venue: v, name: VENUE_SHORT[v], ...LOOK[v] })));
  const sizes = JSON.stringify(DEMO_LOCK_SIZES.map((size) => [size, DEMO_SIZE_NAMES[size]]));
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex">
<link rel="icon" href="data:,">
<title>Lock in · on-chain venues · demonstration</title>
<meta name="description" content="One tap. Any on-chain market. Lock in on every open position takes cash out and leaves the rest riding, with stake back and a stop loss that run on their own, on the venue's own page. Demonstration: positions are simulated, prices are live.">
<style>
:root{--stage:#eceef2;--stage-ink:#0f1115;--stage-dim:#5f6775;--gold:${MARK_GOLD};--goldwash:rgba(217,171,1,.1);--gold-ink:#0f1115}
[data-host="polymarket"]{--bg:#fff;--card:#fff;--card2:#f4f5f7;--line:#e6e8ec;--ink:#23272d;--dim:#6b7280;--faint:#9aa1ad;--accent:#2e5cff;--accent-ink:#fff;--tab:#23272d;--up:#1a9d57;--down:#e23c3c;--upwash:rgba(26,157,87,.08);--r:9px;--font:Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif}
[data-host="sx_bet"]{--bg:#12161f;--card:#191e2a;--card2:#212736;--line:#2b3245;--ink:#f0f3f9;--dim:#828ba1;--faint:#5f6880;--accent:#2196f3;--accent-ink:#fff;--tab:#2196f3;--up:#36c98e;--down:#ff4d4d;--upwash:rgba(54,201,142,.1);--r:10px;--font:Poppins,-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif}
[data-host="limitless"]{--bg:#fff;--card:#fff;--card2:#f5f5f5;--line:#e5e5e5;--ink:#000;--dim:#737373;--faint:#a3a3a3;--accent:#c3ff00;--accent-ink:#000;--tab:#000;--up:#16a34a;--down:#ef4444;--upwash:rgba(22,163,74,.08);--r:8px;--font:Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif}
*{box-sizing:border-box;margin:0;padding:0}
html{-webkit-text-size-adjust:100%;text-size-adjust:100%}
html,body{min-height:100%}
body{background:var(--bg);color:var(--ink);font:15px/1.45 var(--font);-webkit-font-smoothing:antialiased}
button{font:inherit}
.pitch{display:none}
.ctl{display:flex;align-items:center;justify-content:center;gap:10px;padding:12px 12px 4px;--c:1}
.seg{display:inline-flex;border:1px solid var(--line);border-radius:999px;padding:2px;background:var(--card2);gap:2px}
.seg button{appearance:none;border:0;border-radius:999px;background:transparent;color:var(--dim);font-size:calc(12.5px*var(--c,1));font-weight:600;padding:5px calc(12px*var(--c,1));cursor:pointer;white-space:nowrap}
.seg button[aria-pressed="true"]{background:var(--ink);color:var(--bg)}
.viewseg,.vw{display:none}
.shell{background:var(--bg);color:var(--ink);font-family:var(--font);position:relative}
.top{padding:14px 16px 0;display:flex;align-items:center;gap:8px 22px;flex-wrap:wrap}
.brand{font-weight:750;font-size:18px;letter-spacing:-.01em}
.nav{display:flex;gap:18px;order:3;flex:1 1 100%;border-bottom:1px solid var(--line)}
.nav span{padding:8px 0 10px;font-size:14px;color:var(--faint);font-weight:600}
.nav span.on{color:var(--ink);box-shadow:inset 0 -2px 0 var(--tab)}
.live{margin-left:auto;font-size:12px;color:var(--dim);display:inline-flex;align-items:center;gap:6px;white-space:nowrap}
.live i{width:7px;height:7px;border-radius:50%;background:var(--up)}
.live.off i{background:var(--faint)}
.ttl{display:flex;align-items:baseline;justify-content:space-between;gap:12px;padding:16px 16px 4px}
.ttl h2{font-size:20px;font-weight:750;letter-spacing:-.01em}
.ttl span{font-size:13px;color:var(--dim);font-variant-numeric:tabular-nums}
.ttl span b{color:var(--ink);font-weight:650}
.thead{display:none}
.list{padding:4px 12px 8px;--k:1}
.pos{background:var(--card);border:1px solid var(--line);border-radius:calc(var(--r) + 4px);padding:12px;margin:8px 0}
.row{display:flex;flex-direction:column;gap:10px;min-width:0}
.c.name{min-width:0}
.nm{display:flex;align-items:baseline;gap:10px;min-width:0}
.nm b{flex:0 1 auto;min-width:0;font-weight:650;font-size:15.5px;line-height:1.25;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.wn{flex:none;margin-left:auto;color:var(--dim);font-size:12px;white-space:nowrap;font-variant-numeric:tabular-nums}
.meta{display:flex;color:var(--dim);font-size:12px;margin-top:2px;min-width:0;white-space:nowrap}
.meta .g{flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis}
.meta .k{flex:none;max-width:60%;overflow:hidden;text-overflow:ellipsis}
.wn em,.meta em{font-style:normal;color:var(--down);font-weight:700}
.stats{display:flex;justify-content:space-between;gap:8px;min-width:0}
.c.f{flex:none;font-size:calc(12px*var(--k));color:var(--faint);font-variant-numeric:tabular-nums}
.c.f:nth-child(1){min-width:var(--w0,0)}
.c.f:nth-child(2){min-width:var(--w1,0)}
.c.f:nth-child(3){min-width:var(--w2,0)}
.c.f:nth-child(4){min-width:var(--w3,0);text-align:right}
.c.f label{display:block;white-space:nowrap}
.c.f b{display:block;color:var(--ink);font-weight:600;font-size:calc(13.5px*var(--k));white-space:nowrap}
.c.f i{display:block;font-style:normal;font-size:calc(11.5px*var(--k));font-weight:600;white-space:nowrap}
.up{color:var(--up)}
.down{color:var(--down)}
.c.act{min-width:0}
.btns{display:flex;gap:8px;align-items:stretch}
.go{appearance:none;flex:1;min-width:0;display:inline-flex;align-items:center;justify-content:center;gap:7px;border:1px solid transparent;border-radius:var(--r);padding:10px 14px;font-size:14.5px;font-weight:700;background:var(--accent);color:var(--accent-ink);cursor:pointer;white-space:nowrap;font-variant-numeric:tabular-nums}
.go svg{width:14px;height:14px;flex:none}
.go:hover{filter:brightness(1.06)}
[data-host="sx_bet"] .go{background:linear-gradient(90deg,#182342,#1a2e33) padding-box,linear-gradient(90deg,#418fd5,#35c9a0) border-box;color:#f0f3f9}
.go.done{background:var(--upwash);color:var(--up);border-color:var(--up);cursor:default;filter:none}
.go.busy{cursor:progress;filter:none}
.spin{width:14px;height:14px;flex:none;border-radius:50%;border:2px solid currentColor;border-right-color:transparent;animation:spin .7s linear infinite}
@keyframes spin{to{transform:rotate(360deg)}}
@media (prefers-reduced-motion:reduce){.spin{animation-duration:2.4s}}
.tg{appearance:none;flex:none;width:40px;border:1px solid var(--line);border-radius:var(--r);background:transparent;color:var(--dim);cursor:pointer;display:inline-flex;align-items:center;justify-content:center}
.tg svg{width:14px;height:14px;transition:transform .15s}
.pos.open.d .tg svg{transform:rotate(180deg)}
.sub{margin-top:6px;font-size:12px;color:var(--dim);display:flex;gap:8px;align-items:center;justify-content:space-between;font-variant-numeric:tabular-nums;white-space:nowrap}
.sub span{min-width:0;overflow:hidden;text-overflow:ellipsis}
.sub a{flex:none;color:var(--dim);cursor:pointer;text-decoration:underline;text-underline-offset:2px}
.sub .set{color:var(--ink);font-weight:600}
.sub .set:before{content:"";display:inline-block;width:6px;height:6px;border-radius:50%;background:var(--gold);margin-right:6px;vertical-align:1px}
.defs{position:absolute;width:0;height:0;overflow:hidden}
.fx{width:15px;height:15px;flex:none;fill:currentColor;color:var(--gold)}
.lk{display:inline-block;vertical-align:middle;width:72px;height:16px;fill:currentColor;color:var(--gold)}
.rule{appearance:none;flex:none;display:inline-flex;align-items:center;gap:5px;border:1px solid var(--gold);border-radius:999px;background:var(--goldwash);color:var(--ink);font-size:12px;font-weight:650;line-height:1;padding:3px 8px 3px 6px;cursor:pointer;white-space:nowrap}
[data-host="sx_bet"] .rule{color:var(--gold)}
.rule:hover{background:rgba(217,171,1,.18)}
.rule[aria-expanded="true"],[data-host="sx_bet"] .rule[aria-expanded="true"]{background:var(--gold);color:var(--gold-ink)}
.rule[aria-expanded="true"] .fx{color:var(--gold-ink)}
.rules{margin-top:12px;padding:6px 12px 10px;border-radius:var(--r);background:linear-gradient(var(--gold),var(--gold)) top/100% 2px no-repeat,var(--card2);font-size:13px;font-variant-numeric:tabular-nums}
.rl{padding:10px 0;border-bottom:1px solid var(--line)}
.rt{display:flex;align-items:center;justify-content:space-between;gap:10px;min-height:28px}
.rt b{font-size:13.5px;font-weight:650;color:var(--ink);white-space:nowrap}
.rl p{margin-top:4px;color:var(--dim);font-size:12.5px;line-height:1.45}
.sw{appearance:none;flex:none;position:relative;width:40px;height:24px;border-radius:999px;border:1px solid var(--line);background:var(--card);cursor:pointer;padding:0}
.sw:before{content:"";position:absolute;top:2px;left:2px;width:18px;height:18px;border-radius:50%;background:var(--faint);transition:transform .15s}
.sw[aria-checked="true"]{background:var(--gold);border-color:var(--gold)}
.sw[aria-checked="true"]:before{background:#fff;transform:translateX(16px)}
.sw:disabled{cursor:default;opacity:.5}
.chips{display:inline-flex;gap:6px;flex:none}
.chips button{appearance:none;border:1px solid var(--line);border-radius:999px;background:var(--card);color:var(--ink);font-size:12.5px;font-weight:600;padding:4px 10px;cursor:pointer;white-space:nowrap;font-variant-numeric:tabular-nums}
.chips button[aria-pressed="true"]{background:var(--ink);color:var(--bg);border-color:var(--ink)}
.chips button:disabled{color:var(--faint);cursor:default}
.rules .chips button[aria-pressed="true"]{background:var(--gold);color:var(--gold-ink);border-color:var(--gold)}
.det .sz{display:flex;justify-content:flex-start;gap:6px;padding:2px 0 9px}
.sz button{flex:1;padding:5px 4px}
.rules .fine{padding-top:8px;color:var(--faint);font-size:11.5px;line-height:1.5}
.rules .pow{padding-top:8px}
.det{margin-top:12px;padding:10px 12px;border-radius:var(--r);background:var(--card2);font-size:13px;font-variant-numeric:tabular-nums}
.det div{display:flex;justify-content:space-between;gap:12px;padding:5px 0;border-bottom:1px solid var(--line);color:var(--dim)}
.det dt{min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.det dd{color:var(--ink);font-weight:600;white-space:nowrap}
.det dd.up{color:var(--up)}
.det p{padding-top:8px;color:var(--dim);font-size:12.5px;line-height:1.45}
.pow{line-height:1}
.note .pow{padding-top:6px}
.empty{padding:38px 18px;color:var(--dim);text-align:center;font-size:14px;line-height:1.5}
.note{padding:10px 16px calc(22px + env(safe-area-inset-bottom));text-align:center;color:var(--faint);font-size:11.5px;line-height:1.55}
.note span{display:block;text-wrap:balance}
.ask{display:inline-flex;align-items:center;flex:none;font-size:calc(12.5px*var(--c,1));font-weight:650;color:var(--ink);text-decoration:none;border:1px solid var(--line);border-radius:999px;padding:7px calc(12px*var(--c,1));white-space:nowrap}
.contact{margin:6px 12px calc(26px + env(safe-area-inset-bottom));padding:16px;border:1px solid var(--line);border-radius:calc(var(--r) + 4px);background:var(--card2);text-align:center}
.contact b{display:block;font-size:16px;font-weight:700}
.contact p{margin-top:2px;font-size:13px;color:var(--dim)}
.cbtns{display:flex;gap:8px;margin-top:12px}
.cbtns a{flex:1;display:inline-flex;align-items:center;justify-content:center;border-radius:var(--r);padding:10px 12px;font-size:14px;font-weight:700;text-decoration:none;background:var(--ink);color:var(--bg);border:1px solid var(--ink)}
.cbtns a.alt{background:transparent;color:var(--ink);border-color:var(--line)}
.contact small{display:block;margin-top:10px;font-size:12px;color:var(--dim);overflow-wrap:anywhere}
.toast{position:fixed;left:50%;bottom:28px;transform:translate(-50%,8px);background:#0f1115;color:#fff;font-size:12.5px;line-height:1.35;font-weight:500;padding:9px 16px;border-radius:14px;opacity:0;pointer-events:none;transition:opacity .16s,transform .16s;white-space:nowrap;text-align:center;max-width:calc(100vw - 24px);z-index:5}
.toast b{display:block;font-weight:700;font-size:13.5px;font-variant-numeric:tabular-nums}
.toast.on{opacity:.96;transform:translate(-50%,0)}
/* a narrow phone: the venue tabs and the contact pill start smaller; fitTop() keeps them on one line in any font */
@media (max-width:359px){
  .ctl{gap:6px;padding:12px 8px 4px}
  .seg button{padding:5px calc(8px*var(--c,1));font-size:calc(11.5px*var(--c,1))}
  .ask{padding:6px calc(9px*var(--c,1));font-size:calc(11.5px*var(--c,1))}
  .list{padding:4px 8px 8px}
  .top,.ttl{padding-left:12px;padding-right:12px}
}

/* a phone drawn on a desktop: the same card rows, inside a frame */
@media (min-width:900px){
  body{background:var(--stage);color:var(--stage-ink);font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif}
  .stage{display:grid;grid-template-columns:minmax(280px,340px) minmax(0,1fr);gap:44px;max-width:1400px;margin:0 auto;padding:34px 36px 48px;align-items:start}
  .pitch{display:block;position:sticky;top:34px}
  .pitch .wm .lk{display:block;width:127px;height:28px}
  .pitch h1{margin-top:22px;font-size:34px;line-height:1.08;letter-spacing:-.02em;font-weight:750}
  .pitch .lede{margin-top:14px;font-size:16px;line-height:1.5;color:var(--stage-dim)}
  .pitch .try{margin-top:22px;font-size:14.5px;font-weight:650}
  .pitch .try b{color:#00915f}
  .pitch .small{margin-top:22px;font-size:12px;line-height:1.55;color:var(--stage-dim)}
  .ask,.demo>.contact{display:none}
  .pitch .contact{margin:26px 0 0;padding:18px 0 0;border:0;border-top:1px solid #dfe2e8;border-radius:0;background:transparent;text-align:left}
  .pitch .contact p{color:var(--stage-dim)}
  .pitch .cbtns a{border-radius:9px;background:var(--stage-ink);color:#fff;border-color:var(--stage-ink)}
  .pitch .cbtns a.alt{background:#fff;color:var(--stage-ink);border-color:#dfe2e8}
  .pitch .contact small{color:var(--stage-dim)}
  .ctl{padding:0 0 14px}
  .ctl .seg{background:#fff;border-color:#dfe2e8}
  .ctl .seg button{color:var(--stage-dim)}
  .ctl .seg button[aria-pressed="true"]{background:var(--stage-ink);color:#fff}
  .shell{margin:0 auto;border-radius:16px;box-shadow:0 18px 50px rgba(15,17,21,.16);border:1px solid rgba(15,17,21,.08);overflow:hidden}
  .shell[data-view="mobile"]{width:400px;border-radius:38px;border:0;outline:8px solid #0b0c0f}
  .shell[data-view="mobile"] .scroll{height:740px;overflow-y:auto}
  .shell[data-view="desktop"]{width:100%;max-width:1010px}
  .shell[data-view="desktop"] .scroll{max-height:800px;overflow-y:auto}
  .shell[data-view="desktop"] .top{padding:14px 24px;border-bottom:1px solid var(--line);flex-wrap:nowrap}
  .shell[data-view="desktop"] .nav{order:0;flex:0 1 auto;border:0;gap:22px}
  .shell[data-view="desktop"] .nav span{padding:6px 0}
  .shell[data-view="desktop"] .ttl{padding:22px 24px 6px}
  .shell[data-view="desktop"] .ttl h2{font-size:24px}
  .shell[data-view="desktop"] .thead,.shell[data-view="desktop"] .row{display:grid;grid-template-columns:minmax(0,2.9fr) minmax(0,1.15fr) minmax(0,.85fr) minmax(0,.85fr) minmax(0,.95fr) 250px;gap:10px;align-items:center}
  .shell[data-view="desktop"] .stats{display:contents}
  .shell[data-view="desktop"] .stats .c.f{min-width:0;text-align:left}
  .shell[data-view="desktop"] .wn{margin-left:0}
  .shell[data-view="desktop"] .thead{padding:14px 24px 8px;font-size:11px;font-weight:700;letter-spacing:.07em;text-transform:uppercase;color:var(--faint);border-bottom:1px solid var(--line)}
  .shell[data-view="desktop"] .list{padding:0 12px 8px}
  .shell[data-view="desktop"] .pos{background:transparent;border:0;border-bottom:1px solid var(--line);border-radius:0;margin:0;padding:14px 12px}
  .shell[data-view="desktop"] .c.f label{display:none}
  .shell[data-view="desktop"] .c.f b{font-size:14px;font-weight:500}
  .shell[data-view="desktop"] .go{padding:9px 10px;font-size:13.5px}
  .shell[data-view="desktop"] .tg{width:34px}
  .shell[data-view="desktop"] .rule{font-size:11.5px;padding:3px 7px 3px 5px;gap:4px}
  .shell[data-view="desktop"] .det,.shell[data-view="desktop"] .rules{margin-left:auto;max-width:440px}
  .toast{bottom:40px}
}
/* the table's columns need this much window; under it the page is the phone alone */
@media (min-width:1280px){
  .viewseg{display:inline-flex}
  .vw{display:inline}
}
@media (min-width:1280px) and (max-width:1399px){
  .stage{grid-template-columns:264px minmax(0,1fr);gap:32px;padding-left:24px;padding-right:24px}
}
</style>
</head>
<body data-host="polymarket">
<svg class="defs" aria-hidden="true"><symbol id="fx" viewBox="${FINCH_VIEWBOX}"><path id="fxp" fill-rule="evenodd" stroke="currentColor" stroke-width=".5" d="${FINCH_PATH}"/></symbol><symbol id="lk" viewBox="${LOCKUP_VIEWBOX}"><path fill-rule="evenodd" stroke="currentColor" stroke-width=".5" d="${WORD_PATH}"/><use href="#fxp"/></symbol></svg>
<div class="stage">
<aside class="pitch">
  <div class="wm"><svg class="lk" role="img" aria-label="Atticus"><use href="#lk"/></svg></div>
  <h1>One tap. Any on-chain market.</h1>
  <p class="lede">Lock in sits on every open position, on your own page. One tap takes cash out and leaves the rest riding, and your trader never leaves.</p>
  <p class="lede">Two rules run on their own once set. Stake back takes the stake out and leaves the rest riding. A stop loss closes the position at the level picked.</p>
  <p class="try">Tap <b>Lock in</b> on any row, open it to pick how much, or <b>Set a rule</b> under it. Switch the venue<span class="vw"> or the view</span> above the screen.</p>
  <p class="small">Demonstration. Positions are simulated at live prices and nothing is bought. A rule runs while this page is open. Atticus's fee is not included. Not affiliated with or endorsed by any venue.</p>
  ${contactHtml("")}
</aside>
<main class="demo">
  <div class="ctl" id="ctl">
    <div class="seg viewseg" role="group" aria-label="View"><button type="button" data-view="mobile" aria-pressed="false">Mobile</button><button type="button" data-view="desktop" aria-pressed="false">Desktop</button></div>
    <div class="seg homeseg" role="group" aria-label="Venue" id="homeseg"></div>
    <a class="ask" href="#contact">Talk to us</a>
  </div>
  <div class="shell" id="shell" data-view="mobile" data-host="polymarket">
    <div class="scroll">
      <div class="top"><div class="brand" id="brand"></div><div class="nav" id="nav"></div><div class="live" id="live"><i></i><span>Live prices</span></div></div>
      <div class="ttl"><h2 id="title"></h2><span id="total"></span></div>
      <div class="thead" id="thead"></div>
      <div class="list" id="list"><div class="empty">Loading positions.</div></div>
      <div class="note"><span>Demonstration. Simulated positions at live prices; nothing is bought.</span><span>A rule runs while this page is open. Atticus's fee is not included.</span><span>Not affiliated with or endorsed by any venue.</span><span class="pow"><svg class="lk" role="img" aria-label="Powered by Atticus"><use href="#lk"/></svg></span></div>
    </div>
  </div>
  ${contactHtml("contact")}
</main>
</div>
<div class="toast" id="toast"></div>
<script>
(function(){
  var HOSTS=${hosts};
  var API=location.pathname.replace(/\\/+$/,'')+'/api/positions';
  var STAGES=${JSON.stringify(DEMO_LOCK_STAGES)};
  var SIZES=${sizes};
  /* open: the row whose panel is open; tab: its details ('d') or its rules ('r'). locked: what was done on a row, by id,
     with its kind (lock, back or stop). rules: what is set on a row and has not run: {back, stop (the level, cents), p (the row as last read)}.
     size: the size of lock a reader picked on a row, by id */
  var S={data:null,home:null,asked:false,view:'mobile',open:null,tab:'d',locked:{},busy:{},rules:{},size:{},failed:false};
  var $=function(id){return document.getElementById(id)};
  var esc=function(s){return String(s).replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]})};
  var usd=function(c){var n=Math.abs(c),d=Math.floor(n/100),r=String(n%100);if(r.length<2)r='0'+r;return (c<0?'-':'')+'$'+String(d).replace(/\\B(?=(\\d{3})+(?!\\d))/g,',')+'.'+r};
  var SHIELD='<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M8 1 2.5 3v4.3c0 3.3 2.3 6.2 5.5 7.2 3.2-1 5.5-3.9 5.5-7.2V3L8 1Zm2.9 5.3-3.3 3.6a.6.6 0 0 1-.9 0L5.1 8.2a.6.6 0 1 1 .9-.8l1.1 1.2 2.9-3.1a.6.6 0 1 1 .9.8Z"/></svg>';
  var CHECK='<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m3.5 8.5 3 3 6-7"/></svg>';
  /* our own mark, drawn once at the top of the page and used from there: the finch beside the rules, the word with the finch as the credit */
  var FINCH='<svg class="fx" aria-hidden="true"><use href="#fx"/></svg>';
  var POW='<p class="pow"><svg class="lk" role="img" aria-label="Powered by Atticus"><use href="#lk"/></svg></p>';
  var CHEV='<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m4 6 4 4 4-4"/></svg>';

  function hostOf(v){for(var i=0;i<HOSTS.length;i++)if(HOSTS[i].venue===v)return HOSTS[i];return HOSTS[0]}
  function rowsOf(v){
    var out=[],seen={},hs=S.data?S.data.homes:[];
    for(var i=0;i<hs.length;i++)if(hs[i].venue===v)for(var j=0;j<hs[i].positions.length;j++){var p=hs[i].positions[j];seen[p.id]=1;out.push(p)}
    /* a locked position, or one a lock is running on, stays on the list after its game leaves the feed */
    for(var id in S.locked)if(!seen[id]&&id.indexOf(v+':')===0){seen[id]=1;out.push(S.locked[id])}
    for(var bid in S.busy)if(!seen[bid]&&bid.indexOf(v+':')===0){seen[bid]=1;out.push(S.busy[bid].p)}
    /* and so does one with a rule set, as it was last read */
    for(var rid in S.rules)if(!seen[rid]&&rid.indexOf(v+':')===0)out.push(S.rules[rid].p);
    return out;
  }
  /* a row as the last read has it, whichever venue it is on; null when its game has left the feed */
  function live(id){
    var hs=S.data?S.data.homes:[];
    for(var i=0;i<hs.length;i++)for(var j=0;j<hs[i].positions.length;j++)if(hs[i].positions[j].id===id)return hs[i].positions[j];
    return null;
  }
  function copy(p){return JSON.parse(JSON.stringify(p))}
  /* a level in the venue's own terms: a price in cents, or decimal odds */
  function lvl(h,c){return h.odds?(100/c).toFixed(2):c+'\\u00a2'}
  function stopOf(p,at){for(var i=0;i<p.stops.length;i++)if(p.stops[i].atCents===at)return p.stops[i];return null}
  /* the rules set on a row, in one line */
  function ruleWords(h,r,p){
    var w=[];
    if(r.back&&p.back)w.push('Stake back '+lvl(h,p.back.atCents));
    if(r.stop!==null)w.push('Stop '+lvl(h,r.stop));
    return w.join(' \\u00b7 ');
  }
  /* the lock of a row in the size picked on it */
  function lockOf(p){
    var want=S.size[p.id]||'${DEMO_DEFAULT_SIZE}';
    for(var i=0;i<p.locks.length;i++)if(p.locks[i].size===want)return p.locks[i];
    return p.locks[0];
  }
  /* what a run pays, by its kind; a lock that ran carries the size it took */
  function amount(kind,p){return kind==='back'?p.back.now.cashCents:kind==='stop'?p.valueCents:p.took.cashCents}
  function line(dt,dd,up){return '<div><dt>'+dt+'</dt><dd'+(up?' class="up"':'')+'>'+dd+'</dd></div>'}
  var RUN={lock:'Lock in',back:'Stake back',stop:'Stop loss'};
  var DONE={lock:'Locked',back:'Stake back',stop:'Stopped'};
  function when(iso){
    var t=Date.parse(iso);if(!isFinite(t))return '';
    if(t<=Date.now())return '<em>Live</em>';
    try{return esc(new Date(t).toLocaleString([], {weekday:'short',hour:'numeric',minute:'2-digit'}))}catch(e){return ''}
  }
  /* the pick names its own team, so the line under it names the opponent; a draw keeps both */
  function versus(p){
    var a=p.pick+' vs ',b=' vs '+p.pick,g=p.game;
    if(g.indexOf(a)===0&&g.length>a.length)return 'vs '+g.slice(a.length);
    if(g.length>b.length&&g.lastIndexOf(b)===g.length-b.length)return 'vs '+g.slice(0,g.length-b.length);
    return g;
  }
  function price(h,p){
    if(h.odds)return (100/p.entryCents).toFixed(2)+' \\u2192 '+(100/p.nowCents).toFixed(2);
    return p.entryCents+'\\u00a2 \\u2192 '+Math.round(p.nowCents)+'\\u00a2';
  }
  function action(p){
    var h=hostOf(S.home),lk=S.locked[p.id],bz=S.busy[p.id],r=S.rules[p.id];
    var tg='<button type="button" class="tg" data-act="details" aria-label="Details" aria-expanded="'+(S.open===p.id&&S.tab==='d')+'">'+CHEV+'</button>';
    if(bz)return '<div class="btns"><button type="button" class="go busy" disabled aria-busy="true"><i class="spin"></i>'+STAGES[bz.i]+'\\u2026</button></div><div class="sub"><span>'+RUN[bz.kind]+' '+usd(amount(bz.kind,bz.p))+'</span></div>';
    if(lk){
      var said=lk.kind==='back'?usd(lk.back.now.rideCents)+' more if it wins':lk.kind==='lock'?usd(lk.took.rideCents)+' more if it wins':'Paid now';
      return '<div class="btns"><button type="button" class="go done" disabled>'+CHECK+DONE[lk.kind]+' '+usd(amount(lk.kind,lk))+'</button>'+tg+'</div><div class="sub"><span>'+said+'</span><a data-act="undo">Undo</a></div>';
    }
    var k=lockOf(p);
    var under=r?'<span class="set">'+ruleWords(h,r,p)+'</span>':'<span>'+usd(k.rideCents)+' more if it wins</span>';
    return '<div class="btns"><button type="button" class="go" data-act="lock">'+SHIELD+'Lock in '+usd(k.cashCents)+'</button>'+tg+'</div><div class="sub">'+under+'<button type="button" class="rule" data-act="rules" aria-expanded="'+(S.open===p.id&&S.tab==='r')+'">'+FINCH+(r?'Edit':'Set a rule')+'</button></div>';
  }
  /* the lock of a row: the three sizes to pick from, and what the one picked pays, in amounts */
  function details(h,p){
    var k=lockOf(p),seg='';
    for(var i=0;i<SIZES.length;i++)seg+='<button type="button" data-act="size" data-size="'+SIZES[i][0]+'" aria-pressed="'+(SIZES[i][0]===k.size)+'">'+SIZES[i][1]+'</button>';
    return '<dl class="det"><div class="chips sz" role="group" aria-label="How much to lock in">'+seg+'</div>'+
      line('Lock in',usd(k.cashCents))+line('Paid',k.paid==='settled'?'When the game settles':'Now')+
      line('If your pick wins',usd(k.cashCents+k.rideCents),true)+line('If your pick loses',usd(k.cashCents))+
      (k.moreCents>0?line('The same on '+esc(h.name)+' now',usd(k.cashCents-k.moreCents))+line('Difference','+'+usd(k.moreCents),true):'')+
      '<p>'+usd(k.cashCents)+' is paid '+(k.paid==='settled'?'when the game settles':'now')+', win or lose. The rest stays in the game: '+usd(k.rideCents)+' more if '+esc(p.pick)+' wins.</p>'+POW+'</dl>';
  }
  /* the two rules of a row: what each does on this position, in amounts, and nothing of how */
  function rules(h,p){
    var r=S.rules[p.id]||{back:false,stop:null},b=p.back,on=r.back&&!!b,st=r.stop!==null?stopOf(p,r.stop):null;
    var backSays=!b?'Not available on this position.':
      b.now?'Ready now \\u00b7 '+usd(b.now.cashCents)+' back, '+usd(b.now.rideCents)+' more if it wins':
      'At '+lvl(h,b.atCents)+' \\u00b7 '+usd(p.stakeCents)+' back, the rest rides';
    var chips='';
    for(var i=0;i<p.stops.length;i++){var x=p.stops[i],picked=r.stop===x.atCents;chips+='<button type="button" data-act="stop" data-at="'+x.atCents+'" aria-pressed="'+picked+'"'+(x.hit&&!picked?' disabled':'')+'>'+lvl(h,x.atCents)+'</button>'}
    /* nothing is said under the levels until one is picked */
    var stopSays=!p.stops.length?'Not available on this position.':st?'At '+lvl(h,st.atCents)+' \\u00b7 about '+usd(st.aboutCents)+' back':'';
    return '<div class="rules">'+
      '<div class="rl"><div class="rt"><b>Stake back</b><button type="button" class="sw" role="switch" data-act="back" aria-label="Stake back" aria-checked="'+on+'"'+(b?'':' disabled')+'></button></div><p>'+backSays+'</p></div>'+
      '<div class="rl"><div class="rt"><b>Stop loss</b><span class="chips">'+chips+'</span></div>'+(stopSays?'<p>'+stopSays+'</p>':'')+'</div>'+
      '<p class="fine">The first to run ends the other. A fast move can close for less.</p>'+POW+'</div>';
  }
  /* what was done, for a row that is done: the amounts and the time, and nothing of how */
  function receipt(h,lk){
    var at='';try{at=new Date(lk.lockedAt).toLocaleString([], {weekday:'short',hour:'numeric',minute:'2-digit'})}catch(e){}
    var rows,k=lk.took;
    if(lk.kind==='back')rows=line('Stake back',usd(lk.back.now.cashCents))+line('Your stake',usd(lk.stakeCents))+line('Paid','Now')+line('If your pick wins','+'+usd(lk.back.now.rideCents),true)+line('If your pick loses','Nothing more to lose')+(at?line('Ran',esc(at)):'');
    else if(lk.kind==='stop')rows=line('Stopped',usd(lk.valueCents))+line('Your stake',usd(lk.stakeCents))+line('Level',lvl(h,lk.stopAt))+line('Paid','Now')+(at?line('Ran',esc(at)):'');
    else rows=line('Locked in',usd(k.cashCents))+line('Paid',k.paid==='settled'?'When the game settles':'Now')+
      line('If your pick wins',usd(k.cashCents+k.rideCents),true)+line('If your pick loses',usd(k.cashCents))+
      (k.moreCents>0?line('The same on '+esc(h.name)+' then',usd(k.cashCents-k.moreCents))+line('Difference','+'+usd(k.moreCents),true):'')+(at?line('Locked',esc(at)):'');
    return '<dl class="det">'+rows+'<p>Demonstration: nothing was bought.</p>'+POW+'</dl>';
  }
  function render(){
    var h=hostOf(S.home),shell=$('shell');
    shell.setAttribute('data-view',S.view);shell.setAttribute('data-host',h.venue);document.body.setAttribute('data-host',h.venue);
    var vb=document.querySelectorAll('.viewseg button');for(var i=0;i<vb.length;i++)vb[i].setAttribute('aria-pressed',String(vb[i].getAttribute('data-view')===S.view));
    /* a venue with nothing to show has no tab, unless the link asked for it */
    var seg='';for(var j=0;j<HOSTS.length;j++){var v=HOSTS[j].venue;if(S.data&&S.data.at&&v!==S.home&&!rowsOf(v).length)continue;seg+='<button type="button" data-home="'+v+'" aria-pressed="'+(v===S.home)+'">'+esc(HOSTS[j].name)+'</button>'}
    $('homeseg').innerHTML=seg;
    $('brand').textContent=h.name;
    var nav='';for(var n=0;n<h.nav.length;n++)nav+='<span'+(n===h.on?' class="on"':'')+'>'+esc(h.nav[n])+'</span>';
    $('nav').innerHTML=nav;
    $('title').textContent=h.title;
    document.title='Lock in demonstration · '+h.name;
    $('live').className=S.failed?'live off':'live';
    $('live').lastChild.textContent=S.failed?'Prices paused':'Live prices';
    $('thead').innerHTML='<span>'+esc(h.cols[0])+'</span><span>'+esc(h.cols[1])+'</span><span>'+esc(h.cols[2])+'</span><span>'+esc(h.cols[3])+'</span><span>'+esc(h.cols[4])+'</span><span></span>';
    var rows=rowsOf(h.venue);
    if(!S.data||!S.data.at){$('total').innerHTML='';$('list').innerHTML='<div class="empty">'+(S.failed?'Prices could not be read just now. This page tries again every ${DEMO_REFRESH_SEC} seconds.':'Loading positions.')+'</div>';return}
    if(!rows.length){$('total').innerHTML='';$('list').innerHTML='<div class="empty">No open positions on '+esc(h.name)+' right now.</div>';return}
    var html='',total=0;
    for(var k=0;k<rows.length;k++){
      var p=rows[k],pl=p.valueCents-p.stakeCents,lk=S.locked[p.id],open=S.open===p.id&&!S.busy[p.id],at=when(p.startsAt);
      total+=p.valueCents;
      html+='<div class="pos'+(open?' open '+(lk?'d':S.tab):'')+'" data-id="'+esc(p.id)+'"><div class="row">'+
        '<div class="c name"><div class="nm"><b>'+esc(p.pick)+'</b>'+(at?'<span class="wn">'+at+'</span>':'')+'</div>'+
        '<span class="meta"><span class="g">'+esc(versus(p))+'</span><span class="k">\u00a0· '+esc(p.competition)+'</span></span></div>'+
        '<div class="stats">'+
        '<div class="c f"><label>'+esc(h.cols[1])+'</label><b>'+price(h,p)+'</b></div>'+
        '<div class="c f"><label>'+esc(h.cols[2])+'</label><b>'+usd(p.stakeCents)+'</b></div>'+
        '<div class="c f"><label>'+esc(h.cols[3])+'</label><b>'+usd(p.payoutCents)+'</b></div>'+
        '<div class="c f"><label>'+esc(h.cols[4])+'</label><b>'+usd(p.valueCents)+'</b><i class="'+(pl<0?'down':'up')+'">'+(pl<0?'':'+')+usd(pl)+'</i></div>'+
        '</div>'+
        '<div class="c act">'+action(p)+'</div></div>'+(open?(lk?receipt(h,lk):S.tab==='r'?rules(h,p):details(h,p)):'')+'</div>';
    }
    $('total').innerHTML=rows.length+' open · <b>'+usd(total)+'</b>';
    $('list').innerHTML=html;
    fitTop();fit();
  }
  /* the four figures of a row are never clipped and never touch, and they stand at the same place in every row:
     each column is as wide as its widest figure on the list, and when a phone's font makes the four wider than
     a row, every row steps down together */
  function fit(){
    var list=$('list'),k=1,GAP=8,i;
    for(i=0;i<4;i++)list.style.removeProperty('--w'+i);
    list.style.setProperty('--k','1');
    if(S.view!=='mobile')return;
    var st=list.querySelectorAll('.stats');
    if(!st.length)return;
    var room=st[0].clientWidth,w;
    var widest=function(){
      var m=[0,0,0,0];
      for(var r=0;r<st.length;r++){var c=st[r].children;for(var j=0;j<4&&j<c.length;j++)m[j]=Math.max(m[j],Math.ceil(c[j].getBoundingClientRect().width))}
      return m;
    };
    w=widest();
    while(k>0.7&&w[0]+w[1]+w[2]+w[3]+3*GAP>room){k=Math.round((k-0.03)*100)/100;list.style.setProperty('--k',String(k));w=widest()}
    for(i=0;i<4;i++)list.style.setProperty('--w'+i,w[i]+'px');
  }
  /* the venue switch and the contact pill are one line: they step down together until they are inside the screen */
  function fitTop(){
    var c=$('ctl'),k=1;
    c.style.setProperty('--c','1');
    var cs=getComputedStyle(c),gap=parseFloat(cs.columnGap)||0;
    var room=c.clientWidth-(parseFloat(cs.paddingLeft)||0)-(parseFloat(cs.paddingRight)||0);
    var need=function(){
      var w=0,n=0,ch=c.children;
      for(var i=0;i<ch.length;i++){var x=ch[i].getBoundingClientRect().width;if(x){w+=x;n++}}
      return Math.ceil(w+gap*(n-1));
    };
    while(k>0.7&&need()>room){k=Math.round((k-0.03)*100)/100;c.style.setProperty('--c',String(k))}
  }
  function find(id){var rows=rowsOf(S.home);for(var i=0;i<rows.length;i++)if(rows[i].id===id)return rows[i];return null}
  var toastT=null;
  function toast(head,text){var t=$('toast');t.innerHTML='<b>'+esc(head)+'</b>'+esc(text);t.className='toast on';clearTimeout(toastT);toastT=setTimeout(function(){t.className='toast'},2400)}

  /* a lock or a rule, in stages the button reports in words; the amounts are the ones the row had when it began */
  function start(id,p,kind){
    var b={i:0,kind:kind,p:copy(p)};b.p.kind=kind;b.p.lockedAt=Date.now();
    if(kind==='stop')b.p.stopAt=S.rules[id].stop;
    if(kind==='lock')b.p.took=copy(lockOf(p));
    S.busy[id]=b;delete S.rules[id];if(S.open===id)S.open=null;
    var t=setInterval(function(){
      b.i++;
      if(b.i<STAGES.length){render();return}
      clearInterval(t);delete S.busy[id];S.locked[id]=b.p;
      toast((kind==='back'?'Stake back ':kind==='stop'?'Stop loss ran: ':'Locked in ')+usd(amount(kind,b.p)),'Demonstration: nothing was bought.');
      render();
    },${DEMO_STAGE_MS}+Math.floor(Math.random()*250));
  }
  /* the rules that are set, against the last read: stake back when the price is there, else the stop when the price is at or under it */
  function check(){
    for(var id in S.rules){
      var r=S.rules[id],p=live(id);
      if(!p||S.busy[id]||S.locked[id])continue;
      r.p=copy(p);
      if(r.back&&p.back&&p.back.now){start(id,p,'back');continue}
      var st=r.stop!==null?stopOf(p,r.stop):null;
      if(st&&st.hit)start(id,p,'stop');
    }
  }

  $('list').addEventListener('click',function(e){
    var el=e.target;while(el&&el!==this&&!(el.getAttribute&&el.getAttribute('data-act')))el=el.parentNode;
    if(!el||el===this)return;
    var row=el;while(row&&!row.getAttribute('data-id'))row=row.parentNode;
    if(!row)return;
    var id=row.getAttribute('data-id'),p=find(id),act=el.getAttribute('data-act');
    if(!p)return;
    var idle=!S.busy[id]&&!S.locked[id];
    if(act==='lock'&&idle){start(id,p,'lock')}
    else if(act==='undo'){delete S.locked[id];if(S.open===id)S.open=null}
    else if(act==='size'&&idle){S.size[id]=el.getAttribute('data-size')}
    else if(act==='details'||act==='rules'){var tab=act==='rules'?'r':'d';if(S.open===id&&S.tab===tab)S.open=null;else{S.open=id;S.tab=tab}}
    else if((act==='back'||act==='stop')&&idle){
      var r=S.rules[id]||{back:false,stop:null,p:copy(p)};
      if(act==='back')r.back=!r.back&&!!p.back;
      else{var at=Number(el.getAttribute('data-at'));r.stop=r.stop===at?null:at}
      if(r.back||r.stop!==null)S.rules[id]=r;else delete S.rules[id];
      check();
    }
    render();
  });
  document.querySelector('.ctl').addEventListener('click',function(e){
    var b=e.target;if(!b||b.tagName!=='BUTTON')return;
    var v=b.getAttribute('data-view'),h=b.getAttribute('data-home');
    if(v)S.view=v;
    if(h){S.home=h;S.asked=true;S.open=null}
    render();
  });

  function load(){
    fetch(API,{cache:'no-store'}).then(function(r){if(!r.ok)throw new Error(String(r.status));return r.json()}).then(function(d){
      S.data=d;S.failed=false;
      check();
      /* the first venue with positions, unless the link or a tap chose one */
      if(!S.asked&&!rowsOf(S.home).length)for(var i=0;i<HOSTS.length;i++)if(rowsOf(HOSTS[i].venue).length){S.home=HOSTS[i].venue;break}
      render();
    }).catch(function(){S.failed=true;render()});
  }
  var qs=location.search;
  var roomy=function(){return !!(window.matchMedia&&window.matchMedia('(min-width:1280px)').matches)};
  var wide=roomy();
  S.view=wide&&/[?&]view=desktop\\b/i.test(qs)?'desktop':'mobile';
  S.home=HOSTS[0].venue;
  var m=/[?&]venue=([a-z_]+)/i.exec(qs);
  if(m)for(var i=0;i<HOSTS.length;i++)if(HOSTS[i].venue===m[1].toLowerCase()){S.home=HOSTS[i].venue;S.asked=true}
  var fitT=null;
  window.addEventListener('resize',function(){clearTimeout(fitT);fitT=setTimeout(function(){if(S.view==='desktop'&&!roomy()){S.view='mobile';render()}else{fitTop();fit()}},120)});
  render();load();setInterval(load,${DEMO_REFRESH_SEC * 1000});
})();
</script>
</body>
</html>`;
}

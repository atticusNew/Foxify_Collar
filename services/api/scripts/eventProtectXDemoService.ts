#!/usr/bin/env tsx
/**
 * EARN & PROTECT — EVENTS, PROTECTION ROUTER (Tier 2 demonstration service)
 *
 * A self-contained, read-only demo of one-tap protection on Kalshi event
 * markets — GAMES AND CRYPTO on one board. Every event is priced on every
 * hedge route that is structurally safe for it, and the holder gets the
 * cheapest one:
 *   - polymarket:  (sports only) the SAME game listed on Polymarket; the
 *                  opposing outcome token pays $1 exactly when the protected
 *                  side loses. Quotes only from the curated whitelist where
 *                  both venues verifiably settle on the identical result.
 *   - kalshi_self: (every market) the protected market's own No side; same
 *                  instrument, same settlement, zero basis risk.
 * Crypto strike markets quote ONLY the self-hedge route: the venues settle
 * crypto on different index feeds, so a cross-venue hedge would not be the
 * same trade. That refusal is disclosed, not hidden.
 *
 * What is real: the venues' markets and live prices, the whitelist pairing,
 * the executable hedges (walked through each venue's live book), and every
 * credit/refusal quoted from them.
 * What is simulated: the holder's position and the wrap lifecycle. No venue
 * credentials, no wallet; only public market-data endpoints - this service is
 * structurally unable to trade, deposit, or pay.
 *
 * ISOLATION: imports only from src/eventCollar/**. Nothing here touches the
 * production Earn & Protect service, stores, or deploy.
 *
 * RETAIL FIRST: GET /api/showcase and GET /api/receipts serve the holder's
 * shape (src/eventCollar/retailShowcase.ts): event, position, floor/cap/credit
 * per tier, a retail refusal sentence, the track record. The hedge leg, the
 * pairing, the routes examined, our take and raw refusal detail answer only to
 * the operator (EVENT_X_ADMIN_TOKEN: the x-admin-token header for a script, the
 * sign-in at /operator for a browser, with ?as=operator on these shared routes;
 * operatorSession.ts), so dev tools show a visitor exactly what the card shows.
 *
 * EMBED DEMO IS THE FRONT DOOR: GET / (also /embed) is the layer inside a
 * host's app: their positions list in their colours (brand: EVENT_X_EMBED_BRAND
 * by default, `?brand=` honoured only on EVENT_X_BRAND_ALLOWLIST; a recognised
 * brand brings its colourway and light/dark shell, `?skin=` overrides) with
 * the extension's Lock in line under every row; the panel opens under the row,
 * prices from the same scan and leaves the row reading "Protected · floor or
 * cap". Two shells (a phone, and a venue's desktop My Trades table; `?shell=table`)
 * and two views: the trader's, and Venue view (`?view=venue`), the host's side of
 * the same rows read from GET /api/venue-view (retail-safe, no token: venues
 * compared, the winner, two-word refusals, hedge cost, the spread and the host's
 * share). The board is GET /board.
 * GET /partner
 * (operator token) is the host's console: volume protected, credits paid to
 * their users, cost of protection, own-book share, refusals, revenue share
 * (EVENT_X_PARTNER_SHARE_PCT, default 50).
 *
 * Funnel (mirrors the perp demo's admin funnel): page loads are counted when
 * served; board taps and Protect toggles arrive as tiny beacons on
 * POST /api/metrics carrying only an anonymous per-tab session id and the
 * tapped ticker — every financial field is filled in from the server's own
 * scan. Read it at GET /api/admin/funnel (EVENT_X_ADMIN_TOKEN), reset with
 * POST /api/admin/funnel/reset. Persisted as one JSON file, flushed each
 * minute when dirty.
 *
 * Run: npx tsx services/api/scripts/eventProtectXDemoService.ts
 * Env: EVENT_X_PORT (default 8792) · EVENT_X_CONTRACTS (default 150)
 *      EVENT_X_TAKE_BPS (share of gross, default 1000) · EVENT_X_MIN_TAKE_BPS
 *      (minimum fee, bps of stake, default 25; 0 disables) · EVENT_X_DEFAULT_TIER
 *      (tight|balanced|wide, default balanced) · EVENT_X_LEDGER_PATH · EVENT_X_BOARD_ROWS
 *      EVENT_X_MAX_EV_COST_BPS (ceiling on protection's EV cost, default 300; 0 = off)
 *      EVENT_X_FAR_OUT_HOURS (no cross-venue route on a game further out than this when the
 *      market's own No side is empty and the feed has no book, default 24; 0 = off)
 *      EVENT_X_KEEP_WARM_MS (the scan is refreshed on this timer with or without visitors, default 60s)
 *      EVENT_X_STALE_MAX_MS (backstop: a cached scan older than this is not served before its
 *      refresh, default 5m) · EVENT_X_STALE_WAIT_MS (how long that wait may take, default 20s)
 *      EVENT_X_CRYPTO_SERIES (default KXBTCD,KXETHD) · EVENT_X_CRYPTO_ROWS
 *      EVENT_X_FUNNEL_PATH · EVENT_X_ADMIN_TOKEN (or EVENT_X_DEV_NO_ADMIN=true)
 *      KALSHI_REST_BASE / PM_GAMMA_REST_BASE / PM_CLOB_REST_BASE (relay overrides)
 *      EVENT_X_VIDEO_URL / EVENT_X_VIDEO_POSTER_URL (the live recording on the demo page;
 *      default the bundled file at /media/lockin-live.mp4; "off" hides the block)
 *      EVENT_X_IN_PLAY (on by default; 0 turns it off. A game that has started stays on the board
 *      and can be quoted and locked in from the books as they stand, for EVENT_X_IN_PLAY_HOURS
 *      after the start, default 4. One rule for the board and the lock path: crossVenue/lockWindow.ts.)
 *      EVENT_X_ACCESS_CODES (unset: the demo is open, as it always was. Set: the demo is open by
 *      invitation. A browser that has not entered a code gets one page on every address: the mark,
 *      one field, who to write to; a right code sets a 30-day cookie and goes on to the address
 *      asked for. /healthz, the operator's sign-in and the operator's own routes are not asked.
 *      `name:code, name:code`; a bare code is allowed; 8+ characters, no comma or colon.
 *      crossVenue/accessGate.ts.)
 *      EVENT_X_LAB (on by default; off, 0 or false takes it away. THE PRIVATE TEST VERSION at /lab,
 *      for the operator only: every feature of Lock in on live Kalshi prices with a paper account
 *      and no order sent. Its files sit in EVENT_X_LAB_DIR, default a "lab" folder beside the
 *      ledger. Not on /healthz, not linked from any public page. The rest of its settings and
 *      what it does: src/eventCollar/lab/lab.ts.)
 *      EVENT_X_LAB_SHADOW (on by default wherever the test version is; off, 0 or false takes it
 *      away. THE SHADOW RUN at /lab/shadow, for the operator only: the test version buying every
 *      game to a fixed plan, three tickets a game (no rule, stake back, a stop loss), in a paper
 *      account of its own, with the figures of what each did. Its files sit in
 *      EVENT_X_LAB_SHADOW_DIR, default a "lab-shadow" folder beside the ledger. Another
 *      EVENT_X_LAB_SHADOW_RUN number starts a new run with the same plan. The plan and its
 *      settings: src/eventCollar/lab/labShadow.ts.)
 */

import { timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Lab, labConfigFromEnv } from "../src/eventCollar/lab/lab";
import { KalshiLabVenue } from "../src/eventCollar/lab/labKalshi";
import { handleLab, handleLabShadow, isLabPath, isLabShadowPath, LAB_PAGE_PATH, LAB_SHADOW_PAGE_PATH } from "../src/eventCollar/lab/labRoutes";
import { LabShadow, shadowConfigFromEnv } from "../src/eventCollar/lab/labShadow";
import { fileURLToPath } from "node:url";
import { refuseBadAddress, requestUrl } from "../src/eventCollar/requestUrl";
import { accessGateFromEnv, accessGranted, answerAccessRequired, handleAccessForm, readMark, type AccessDeps } from "../src/eventCollar/crossVenue/accessGate";
import { handleOperatorSignIn, isPagePath, OPERATOR_SIGN_IN_PATH, OPERATOR_SIGN_OUT_PATH, operatorCheck, operatorSessionConfigFromEnv, signInLocation, wantsHtml, type OperatorCheck, type SignInDeps } from "../src/eventCollar/crossVenue/operatorSession";
import {
  coerceEventFunnel,
  emptyEventFunnel,
  eventFunnelSummary,
  isEventAction,
  parseAdminAuthFromEnv,
  recordAction,
  recordPageLoad,
  tokenBucketLimiter,
  type EventFunnelState,
  type ProtectContext,
} from "../src/eventCollar/crossVenue/eventFunnel";
import { getOpenMarkets, getRecentTrades, midCents } from "../src/eventCollar/kalshiPublic";
import {
  buildShowcasePosition,
  rankShowcaseCandidates,
  type ShowcaseSelection,
} from "../src/eventCollar/showcasePicker";
import { appendCrossLedger, summarizeCrossLedger } from "../src/eventCollar/crossVenue/crossLedger";
import { retailCrossPayload } from "../src/eventCollar/retailShowcase";
import type { KalshiMarket } from "../src/eventCollar/types";
import { LEAGUE_TEMPLATES, type LeagueTemplate } from "../src/eventCollar/crossVenue/resolutionWhitelist";
import { matchKalshiMarket, parseGameTicker } from "../src/eventCollar/crossVenue/eventMatcher";
import { getPmBook } from "../src/eventCollar/crossVenue/polymarketPublic";
import { evCostBps, quoteCrossWrap } from "../src/eventCollar/crossVenue/crossVenuePricer";
import { getNoAsks, quoteLadderWrap, type NoAskLevel } from "../src/eventCollar/crossVenue/kalshiLadder";
import { novigRouteOf, readReferenceBooks, referenceSourcesFromEnv, type ReferenceBook, type ReferenceCatalogProbe } from "../src/eventCollar/crossVenue/venueBooks";
import { MAPPED_NO_BOOK, NOT_MAPPED, aggregatorBookSourceFromEnv, type AggregatorBookSource, type AggregatorBookStatus, type BookOrigins, type ProphetXStrikes } from "../src/eventCollar/crossVenue/aggregatorBooks";
import { foldProphetXFee, prophetxFeeBpsFromEnv, prophetxFeeForTicker } from "../src/eventCollar/crossVenue/prophetxOrders";
import { farOutGuardFromEnv, farOutVerdict, type FarOutGuardRule } from "../src/eventCollar/crossVenue/farOutGuard";
import { PROTECT_WINDOW_MINUTES, inPlayFromEnv, inPlayMaxMsFromEnv, lockWindow as lockWindowOf, protectWindow, type LockWindow, type ProtectWindowWhy } from "../src/eventCollar/crossVenue/lockWindow";
import { inPlayConfig } from "../src/eventCollar/crossVenue/shadowCounterfactuals";
import { markGapGuardFromEnv, markGapVerdict, type MarkGapGuardRule } from "../src/eventCollar/crossVenue/markGapGuard";
import { readReferencePrints, referencePrintSourcesFromEnv, type ReferencePrint } from "../src/eventCollar/crossVenue/venuePrints";
import {
  DEFAULT_CROSS_CONFIG,
  type CollarTerms,
  type CrossQuoteResult,
  type CrossSearchConfig,
  type HedgeRoute,
  type MatchedPair,
  type PmBook,
  type ProtectionTier,
  type RouteCheck,
} from "../src/eventCollar/crossVenue/types";
import { renderEventXAppHtml, renderFunnelHtml, renderReceiptsHtml } from "./eventProtectXAppHtml";
import { DEFAULT_EMBED_BRAND, DEFAULT_LIVE_VIDEO, brandRecordUrl, renderEventEmbedHtml, renderPartnerCtaHtml, renderPartnerHtml, resolveBrand, type LiveVideo } from "./eventProtectEmbedHtml";
import { createOnchainProxy, onchainDemoOrigin } from "./eventProtectXOnchainProxy";
import { serveMedia } from "../src/eventCollar/crossVenue/mediaFiles";
import { slateLinkKey, slateSlugOf } from "../src/eventCollar/crossVenue/venueSlate";
import { renderVCard, vcardFilename, type CardContact } from "../src/eventCollar/crossVenue/cardContact";
import { applyMinimumCredit, describeMinimumCredit, minimumCreditRuleFromEnv } from "../src/eventCollar/crossVenue/minimumCredit";
import { archiveLedgerFile } from "../src/eventCollar/crossVenue/ledgerArchive";
import { activityFromShadowBody } from "../src/eventCollar/crossVenue/activityRetail";
import { getKalshiBookSides, quoteEarlyClose, type EarlyCloseBooks } from "../src/eventCollar/crossVenue/earlyClose";
import {
  chooseRoute,
  hedgeVenueOf,
  hedgeVenuesFromEnv,
  sameAccountVenuesFromEnv,
  kalshiTailCells,
  polymarketTailCells,
  rulesFor,
  tailProbabilities,
  tailProbabilitiesFromEnv,
  type HedgeRouting,
  type RouteInput,
  type SettlementVenue,
} from "../src/eventCollar/crossVenue/hedgeRouting";
import { roundContracts } from "../src/eventCollar/crossVenue/types";
import { kalshiRuleUrl } from "../src/eventCollar/crossVenue/ruleEvidence";
import { kalshiBase } from "../src/eventCollar/kalshiPublic";
import { etDateOf } from "../src/eventCollar/crossVenue/parlayPicks";

const PORT = Number(process.env.EVENT_X_PORT || process.env.PORT || 8792);
const SHOWCASE_CONTRACTS = Number(process.env.EVENT_X_CONTRACTS || 150);
const LEDGER_PATH = process.env.EVENT_X_LEDGER_PATH || "/tmp/event-demo/cross-quotes.jsonl";
const MAX_MATCH_ATTEMPTS = 10;
/**
 * /onchain: the on-chain demo, passed through from the on-chain venues service, which makes it
 * (eventProtectXOnchainProxy.ts). ONCHAIN_DEMO_ORIGIN is that service's address; "off" takes
 * the path away. Two fixed paths, GET only, and nothing of the request is sent on.
 */
const ONCHAIN_DEMO = createOnchainProxy({ origin: onchainDemoOrigin(process.env.ONCHAIN_DEMO_ORIGIN) });
/** how often each tail happens per league (hedgeRouting.ts), estimates; EVENT_ROUTING_TAIL_PROBS overrides */
const TAIL_PROBABILITIES = tailProbabilitiesFromEnv(process.env);
/**
 * Which hedge venues are offered (hedgeRouting.hedgeVenuesFromEnv): EVENT_HEDGE_VENUES=kalshi,prophetx,novig
 * leaves Polymarket out of every quote, record and receipt until the aggregator lists Poly US.
 * Unset, every route is offered. Shown on healthz.
 */
export const HEDGE_VENUES = hedgeVenuesFromEnv(process.env);
/**
 * Whether the public page names the venues the other side is priced on and routed to
 * (EVENT_X_NAME_HEDGE_VENUES=1). Off by default: the page says "best of 3 venues" and the
 * Venue view letters them (Venue A, B, C; a host that is itself one of them keeps its name),
 * the pitch copy stops naming the recording's venues and the routing partner, and the Parlays
 * tab drops the lock's venue word. Nothing stops being tracked: the scan, the ledger, the
 * receipts and every operator surface carry the real names; only the retail JSON and the page
 * are masked.
 */
export const NAME_HEDGE_VENUES = process.env.EVENT_X_NAME_HEDGE_VENUES === "1";
/** venues whose hedge wallet is a subaccount of the holder's own account (hedgeRouting.sameAccountVenuesFromEnv): no hedge there for a holder standing on them */
export const SAME_ACCOUNT_VENUES = sameAccountVenuesFromEnv(process.env);
/** ProphetX's fee on net gains at settlement; the quote folds each game's own fee, by league, into its book before the walk (prophetxOrders.prophetxFeeForTicker) */
export const PROPHETX_FEE_BPS = prophetxFeeBpsFromEnv(process.env);

/** Why the Novig route has no book, from the signed-dialect reference's reason (venueBooks.ts). */
export function novigAbsenceWords(reason: string | undefined): string {
  if (reason === "not_listed") return "Novig does not list this game yet";
  if (reason === "league_not_covered") return "Novig's catalog is not read for this league";
  if (reason?.startsWith("unreachable")) return `Novig could not be reached (${reason.replace(/^unreachable:\s*/, "")})`;
  if (reason?.startsWith("venue_")) return `Novig answered ${reason.replace(/^venue_/, "").replace(/_/g, " ")}`;
  if (reason) return `Novig's book was not read (${reason})`;
  return "Novig's market was read before its outcome ids were kept; priced again next scan";
}

/** Why the ProphetX route has no book, in the aggregator's four mapping states (aggregatorBooks.ts header). */
export function prophetxAbsenceWords(reason: string | undefined, notes: string[]): string {
  if (reason === NOT_MAPPED) return "the aggregator has not mapped this game on ProphetX yet";
  if (reason === MAPPED_NO_BOOK) return "ProphetX has no book on the opposing strike yet";
  if (reason === "stream_market_not_yet_open") return "the aggregator streams ProphetX from about two days out; not yet";
  if (reason) return `the aggregator's ProphetX stream answered ${reason.replace(/^stream_/, "").replace(/_/g, " ")}`;
  const lookup = notes.find((n) => n.startsWith("aggregator lookup") || n.startsWith("aggregator stream"));
  return lookup ? `ProphetX unread: ${lookup}` : "ProphetX's opposing strike was not read";
}
/** Scanner board caps: how many pairings get live-quoted per refresh. */
const MAX_BOARD_ROWS = Number(process.env.EVENT_X_BOARD_ROWS || 6);
const MAX_CRYPTO_ROWS = Number(process.env.EVENT_X_CRYPTO_ROWS || 2);
/**
 * Ceiling on what protection may cost, in bps of the position's expected value at the market's
 * own odds. Above it the cheapest route is still rich insurance (a wide No-side spread, usually),
 * and refusing beats quoting: the board and the track record stop being dominated by the worst
 * product. 0 disables the ceiling.
 */
export const MAX_EV_COST_BPS = Number(process.env.EVENT_X_MAX_EV_COST_BPS ?? 300);
/**
 * PINNED EXECUTION (EVENT_X_PINNED_TOLERANCE_CENTS; unset = off). A lock on an armed ticker is
 * pinned to the venue the executor can send an order to, while the engine prices both routes.
 * When the other route is cheaper for us but the holder's floor, cap and credit on the pinned
 * route are each within this many cents of it (0 = equal or better), the quote stands and the
 * EV-cost ceiling is judged on the cheaper route's cost: the holder is offered the same deal they
 * would get anywhere, and the execution premium is ours, disclosed on the quote. Terms worse than
 * the tolerance leave the pinned route judged on its own cost, as before.
 */
export const PINNED_TOLERANCE_CENTS = pinnedToleranceFromEnv(process.env.EVENT_X_PINNED_TOLERANCE_CENTS);
export function pinnedToleranceFromEnv(raw: string | undefined): number | null {
  if (raw === undefined || raw.trim() === "") return null;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 0 ? n : null;
}

export interface PinnedExecution {
  /** the route the lock is pinned to (where the order goes) */
  route: HedgeRoute;
  /** the route the engine would have taken on cost alone */
  cheapestRoute: HedgeRoute;
  /** the pinned route's EV cost and the cheaper route's; the ceiling is judged on the latter */
  evCostBps: number;
  cheapestEvCostBps: number;
  premiumBps: number;
  /** the holder's terms on each, so the receipt can show they match */
  terms: { floorCents: number; capCents: number; creditCents: number };
  cheapestTerms: { floorCents: number; capCents: number; creditCents: number };
  toleranceCents: number;
}

/**
 * Whether a pinned route may stand in for the cheaper one: both quotable, the other route cheaper
 * for us, and the holder's floor, cap and credit on the pinned route each no more than
 * `toleranceCents` under the other's. Pure; null when the rule is off or does not apply.
 */
export function pinnedExecutionFor(args: {
  pinned: HedgeRoute;
  pinnedQuote: CrossQuoteResult;
  pinnedBps: number | null;
  otherQuote: CrossQuoteResult;
  otherBps: number | null;
  /** the cheaper route's name; absent, the other of the two original routes */
  otherRoute?: HedgeRoute;
  toleranceCents: number | null;
}): PinnedExecution | null {
  const { pinned, pinnedQuote, pinnedBps, otherQuote, otherBps, toleranceCents } = args;
  if (toleranceCents === null || !pinnedQuote.ok || !otherQuote.ok || pinnedBps === null || otherBps === null) return null;
  if (otherBps >= pinnedBps) return null;
  const within = (ours: number, theirs: number) => ours >= theirs - toleranceCents;
  if (!within(pinnedQuote.floorCents, otherQuote.floorCents) || !within(pinnedQuote.capCents, otherQuote.capCents) || !within(pinnedQuote.creditCents, otherQuote.creditCents)) return null;
  return {
    route: pinned,
    cheapestRoute: args.otherRoute ?? (pinned === "kalshi_self" ? "polymarket" : "kalshi_self"),
    evCostBps: pinnedBps,
    cheapestEvCostBps: otherBps,
    premiumBps: pinnedBps - otherBps,
    terms: { floorCents: pinnedQuote.floorCents, capCents: pinnedQuote.capCents, creditCents: pinnedQuote.creditCents },
    cheapestTerms: { floorCents: otherQuote.floorCents, capCents: otherQuote.capCents, creditCents: otherQuote.creditCents },
    toleranceCents,
  };
}
/**
 * MINIMUM CREDIT (src/eventCollar/crossVenue/minimumCredit.ts): 5¢ and 0.25% of stake by default
 * (EVENT_X_MIN_CREDIT_CENTS, EVENT_X_MIN_CREDIT_BPS). The tiers are chosen against the line in
 * the search (searchConfig below), and the scan applies it again before the ceiling, so the
 * board, the embed and the shadow record offer the same tiers and refuse the same events.
 */
export const MIN_CREDIT_RULE = minimumCreditRuleFromEnv(process.env);
/**
 * FAR-OUT GUARD (src/eventCollar/crossVenue/farOutGuard.ts): a game more than EVENT_X_FAR_OUT_HOURS
 * away (default 24) is not routed cross-venue while the market's own No side cannot fund it and the
 * feed has no book for it: the second venue's ask is a placeholder then, not a hedge. Deferred, not
 * lost; priced again every scan and opened once a real book shows or the window is reached.
 */
export const FAR_OUT_GUARD = farOutGuardFromEnv(process.env);
/**
 * MARK-GAP GUARD (src/eventCollar/crossVenue/markGapGuard.ts): a cross-venue quote is refused when
 * the market's own Yes side is wider than EVENT_X_MARK_SPREAD_CENTS (default 20; its mid is a stub,
 * not a mark) or when that mark sits more than EVENT_X_MARK_GAP_CENTS (default 8) from the price the
 * hedge venue's best No ask implies for the same side. Catches the far-out stub (49–51¢ mid against
 * a 77¢ side) the far-out guard lets through once the feed supplies a book. 0 turns a test off.
 */
export const MARK_GAP_GUARD = markGapGuardFromEnv(process.env);
/**
 * EMBED DEMO knobs. `?brand=` on /embed is honoured only for names on the allowlist (fail-closed
 * to "Your Exchange"); the partner console's revenue-share line uses EVENT_X_PARTNER_SHARE_PCT.
 * /partner without the operator token is the public pitch for the console with one CTA
 * (EVENT_X_CONTACT_EMAIL, default michael@atticustrade.com); with it, the console.
 */
const BRAND_ALLOWLIST = process.env.EVENT_X_BRAND_ALLOWLIST || "";
/** What the embed shell calls the host when the link carries no brand (the first screen for a cold visitor). */
const EMBED_BRAND = process.env.EVENT_X_EMBED_BRAND || DEFAULT_EMBED_BRAND;
/** where the public /partner page's "Talk to us" goes */
const CONTACT_EMAIL = process.env.EVENT_X_CONTACT_EMAIL || "michael@atticustrade.com";
const PARTNER_SHARE_PCT = Math.min(100, Math.max(0, Number(process.env.EVENT_X_PARTNER_SHARE_PCT ?? 50)));
/** The track record (its own deploy); the embed's one public link and the desktop pitch's first partner link. */
const TRACK_RECORD_URL = process.env.EVENT_X_SHADOW_URL || "https://atticus-event-shadow.onrender.com";
/**
 * The shadow's slate share key, the same value as on the shadow service. With it, a partner
 * brand's shell links to its own slate page (/slate/<slug>) with a key derived for that slate
 * alone; without it every shell links to the public record.
 */
const SLATE_KEY = process.env.EVENT_SHADOW_SLATE_KEY;
/**
 * The live recording on the demo page (a real position locked and hedged on Kalshi). Served
 * from this service's assets folder at /media/ by default; EVENT_X_VIDEO_URL (and
 * EVENT_X_VIDEO_POSTER_URL) point it at a CDN instead, and EVENT_X_VIDEO_URL=off leaves it out.
 */
const MEDIA_DIR = join(dirname(fileURLToPath(import.meta.url)), "assets");
const LIVE_VIDEO: LiveVideo | null = (() => {
  const src = process.env.EVENT_X_VIDEO_URL?.trim();
  if (src?.toLowerCase() === "off") return null;
  if (!src) return DEFAULT_LIVE_VIDEO;
  return { src, poster: process.env.EVENT_X_VIDEO_POSTER_URL?.trim() || DEFAULT_LIVE_VIDEO.poster };
})();

/**
 * THE BUSINESS CARD: its QR is `/?from=card`. A phone that scans it gets a landing (the sentence,
 * the clip, Save contact, the links) instead of the bare demo; a desktop gets the page as usual.
 * `/contact.vcf` is the "Save contact" behind it. EVENT_X_CARD=off turns both off.
 */
const CARD_CONTACT: CardContact | null =
  process.env.EVENT_X_CARD?.trim().toLowerCase() === "off"
    ? null
    : {
        givenName: "Michael",
        familyName: "William",
        org: "Atticus",
        title: "Founder",
        email: "michael@atticustrade.com",
        phoneE164: "+17186643497",
        linkedin: "https://www.linkedin.com/in/michael-william-5888ba263/",
        site: "https://event.earnandprotect.xyz/",
        note: "Earn & Protect. The Lock in button: a floor and a credit at lock in on any open position, hedged leg for leg.",
      };

/**
 * PARLAYS: the demo's Parlays tab lists the shadow's simulated tickets (the last-leg ledger
 * lives on the shadow service's disk) through GET /api/parlays, a read-through of the shadow's
 * public /api/shadow/parlays. Cached for a minute, stale copy served for ten if the shadow is
 * unreachable, then an honest "unavailable". Retail shape end to end; nothing is re-priced here.
 */
const PARLAYS_SOURCE = `${TRACK_RECORD_URL.replace(/\/+$/, "")}/api/shadow/parlays`;
const PARLAYS_FRESH_MS = 60_000;
const PARLAYS_STALE_MS = 10 * 60_000;
const PARLAYS_TIMEOUT_MS = Number(process.env.EVENT_X_PARLAYS_TIMEOUT_MS || 6_000);

/**
 * One read-through of a public shadow URL: fresh for a minute, the stale copy for ten when the
 * shadow is unreachable, then null for an honest "unavailable". `shape` turns the shadow's body
 * into what this service serves (identity for parlays; the retail activity cut for activity),
 * and runs once per fetch, not per request.
 */
function shadowReadThrough(source: string, shape: (body: string) => string): (nowMs: number) => Promise<string | null> {
  let cache: { body: string; atMs: number } | null = null;
  let inflight: Promise<string | null> | null = null;
  return async (nowMs: number) => {
    if (cache && nowMs - cache.atMs < PARLAYS_FRESH_MS) return cache.body;
    if (!inflight) {
      inflight = (async () => {
        try {
          const r = await fetch(source, { signal: AbortSignal.timeout(PARLAYS_TIMEOUT_MS), headers: { accept: "application/json" } });
          if (!r.ok) throw new Error(`shadow answered ${r.status}`);
          const raw = await r.text();
          const parsed = JSON.parse(raw) as { ok?: unknown };
          if (parsed.ok !== true) throw new Error("shadow body not ok");
          const body = shape(raw);
          cache = { body, atMs: Date.now() };
          return body;
        } catch {
          return cache && Date.now() - cache.atMs < PARLAYS_STALE_MS ? cache.body : null;
        } finally {
          inflight = null;
        }
      })();
    }
    return inflight;
  };
}
/**
 * The one venue word in the parlays' retail shape is the lock's `venue` (where the other side
 * goes). With venue naming off it is nulled on the way through; the shadow's own record keeps it.
 */
export function maskParlayVenues(body: string): string {
  const strip = (x: unknown): unknown => {
    if (Array.isArray(x)) return x.map(strip);
    if (x && typeof x === "object") {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(x as Record<string, unknown>)) out[k] = k === "venue" && typeof v === "string" ? null : strip(v);
      return out;
    }
    return x;
  };
  return JSON.stringify(strip(JSON.parse(body)));
}
const fetchParlays = shadowReadThrough(PARLAYS_SOURCE, (body) => (NAME_HEDGE_VENUES ? body : maskParlayVenues(body)));

/**
 * ACTIVITY: the demo's Activity tab lists the record's finished positions (settled at the
 * venue's official result, or closed early) through GET /api/activity, cut to retail shape
 * from the shadow's public /api/shadow. Same cache rhythm as parlays. Outcomes only: what it
 * ended at with the lock, what it would have ended at without, what was paid at open.
 */
const ACTIVITY_SOURCE = `${TRACK_RECORD_URL.replace(/\/+$/, "")}/api/shadow`;
const fetchActivity = shadowReadThrough(ACTIVITY_SOURCE, (body) => {
  const parsed = JSON.parse(body) as { at?: unknown };
  return JSON.stringify({ ok: true, at: typeof parsed.at === "string" ? parsed.at : new Date().toISOString(), ...activityFromShadowBody(parsed) });
});

/** Kalshi crypto strike series admitted to the board (self-hedge route only). */
const CRYPTO_SERIES = (process.env.EVENT_X_CRYPTO_SERIES || "KXBTCD,KXETHD")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
const CRYPTO_ASSET_NAMES: Record<string, string> = {
  KXBTCD: "Bitcoin",
  KXETHD: "Ethereum",
};
const CRYPTO_PARITY_NOTE =
  "the hedge is the locked market's own No side; settlement is identical by construction";
const CRYPTO_PM_NOT_OFFERED =
  "not offered for crypto: the venues settle on different index feeds, so a cross-venue hedge would not be the same trade";

// Funnel counters: in-memory, restored from one JSON file at boot, flushed at
// most once a minute when dirty (same rhythm as the perp demo). Admin-only to
// read; fail-closed when no token is configured.
const FUNNEL_PATH = process.env.EVENT_X_FUNNEL_PATH || "/tmp/event-demo/funnel.json";
const adminAuth = parseAdminAuthFromEnv(process.env);
/**
 * THE OPERATOR'S SIGN-IN (operatorSession.ts). The token is sent in a header by a script and at
 * /operator by a browser, which then holds a cookie; a page opened with the token in its address
 * is sent on without it. The cookie counts on the operator's own paths (/api/admin/*,
 * /admin/funnel) and, on the paths a visitor also reads (/partner, /api/showcase, /api/receipts,
 * the early-close quote), only when the address asks with as=operator, so a signed-in operator
 * showing the demo sees what the visitor sees.
 */
const OP_SESSION = operatorSessionConfigFromEnv(process.env);
const signInAttempts = tokenBucketLimiter(8, 60_000);
const signInAttemptsAll = tokenBucketLimiter(120, 60_000);
/**
 * THE PRIVATE TEST VERSION (src/eventCollar/lab). Made here and started only when this service
 * listens: the shadow worker imports this file, and must not run a second copy of the loop.
 * Until it is started or asked for, it reads nothing and writes nothing.
 */
// one reader of Kalshi for both paper accounts: what it has read is kept once, and when Kalshi says "too many" both hold off
const LAB_VENUE = new KalshiLabVenue();
const LAB = new Lab(labConfigFromEnv(process.env, join(dirname(LEDGER_PATH), "lab")), {
  venue: LAB_VENUE,
  // eslint-disable-next-line no-console
  log: (line) => console.warn(line),
});
/**
 * THE SHADOW RUN (src/eventCollar/lab/labShadow.ts): the test version buying to a fixed plan in
 * a paper account of its own, in a "lab-shadow" folder beside the ledger. The operator's, like
 * the test version, and there only while the test version is. Started with it, below.
 */
const LAB_SHADOW = new LabShadow(shadowConfigFromEnv(process.env, join(dirname(LEDGER_PATH), "lab-shadow"), LAB.cfg), {
  venue: LAB_VENUE,
  // eslint-disable-next-line no-console
  log: (line) => console.warn(line),
});
const isOperatorOnlyPath = (pathname: string): boolean => pathname.startsWith("/api/admin/") || pathname === "/admin/funnel" || isLabPath(pathname);
const operatorOf = (req: IncomingMessage, url: URL): OperatorCheck =>
  operatorCheck({ auth: adminAuth, cfg: OP_SESSION, headers: req.headers, method: req.method ?? "GET", url, operatorOnlyPath: isOperatorOnlyPath(url.pathname), nowMs: Date.now() });
const SIGN_IN_DEPS: SignInDeps = {
  auth: adminAuth,
  cfg: OP_SESSION,
  service: "Earn & Protect event demo",
  links: [
    { href: "/admin/funnel", label: "Funnel" },
    { href: "/partner?as=operator", label: "Partner console" },
    ...(LAB.cfg.on ? [{ href: LAB_PAGE_PATH, label: "Private test version" }] : []),
    ...(LAB_SHADOW.cfg.on ? [{ href: LAB_SHADOW_PAGE_PATH, label: "Shadow run" }] : []),
  ],
  // per caller, and across all callers: the caller's address is read from a header a caller can write
  allowAttempt: (who, nowMs) => signInAttempts.allow(who, nowMs) && signInAttemptsAll.allow("all", nowMs),
  operatorOnlyPath: isOperatorOnlyPath,
};
/** The access code (crossVenue/accessGate.ts): off unless EVENT_X_ACCESS_CODES is set. */
const ACCESS = accessGateFromEnv(process.env.EVENT_X_ACCESS_CODES, "EVENT_X_ACCESS_CODES");
const ACCESS_PATH = "/access";
const accessAttempts = tokenBucketLimiter(8, 60_000);
const accessAttemptsAll = tokenBucketLimiter(120, 60_000);
const ACCESS_DEPS: AccessDeps = {
  gate: ACCESS,
  product: "Lock in",
  action: ACCESS_PATH,
  fallback: "/",
  allowedNext: (pathname) => isPagePath(pathname) && pathname !== ACCESS_PATH && pathname !== OPERATOR_SIGN_IN_PATH && pathname !== OPERATOR_SIGN_OUT_PATH,
  contact: CONTACT_EMAIL,
  mark: readMark(join(dirname(fileURLToPath(import.meta.url)), "assets", "atticus-lockup.svg")),
  // per caller, and across all callers: the caller's address is read from a header a caller can write
  allowAttempt: (who, nowMs) => accessAttempts.allow(who, nowMs) && accessAttemptsAll.allow("all", nowMs),
  // eslint-disable-next-line no-console
  onResult: (r) => console.log(r.ok ? `[event-protect-x] access code "${r.name}" accepted` : `[event-protect-x] access code refused (${r.why === "wait" ? "too many attempts" : "no match"})`),
};
const metricsLimiter = tokenBucketLimiter(Number(process.env.EVENT_X_RATE_METRICS_PER_MIN || 30), 60_000);
/** early-close quotes hit the venues' books live on every call; one bucket per visitor keeps that honest */
const closeQuoteLimiter = tokenBucketLimiter(Number(process.env.EVENT_X_RATE_CLOSE_PER_MIN || 20), 60_000);
const METRICS_BODY_LIMIT = 2_048;
let funnelState: EventFunnelState = loadFunnel();
let funnelDirty = false;

function loadFunnel(): EventFunnelState {
  try {
    if (!existsSync(FUNNEL_PATH)) return emptyEventFunnel();
    return coerceEventFunnel(JSON.parse(readFileSync(FUNNEL_PATH, "utf8")));
  } catch (err) {
    // A corrupt counter file must never keep the demo from booting.
    console.error(`[event-protect-x] funnel load failed, starting empty: ${(err as Error).message}`);
    return emptyEventFunnel();
  }
}

/** Atomic write (temp + rename) so a crash mid-flush cannot leave a torn file. */
function flushFunnel(): void {
  if (!funnelDirty) return;
  funnelDirty = false;
  try {
    mkdirSync(dirname(FUNNEL_PATH), { recursive: true });
    const tmp = `${FUNNEL_PATH}.tmp`;
    writeFileSync(tmp, JSON.stringify(funnelState));
    renameSync(tmp, FUNNEL_PATH);
  } catch (err) {
    funnelDirty = true;
    console.error(`[event-protect-x] funnel save failed: ${(err as Error).message}`);
  }
}

function clientIp(req: IncomingMessage): string {
  const fwd = req.headers["x-forwarded-for"];
  const first = Array.isArray(fwd) ? fwd[0] : fwd;
  return (first ?? "").split(",")[0].trim() || req.socket.remoteAddress || "unknown";
}

/** Read a small body; null when it exceeds `limit`. Oversize input is drained so the 413 still lands. */
function readBody(req: IncomingMessage, limit: number): Promise<string | null> {
  return new Promise((resolve) => {
    let size = 0;
    let over = false;
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (over) return;
      if (size > limit) {
        over = true;
        chunks.length = 0;
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(over ? null : Buffer.concat(chunks).toString("utf8")));
    req.on("error", () => resolve(null));
  });
}

function parseTier(v: string | undefined): ProtectionTier {
  return v === "tight" || v === "balanced" || v === "wide" ? v : DEFAULT_CROSS_CONFIG.defaultTier;
}

/**
 * Other regulated exchanges' books for the same game, read beside the two hedge books so every
 * open records what a hedge there would have cost (REFERENCE_BOOK_* in the env; unset, none are
 * read). Price reference only: they never pick the route or change the quote.
 */
const referenceBooks = referenceSourcesFromEnv(process.env);
/**
 * An exchange that publishes only yesterday's tape (REFERENCE_PRINTS_HOST; unset, none is read):
 * the opposing side's last print there is kept beside the price the live hedge paid. Never priced
 * as a route, never touches the quote.
 */
const referencePrints = referencePrintSourcesFromEnv(process.env);
/**
 * The aggregator's cross-venue feed as the first source of the books every sports quote is priced
 * from (AGGREGATOR_KEY_ID + AGGREGATOR_PRIVATE_KEY_HEX; unset, the venues are read directly as
 * before). The mapping must agree with ours before a book is trusted; anything it cannot supply
 * falls back to the direct read, pair by pair, so a partner outage never becomes a refusal.
 */
const aggregatorBooks = aggregatorBookSourceFromEnv(process.env);
// one line in the service log at boot, so a deploy's pricing source is visible without the operator token
console.log(
  aggregatorBooks.source
    ? `[pricing-source] aggregator feed first (${aggregatorBooks.source.status().host}; key …${aggregatorBooks.source.status().keyIdTail}, public key ${aggregatorBooks.source.status().publicKeyHex}); venues read directly behind it`
    : `[pricing-source] venues read directly (aggregator key not set${aggregatorBooks.notes.length ? `: ${aggregatorBooks.notes.join("; ")}` : ""})`,
);

/** The operator's view of the pricing source: configured or not, counters, never the key. */
export function pricingSourceStatus(): { aggregator: AggregatorBookStatus | { configured: false }; notes: string[] } {
  return { aggregator: aggregatorBooks.source ? aggregatorBooks.source.status() : { configured: false }, notes: aggregatorBooks.notes };
}

/**
 * What each configured reference venue lists for one of our leagues, as its catalog answers
 * (venueBooks.ts, signedCatalogProbe): the operator's diagnostic behind a run of "not listed".
 * Venues whose dialect has no catalog to ask are named with no queries. Never throws.
 */
export async function referenceCatalog(league: string): Promise<{ league: string; configured: string[]; notes: string[]; probes: ReferenceCatalogProbe[] }> {
  const probes = await Promise.all(
    referenceBooks.sources.map(async (s): Promise<ReferenceCatalogProbe> => {
      if (!s.catalog) return { id: s.id, league, queries: [] };
      try {
        return await s.catalog(league);
      } catch (err) {
        return { id: s.id, league, queries: [{ query: "", count: null, winners: null, ourClubs: null, error: String(err instanceof Error ? err.message : err).slice(0, 160), leaguesSeen: {}, sample: [] }] };
      }
    }),
  );
  return { league, configured: referenceBooks.sources.map((s) => s.id), notes: referenceBooks.notes, probes };
}

/** The aggregator source itself, for the shadow worker's held books (its lookup and its key stay inside it); null when the key is not set. */
export function aggregatorSource(): AggregatorBookSource | null {
  return aggregatorBooks.source;
}

/** A comma list of cent offsets from the env ("3,5,8,…"), or the default grid when unset or junk. */
function offsetsFromEnv(raw: string | undefined, dflt: number[]): number[] {
  if (!raw || !raw.trim()) return dflt;
  const out = [...new Set(raw.split(",").map((v) => Number(v.trim())).filter((n) => Number.isInteger(n) && n > 0 && n < 100))].sort((a, b) => a - b);
  return out.length ? out : dflt;
}

export function searchConfig(): CrossSearchConfig {
  const minTake = process.env.EVENT_X_MIN_TAKE_BPS;
  return {
    ...DEFAULT_CROSS_CONFIG,
    // how far under the mark a floor and over it a cap may sit; the defaults reach 45c either way
    floorOffsetsCents: offsetsFromEnv(process.env.EVENT_X_FLOOR_OFFSETS, DEFAULT_CROSS_CONFIG.floorOffsetsCents),
    capOffsetsCents: offsetsFromEnv(process.env.EVENT_X_CAP_OFFSETS, DEFAULT_CROSS_CONFIG.capOffsetsCents),
    takeBps: Number(process.env.EVENT_X_TAKE_BPS || DEFAULT_CROSS_CONFIG.takeBps),
    minTakeBpsOfStake:
      minTake !== undefined && minTake !== "" ? Math.max(0, Number(minTake)) : DEFAULT_CROSS_CONFIG.minTakeBpsOfStake,
    defaultTier: parseTier(process.env.EVENT_X_DEFAULT_TIER),
    // the tiers resolve among collars that clear the credit line, so Max upside is never a penny collar the line then strikes
    minimumCredit: MIN_CREDIT_RULE,
  };
}

/** One scanner-board row: a live-quoted protection on one event. */
export interface BoardRow {
  kind: "sports" | "crypto";
  league: string;
  kalshiTicker: string;
  kalshiSide: string;
  /** full display name of the protected side */
  sideName: string;
  eventTitle: string;
  /** when protection locks: game start (sports) or market close (crypto), ISO */
  eventTimeIso: string;
  /** the game is on and the board is quoting it in play (EVENT_X_IN_PLAY); never on crypto */
  live: boolean;
  markCents: number;
  /** the simulated position behind the row: size and the real print it was entered at */
  contracts: number;
  entryCents: number;
  floorCents: number;
  capCents: number;
  creditCents: number;
  /** what the holder keeps at worst: floor × contracts + credit, in cents */
  floorTotalCents: number;
  /** cost of the protection in bps of the naked position's EV (negative = protection beats naked) */
  evCostBps: number;
  /** which hedge route won this event's quote */
  route: HedgeRoute;
  /** which protection tier the row's terms are (the default tier) */
  tier: ProtectionTier;
  /** how many distinct tiers the venues funded for this event */
  tierCount: number;
}

export interface CrossShowcasePayload {
  ok: boolean;
  at: string;
  pair: {
    kind: "sports" | "crypto";
    league: string;
    kalshiTicker: string;
    kalshiTitle: string;
    kalshiSide: string;
    /** full display name of the protected side */
    sideName: string;
    /** the other side of the event (sports opponent); null when not applicable */
    opponent: string | null;
    eventTitle: string;
    /** when protection locks: game start (sports) or market close (crypto), ISO */
    eventTimeIso: string;
    parityNote: string;
    yesBidCents: number;
    yesAskCents: number;
    markCents: number;
    /** cross-venue pairing details; null for self-hedge-only events */
    pmEventSlug: string | null;
    pmYesPriceMilli: number;
  } | null;
  position: {
    contracts: number;
    entryCents: number;
    entrySource: string;
    entryTime: string | null;
  } | null;
  quote: CrossQuoteResult | null;
  /** which hedge route funded the showcased quote (null on refusals) */
  route: HedgeRoute | null;
  /** every route examined for the showcased event */
  routesChecked: RouteCheck[];
  /** true EV cost of the showcased quote, bps (null on refusals) */
  evCostBps: number | null;
  /** every quotable event, ranked by what the protection really costs */
  board: BoardRow[];
  error?: string;
}

/** Verified pairings are stable for a game; cache them to spare the Gamma API. */
const pairCache = new Map<string, MatchedPair | null>();

/**
 * The window a game can be locked in (crossVenue/lockWindow.ts): pre-game from seven days out, and
 * with in play on (the default; EVENT_X_IN_PLAY=0 turns it off) through the last 45 minutes and
 * the game itself, for EVENT_X_IN_PLAY_HOURS (default 4) after the start. One rule for the board,
 * the quote, the lock, and the list the extension marks games from; the extension never works it
 * out from the venue's page.
 */
export { PROTECT_WINDOW_MINUTES, protectWindow, inPlayFromEnv, type LockWindow, type ProtectWindowWhy };
export const IN_PLAY = inPlayFromEnv();
export const IN_PLAY_MAX_MS = inPlayMaxMsFromEnv();
export function lockWindow(startIso: string, now: Date, inPlay = IN_PLAY): LockWindow {
  return lockWindowOf(startIso, now, inPlay, IN_PLAY_MAX_MS);
}

export function boardWindowOk(startIso: string, now: Date, inPlay = IN_PLAY): { open: boolean; live: boolean } {
  const w = lockWindow(startIso, now, inPlay);
  return { open: w.open, live: w.live };
}

/**
 * Cheap horizon pre-filter from the game date in the Kalshi ticker: a league
 * that plays weekly lists next week's slate too, and those games would burn
 * match attempts only to fail the showcase window afterwards. Unparseable
 * tickers pass through (the matcher decides). The ticker's date is the game's
 * ET calendar date, so it is compared with today's ET date (whole days): an
 * evening game stays listed through its own night, when a UTC clock has already
 * rolled to the next date, and through the next day; one day of slack covers
 * the 7-day edge.
 */
export function gameDateWithinHorizon(
  ticker: string,
  template: (typeof LEAGUE_TEMPLATES)[number],
  now: Date,
  horizonDays = 7,
): boolean {
  const parsed = parseGameTicker(ticker, template);
  if (!parsed) return true;
  const gameMs = Date.parse(`${parsed.dateIso}T00:00:00Z`);
  const todayMs = Date.parse(`${etDateOf(now.getTime())}T00:00:00Z`);
  if (!Number.isFinite(gameMs) || !Number.isFinite(todayMs)) return true;
  const days = Math.round((gameMs - todayMs) / 86_400_000);
  return days >= -1 && days <= horizonDays + 1;
}

/**
 * In play on: the games under way lead a league's ranking, in the ranking's own order among
 * themselves, so the board reaches them inside its match budget; the rest follow unchanged. The
 * kickoffs come from the pairing, cached, the same read listGameMarkets makes.
 */
async function liveFirst<T extends { m: KalshiMarket }>(ranked: T[], template: LeagueTemplate, now: Date): Promise<T[]> {
  const starts = await Promise.all(ranked.map((c) => kickoffFor(c.m, template).catch(() => null)));
  const live = starts.map((iso) => (iso ? boardWindowOk(iso, now, true).live : false));
  return ranked.map((c, i) => ({ c, i })).sort((a, b) => Number(live[b.i]) - Number(live[a.i]) || a.i - b.i).map((x) => x.c);
}

/** Candidate ordering: quotable band first, moderately-favored side, tight spread. */
function rankCandidates(
  markets: KalshiMarket[],
  template?: (typeof LEAGUE_TEMPLATES)[number],
  now: Date = new Date(),
): Array<{ m: KalshiMarket; mark: number }> {
  return markets
    .filter((m) => m.status === "active")
    .filter((m) => !template || gameDateWithinHorizon(m.ticker, template, now))
    .map((m) => ({ m, mark: midCents(m) }))
    .filter(
      ({ m, mark }) =>
        mark >= 15 && mark <= 85 && m.yesBidCents > 0 && m.yesAskCents < 100,
    )
    .sort((a, b) => {
      const da = Math.abs(a.mark - 60);
      const db = Math.abs(b.mark - 60);
      if (da !== db) return da - db;
      const sa = a.m.yesAskCents - a.m.yesBidCents;
      const sb = b.m.yesAskCents - b.m.yesBidCents;
      if (sa !== sb) return sa - sb;
      return new Date(a.m.closeTime).getTime() - new Date(b.m.closeTime).getTime();
    });
}

/** One fully-quoted event candidate, sports or crypto, display-ready. */
export interface CandidateResult {
  kind: "sports" | "crypto";
  league: string;
  /** the protected Kalshi market with live prices */
  market: KalshiMarket;
  /** cross-venue pairing (sports only) */
  pair: MatchedPair | null;
  sideName: string;
  eventTitle: string;
  eventTimeIso: string;
  parityNote: string;
  fingerprint: string;
  markCents: number;
  position: ReturnType<typeof buildShowcasePosition>;
  quote: CrossQuoteResult;
  /** winning route (null when every route refused) */
  route: HedgeRoute | null;
  /** EV cost of the winning quote (null when every route refused) */
  evBps: number | null;
  routesChecked: RouteCheck[];
  /**
   * Set when the quote was pinned to the venue the executor can send to, another route was
   * cheaper for us, and the holder's terms on the pinned route are no worse than that route's
   * (within PINNED_TOLERANCE_CENTS). The ceiling is then judged on the cheaper route's cost — the
   * deal the holder is offered is the same deal — and the difference is ours to carry, disclosed
   * here as the execution premium. Absent when the rule is off or did not apply.
   */
  pinnedExecution?: PinnedExecution;
  /**
   * How the hedge venue was chosen against the holder's venue (hedgeRouting.ts): each route's
   * all-in cost (EV plus the tails priced), the gates, the reason, the tails in the holder's
   * venue's words. Sports only; the board judges it with the holder on Kalshi.
   */
  routing?: HedgeRouting;
  /**
   * The live books each route was priced from, kept so the shadow run can
   * re-price the same moment under other rules or sizes (counterfactuals)
   * without another venue call. Absent when the venue was unreachable.
   */
  books: { pmNoBook?: PmBook; noAsks?: NoAskLevel[]; pxNoBook?: PmBook; prophetx?: ProphetXStrikes; references?: ReferenceBook[]; prints?: ReferencePrint[] };
  /** where each route's book came from: the aggregator's feed first, the venue directly behind it (sports only) */
  bookOrigins?: BookOrigins;
  /** the aggregator's own account of what it could not supply for this pair; empty when it supplied everything */
  aggregatorNotes?: string[];
  /** the game had started when this was quoted (quoteOne, in play on): the record and the holder's answer say so */
  inPlay?: true;
}

async function showcasePositionFor(ticker: string, markCents: number) {
  let trades: Awaited<ReturnType<typeof getRecentTrades>> = [];
  try {
    trades = await getRecentTrades(ticker);
  } catch {
    trades = [];
  }
  return buildShowcasePosition(trades, markCents, SHOWCASE_CONTRACTS);
}

/**
 * Quote one verified sports pairing on BOTH hedge routes and keep the cheaper.
 * Position from real prints; each hedge walked through its venue's live book.
 * Throws only when both venues are unreachable (counts toward the breaker);
 * a single unreachable venue becomes that route's honest refusal.
 */
async function quoteSportsCandidate(
  pair: MatchedPair,
  markCents: number,
  now: Date,
  /** a real holder's position (the lock path); absent, the showcase builds one from public prints */
  given?: ReturnType<typeof buildShowcasePosition>,
  /**
   * Pin the hedge to one route instead of taking the cheaper. The lock path pins a ticker that is
   * armed for live orders to the venue the executor can send to; the other route is still checked
   * and disclosed in routesChecked. A pinned route that refuses is the quote's refusal.
   */
  pinRoute?: HedgeRoute,
  /**
   * Where the holder's position lives and which venues the executor can send to now. Absent (the
   * board), the holder is on Kalshi and both routes are on paper.
   */
  routingInputs?: { holderVenue: SettlementVenue; executable: Record<HedgeRoute, boolean> },
  /**
   * Past the pre-game cutoff with in play on (the last 45 minutes, or the game under way): the
   * pricers' lead-time gate is set aside, the same config the shadow's in-game read uses;
   * everything else prices as before the game. Set by the board scan and by quoteOne (the lock path).
   */
  inPlay = false,
): Promise<CandidateResult> {
  const position = given ?? (await showcasePositionFor(pair.kalshi.ticker, markCents));

  // the reference read never throws: a venue that is down is one unlisted reference, not a failed quote
  const referencesP = readReferenceBooks(referenceBooks.sources, pair, now);
  const printsP = readReferencePrints(referencePrints.sources, pair, now);
  // The aggregator's feed is read first (never throws); whatever it did not supply is read from
  // the venue directly, so a partner outage prices the way the record always has.
  const agg = aggregatorBooks.source ? await aggregatorBooks.source.read(pair, now) : null;
  const offered = HEDGE_VENUES.routes;
  const bookOrigins: BookOrigins | undefined = agg
    ? { polymarket: agg.pmNoBook ? "aggregator" : "direct", kalshi: agg.noAsks ? "aggregator" : "direct", ...(agg.prophetx ? { prophetx: "aggregator" as const } : {}) }
    : undefined;
  const [pmRes, ladderRes] = await Promise.allSettled([
    agg?.pmNoBook ? Promise.resolve(agg.pmNoBook) : getPmBook(pair.pm.tokenIds[pair.pmNoOutcomeIndex]),
    agg?.noAsks ? Promise.resolve(agg.noAsks) : getNoAsks(pair.kalshi.ticker),
  ]);
  const references = [...(await referencesP), ...(agg?.references ?? [])];
  const prints = await printsP;
  // the ProphetX route's book is the aggregator's own read of the opposing strike (the same read
  // the reference column shows); raw venue prices, the fee folded only for the walk
  const pxRef = agg?.references.find((r) => r.id === "aggregated_mm");
  const pxRawBook: PmBook | undefined = pxRef?.book ?? undefined;
  if (pmRes.status === "rejected" && ladderRes.status === "rejected" && !pxRawBook && !references.some((r) => r.id === "signed_v3" && r.book)) {
    throw new Error("both hedge venues unreachable");
  }

  const base = {
    pair,
    markCents,
    entryCents: position.entryCents,
    contracts: position.contracts,
    now,
    config: inPlay ? inPlayConfig(searchConfig()) : searchConfig(),
  };
  const notOffered = (venue: string): CrossQuoteResult => ({ ok: false, code: "route_not_offered", detail: `${venue} is not offered as a hedge venue tonight (EVENT_HEDGE_VENUES)` });
  const pmQuote: CrossQuoteResult = !offered.includes("polymarket")
    ? notOffered("Polymarket")
    : pmRes.status === "fulfilled"
      ? quoteCrossWrap({ ...base, noBook: pmRes.value })
      : {
          ok: false,
          code: "pm_book_empty",
          detail: "Polymarket's book API is unreachable from this machine right now",
        };
  const ladderQuote: CrossQuoteResult = !offered.includes("kalshi_self")
    ? notOffered("Kalshi")
    : ladderRes.status === "fulfilled"
      ? quoteLadderWrap({ ...base, noAsks: ladderRes.value })
      : {
          ok: false,
          code: "kalshi_book_empty",
          detail: "Kalshi's orderbook API is unreachable right now",
        };
  const pxQuote: CrossQuoteResult = !offered.includes("prophetx")
    ? notOffered("ProphetX")
    : !aggregatorBooks.source
      ? { ok: false, code: "prophetx_book_empty", detail: "ProphetX's book is read through the aggregator, and no aggregator key is set" }
      : !agg?.prophetx || !pxRawBook
        ? { ok: false, code: "prophetx_book_empty", detail: prophetxAbsenceWords(pxRef?.reason, agg?.notes ?? []) }
        : quoteCrossWrap({
            ...base,
            noBook: foldProphetXFee(pxRawBook, prophetxFeeForTicker(pair.kalshi.ticker)),
            hedgeOn: {
              venue: "prophetx",
              strikeId: agg.prophetx.hedgeStrikeId,
              ...(agg.prophetx.offsetStrikeId ? { offsetStrikeId: agg.prophetx.offsetStrikeId } : {}),
              outcome: pair.pm.outcomes[pair.pmNoOutcomeIndex],
            },
          });
  // the Novig route's book is the venue's own market, read as the signed-dialect reference (the
  // same read the reference column shows), the fee folded as the market's rule says; the ids on
  // the listing are what an order there needs
  const nv = novigRouteOf(references);
  const nvRef = references.find((r) => r.id === "signed_v3");
  const nvQuote: CrossQuoteResult = !offered.includes("novig")
    ? notOffered("Novig")
    : !nvRef
      ? { ok: false, code: "novig_book_empty", detail: "Novig's book is not read: set REFERENCE_BOOK_SIGNED_HOST or VENUE_API_HOST" }
      : !nv
        ? { ok: false, code: "novig_book_empty", detail: novigAbsenceWords(nvRef.reason) }
        : quoteCrossWrap({ ...base, noBook: nv.noBook, hedgeOn: nv.hedgeOn });

  const bpsOf = (q: CrossQuoteResult): number | null =>
    q.ok ? evCostBps(markCents, q.floorCents, q.capCents, q.creditCents, position.contracts) : null;
  const quotes: Record<HedgeRoute, { quote: CrossQuoteResult; bps: number | null }> = {
    polymarket: { quote: pmQuote, bps: bpsOf(pmQuote) },
    kalshi_self: { quote: ladderQuote, bps: bpsOf(ladderQuote) },
    prophetx: { quote: pxQuote, bps: bpsOf(pxQuote) },
    novig: { quote: nvQuote, bps: bpsOf(nvQuote) },
  };
  const routesChecked: RouteCheck[] = (["polymarket", "kalshi_self", "prophetx", "novig"] as const).map((r) => ({
    route: r,
    ok: quotes[r].quote.ok,
    evCostBps: quotes[r].bps,
    creditCents: quotes[r].quote.ok ? (quotes[r].quote as Extract<CrossQuoteResult, { ok: true }>).creditCents : null,
    ...(quotes[r].quote.ok ? {} : { detail: (quotes[r].quote as Extract<CrossQuoteResult, { ok: false }>).detail }),
  }));

  // Route selection (hedgeRouting.ts): every offered route's cost all in, the holder's EV cost plus
  // the tails priced against the holder's venue, behind the gates; the cheapest wins, ties to the
  // holder's own venue (same instrument, zero basis risk). A pinned route is the one the live
  // executor can send to; it is judged like the rest and the reason owns what it costs.
  const holderVenue = routingInputs?.holderVenue ?? "kalshi";
  const executable = routingInputs?.executable ?? { kalshi_self: true, polymarket: true, prophetx: true, novig: true };
  const readAt = now.toISOString();
  const kalshiRuleCells = kalshiTailCells(pair.kalshi.rulesSecondary, kalshiRuleUrl(pair.kalshi.ticker, kalshiBase()), readAt);
  const pmRuleCells = polymarketTailCells(pair.pm.description, `https://gamma-api.polymarket.com/events?slug=${pair.pm.eventSlug}`, readAt);
  const holderRules = rulesFor(holderVenue, pair.league, holderVenue === "kalshi" ? kalshiRuleCells : holderVenue === "polymarket" ? pmRuleCells : undefined);
  const gameStartMs = Date.parse(pair.gameStartTime);
  const kalshiOpen = pair.kalshi.status === "active" && Date.parse(pair.kalshi.closeTime) >= gameStartMs;
  // Gamma's endDate is a nominal date (7pm ET on game day whatever the tip-off), not when the book
  // closes: a Polymarket game market takes orders until it resolves. Open means accepting orders.
  const pmOpen = pair.pm.active && pair.pm.acceptingOrders && !pair.pm.closed;
  // ProphetX lists a game until it starts and settles it on the result; a strike with a book is open
  const pxOpen = Boolean(pxRawBook);
  // Novig lists a game market until it goes live (every GOLIVE voids the resting book); a market the catalog lists open with a book is open
  const nvOpen = Boolean(nv) && !/^(settled|closed|cancel|void|suspend)/i.test(nv?.ref.listing?.outcomes?.marketStatus ?? "");
  const routeInput = (route: HedgeRoute): RouteInput => {
    const q = quotes[route].quote;
    return {
      route,
      ok: q.ok,
      ...(q.ok ? {} : { refusalCode: q.code, refusalDetail: q.detail }),
      evCostBps: quotes[route].bps,
      ...(q.ok
        ? {
            hedge: {
              unitsMilli: "sharesMilli" in q.hedge ? q.hedge.sharesMilli : q.hedge.contractsMilli,
              avgPriceCents: "sharesMilli" in q.hedge ? Math.ceil(q.hedge.avgPriceMilli / 10) : q.hedge.avgPriceCents,
              floorCents: q.floorCents,
              capCents: q.capCents,
            },
            creditCents: q.creditCents,
          }
        : {}),
      gates: {
        gameMatch: true,
        venueOpen: route === "kalshi_self" ? kalshiOpen : route === "prophetx" ? pxOpen : route === "novig" ? nvOpen : pmOpen,
        executable: route === "prophetx" ? executable.prophetx && (agg?.prophetx?.executable ?? true) : executable[route],
        ...(SAME_ACCOUNT_VENUES.has(holderVenue) && hedgeVenueOf(route) === holderVenue ? { sameAccount: true } : {}),
      },
      rules: rulesFor(hedgeVenueOf(route), pair.league, route === "kalshi_self" ? kalshiRuleCells : route === "polymarket" ? pmRuleCells : undefined),
    };
  };
  const routing = chooseRoute({
    holderVenue,
    league: pair.league,
    holderRules,
    markCents,
    contracts: position.contracts,
    routes: offered.map(routeInput),
    probabilities: tailProbabilities(pair.league, TAIL_PROBABILITIES),
    ...(pinRoute ? { pinned: pinRoute } : {}),
  });

  let route: HedgeRoute | null;
  let quote: CrossQuoteResult;
  let evBps: number | null;
  let pinnedExecution: PinnedExecution | null = null;
  // the priced routes among those offered, cheapest first: the fallbacks when no route passes
  const priced = offered.filter((r) => quotes[r].quote.ok && quotes[r].bps !== null).sort((a, b) => (quotes[a].bps as number) - (quotes[b].bps as number));
  if (pinRoute) {
    const pinned = quotes[pinRoute].quote;
    route = pinned.ok ? pinRoute : null;
    quote = pinned;
    evBps = pinned.ok ? quotes[pinRoute].bps : null;
    const other = priced.find((r) => r !== pinRoute);
    pinnedExecution = other
      ? pinnedExecutionFor({
          pinned: pinRoute,
          pinnedQuote: pinned,
          pinnedBps: evBps,
          otherQuote: quotes[other].quote,
          otherBps: quotes[other].bps,
          otherRoute: other,
          toleranceCents: PINNED_TOLERANCE_CENTS,
        })
      : null;
  } else if (routing.chosen) {
    route = routing.chosen;
    quote = quotes[route].quote;
    evBps = quotes[route].bps;
  } else if (priced.length > 0) {
    // priced but gated off (the venue closes early, the executor cannot send): the quote stands, the record says why it was not taken
    route = null;
    quote = quotes[priced[0]].quote;
    evBps = null;
  } else {
    route = null;
    evBps = null;
    // Show the more informative refusal: a real pricing refusal beats an unreachable-venue
    // placeholder or a venue not offered tonight.
    const refusals = (offered.length > 0 ? offered : (["polymarket", "kalshi_self"] as HedgeRoute[])).map((r) => quotes[r].quote as Extract<CrossQuoteResult, { ok: false }>);
    const placeholder = (q: Extract<CrossQuoteResult, { ok: false }>) => /_book_empty$/.test(q.code) || q.code === "route_not_offered";
    quote = refusals.find((q) => !placeholder(q)) ?? refusals.find((q) => q.code !== "route_not_offered") ?? refusals[0];
  }
  // a priced route that no gate lets through is a refusal to the holder, in the gate's words
  if (route === null && quote.ok) {
    quote = { ok: false, code: "route_gated", detail: routing.reason };
  }

  return {
    kind: "sports",
    league: pair.league,
    market: pair.kalshi,
    pair,
    sideName: pair.pm.outcomes[pair.pmYesOutcomeIndex] ?? pair.kalshi.subtitle,
    eventTitle: pair.pm.eventTitle,
    eventTimeIso: pair.gameStartTime,
    parityNote: pair.parityNote,
    fingerprint: pair.fingerprint,
    markCents,
    position,
    quote,
    route,
    evBps,
    routesChecked,
    ...(pinnedExecution ? { pinnedExecution } : {}),
    routing,
    books: {
      ...(pmRes.status === "fulfilled" ? { pmNoBook: pmRes.value } : {}),
      ...(ladderRes.status === "fulfilled" ? { noAsks: ladderRes.value } : {}),
      ...(pxRawBook && agg?.prophetx ? { pxNoBook: pxRawBook, prophetx: agg.prophetx } : {}),
      ...(references.length > 0 ? { references } : {}),
      ...(prints.length > 0 ? { prints } : {}),
    },
    ...(bookOrigins ? { bookOrigins } : {}),
    ...(agg ? { aggregatorNotes: agg.notes } : {}),
  };
}

/**
 * Quote one crypto strike market on its only structurally safe route: the
 * market's own No side. The cross-venue route is disclosed as not offered
 * (different settlement feeds across venues), never silently skipped.
 */
async function quoteCryptoCandidate(series: string, sel: ShowcaseSelection, now: Date): Promise<CandidateResult> {
  const m = sel.market;
  const markCents = sel.markCents;
  const position = await showcasePositionFor(m.ticker, markCents);
  const noAsks = await getNoAsks(m.ticker); // unreachable venue throws -> breaker

  const ladderQuote = quoteLadderWrap({
    pair: { kalshi: { ticker: m.ticker }, gameStartTime: m.closeTime },
    markCents,
    entryCents: position.entryCents,
    contracts: position.contracts,
    now,
    noAsks,
    config: searchConfig(),
  });
  const evBps = ladderQuote.ok
    ? evCostBps(markCents, ladderQuote.floorCents, ladderQuote.capCents, ladderQuote.creditCents, position.contracts)
    : null;
  const routesChecked: RouteCheck[] = [
    {
      route: "polymarket",
      ok: false,
      evCostBps: null,
      creditCents: null,
      detail: CRYPTO_PM_NOT_OFFERED,
    },
    {
      route: "kalshi_self",
      ok: ladderQuote.ok,
      evCostBps: evBps,
      creditCents: ladderQuote.ok ? ladderQuote.creditCents : null,
      ...(ladderQuote.ok ? {} : { detail: ladderQuote.detail }),
    },
  ];

  const asset = CRYPTO_ASSET_NAMES[series] ?? series;
  return {
    kind: "crypto",
    league: "crypto",
    market: m,
    pair: null,
    sideName: `${asset} ${m.subtitle}`,
    eventTitle: m.title.replace(/\?$/, ""),
    eventTimeIso: m.closeTime,
    parityNote: CRYPTO_PARITY_NOTE,
    fingerprint: `crypto:${m.ticker}`,
    markCents,
    position,
    quote: ladderQuote,
    route: ladderQuote.ok ? "kalshi_self" : null,
    evBps,
    routesChecked,
    books: { noAsks },
  };
}

/**
 * Apply the EV-cost ceiling to a quoted candidate. The routes examined keep their real verdicts
 * (operator information: the collar was fundable, just rich); the holder-facing quote becomes an
 * honest refusal with a code of its own so the receipts count it as a ceiling, not as no depth.
 */
export function applyEvCeiling(result: CandidateResult, maxEvBps: number = MAX_EV_COST_BPS): CandidateResult {
  if (maxEvBps <= 0 || !result.quote.ok || result.evBps === null) return result;
  // pinned execution: the holder's deal is the cheaper route's deal, so that route's cost is what the ceiling judges
  const judged = result.pinnedExecution ? result.pinnedExecution.cheapestEvCostBps : result.evBps;
  if (judged <= maxEvBps) return result;
  return {
    ...result,
    quote: {
      ok: false,
      code: "protection_too_rich",
      detail: `the cheapest route costs ${(judged / 100).toFixed(2)}% of expected value; the ceiling is ${(maxEvBps / 100).toFixed(2)}%`,
    },
    route: null,
    evBps: null,
  };
}

/**
 * Apply the minimum-credit rule to a quoted candidate: tiers under the line drop, a clearing tier
 * is promoted when the default is under it (and the EV cost follows the promoted terms), and a
 * quote with nothing clearing becomes a `credit_too_small` refusal. Runs BEFORE the ceiling so a
 * promoted tier is still judged on cost.
 */
export function applyMinimumCreditRule(result: CandidateResult, rule = MIN_CREDIT_RULE): CandidateResult {
  if (!result.quote.ok) return result;
  const quote = applyMinimumCredit(result.quote, rule);
  if (!quote.ok) return { ...result, quote, route: null, evBps: null };
  if (quote === result.quote) return result;
  // a tier promoted moves the holder's terms, so a pinned-execution comparison made on the old
  // terms no longer holds; a tiers map merely trimmed leaves the terms, and the comparison, intact
  const before = result.quote;
  const termsMoved = quote.tier !== before.tier || quote.floorCents !== before.floorCents || quote.capCents !== before.capCents || quote.creditCents !== before.creditCents;
  const { pinnedExecution, ...rest } = result;
  return {
    ...rest,
    ...(pinnedExecution && !termsMoved ? { pinnedExecution } : {}),
    quote,
    evBps: evCostBps(result.markCents, quote.floorCents, quote.capCents, quote.creditCents, result.position.contracts),
  };
}

/**
 * Apply the far-out guard: a cross-venue quote on a game days away, with the market's own No side
 * unable to fund it and no feed book behind the second venue, becomes a `far_out_no_book` refusal.
 * The routes examined keep their verdicts (operator information); the holder-facing quote says
 * protection opens nearer the start.
 */
export function applyFarOutGuard(result: CandidateResult, now: Date, rule: FarOutGuardRule = FAR_OUT_GUARD): CandidateResult {
  if (!result.quote.ok) return result;
  const verdict = farOutVerdict(
    {
      kind: result.kind,
      route: result.route,
      eventTimeIso: result.eventTimeIso,
      nowMs: now.getTime(),
      kalshiRouteOk: result.routesChecked.some((r) => r.route === "kalshi_self" && r.ok),
      feedSuppliedPmBook: result.bookOrigins?.polymarket === "aggregator",
    },
    rule,
  );
  if (!verdict.defer) return result;
  return { ...result, quote: { ok: false, code: verdict.code, detail: verdict.detail }, route: null, evBps: null };
}

/**
 * Apply the mark-gap guard: a cross-venue quote whose collar was set around a mark the hedge venue
 * does not believe (the market's own side a stub, or far from the implied price) becomes a
 * `mark_disagreement` refusal. The routes examined keep their verdicts (operator information).
 */
export function applyMarkGapGuard(result: CandidateResult, rule: MarkGapGuardRule = MARK_GAP_GUARD): CandidateResult {
  if (!result.quote.ok) return result;
  const verdict = markGapVerdict(
    {
      kind: result.kind,
      route: result.route,
      markCents: result.markCents,
      yesBidCents: result.market.yesBidCents,
      yesAskCents: result.market.yesAskCents,
      pmNoBook: result.books.pmNoBook,
    },
    rule,
  );
  if (!verdict.refuse) return result;
  return { ...result, quote: { ok: false, code: verdict.code, detail: verdict.detail }, route: null, evBps: null };
}

/** The scan's post-quote pipeline, in order: minimum credit, the EV-cost ceiling, the far-out guard, then the mark-gap guard. */
export function applyQuoteRules(result: CandidateResult, now: Date = new Date()): CandidateResult {
  return applyMarkGapGuard(applyFarOutGuard(applyEvCeiling(applyMinimumCreditRule(result)), now));
}

/** One refresh's full result: ranked quotable rows plus the best honest refusal. */
export interface ScanState {
  atIso: string;
  /** quotable candidates, cheapest true insurance cost first */
  rows: Array<{ res: CandidateResult; evBps: number }>;
  fallback: CandidateResult | null;
  fetchFailures: number;
  /**
   * Every candidate the scan priced and declined, with the engine's reason: the other half of
   * the board. The shadow keeps these so the record can say how often protection is refused and
   * why; the demo board ignores them. Absent on states built before refusals were kept.
   */
  refused?: ScanRefusal[];
}

/** One candidate the scan quoted and refused: the market, its kind and the engine's reason code. */
export interface ScanRefusal {
  ticker: string;
  kind: "sports" | "crypto";
  league: string;
  sideName: string;
  eventTimeIso: string;
  code: string;
  detail?: string;
}

/**
 * Per-league row budget. The board is shared by every league that has games
 * on: split the cap evenly (rounding up) so an in-season league with a game
 * every day cannot starve the others. Leagues with nothing listed do not
 * consume a share. A top-up pass afterwards fills any rows a league left
 * unused, so the board is never shorter than it has to be.
 */
export function leagueRowQuota(activeLeagues: number, maxRows: number): number {
  if (activeLeagues <= 0) return 0;
  return Math.max(1, Math.ceil(maxRows / activeLeagues));
}

/** Per-league scanner cursor: the ranked candidates and how far we have walked them. */
interface LeagueCursor {
  template: (typeof LEAGUE_TEMPLATES)[number];
  ranked: Array<{ m: KalshiMarket; mark: number }>;
  next: number;
  attempts: number;
  rows: number;
}

/**
 * Scan options. `skipTickers` is the shadow's: markets it already holds are stepped over without
 * spending a match attempt, so successive scans walk down each league's ranking and the record
 * reaches every quotable game in the window instead of re-quoting the same top few all week.
 * The demo board passes nothing and is unchanged.
 */
export interface ScanOptions {
  skipTickers?: ReadonlySet<string>;
  /**
   * Whether the scan carries games past the pre-game cutoff, in place of EVENT_X_IN_PLAY. The demo
   * board follows the env (on by default). The shadow's scan passes false unless told otherwise:
   * its positions are paper, filled at the walked book, and a book walked during a game is the one
   * place that simulation would flatter the record.
   */
  inPlay?: boolean;
}

/** Index of the first ranked candidate from `from` that is not held; `ranked.length` when none is. */
export function nextUnheld(ranked: ReadonlyArray<{ m: { ticker: string } }>, from: number, held: ReadonlySet<string>): number {
  let i = from;
  while (i < ranked.length && held.has(ranked[i].m.ticker)) i += 1;
  return i;
}

async function buildScan(opts: ScanOptions = {}): Promise<ScanState> {
  const now = new Date();
  const skip = opts.skipTickers ?? new Set<string>();
  const inPlay = opts.inPlay ?? IN_PLAY;

  // The scanner: walk the whitelisted leagues and their ranked games, quote
  // EVERY verified pairing on both routes (up to the board cap), then admit
  // the best crypto strike markets on the self-hedge route. Everything is
  // ranked together by what the protection really costs in expected-value
  // terms; the best-value row is the default showcase. When nothing funds a
  // credit, fall back to the best pairing's honest refusal. Any single fetch
  // failure skips that candidate instead of taking the service down.
  const scanned: Array<{ res: CandidateResult; evBps: number }> = [];
  const refused: ScanRefusal[] = [];
  let fallback: CandidateResult | null = null;
  let fetchFailures = 0;
  const noteRefusal = (r: CandidateResult): void => {
    if (r.quote.ok) return;
    refused.push({ ticker: r.market.ticker, kind: r.kind, league: r.league, sideName: r.sideName, eventTimeIso: r.eventTimeIso, code: r.quote.code, ...(r.quote.detail ? { detail: r.quote.detail } : {}) });
  };
  // Two strikes and out: fetchJsonWithRetry already retries each call, so a
  // second candidate-level failure means the venue is unreachable, not flaky.
  const FETCH_FAILURE_LIMIT = 2;
  let breakerTripped = false;
  const countFailure = (): boolean => {
    fetchFailures += 1;
    if (fetchFailures >= FETCH_FAILURE_LIMIT) breakerTripped = true;
    return breakerTripped;
  };

  // Sports leg, step 1: list every league's open markets so the row budget
  // is split only among leagues that actually have games on.
  const cursors: LeagueCursor[] = [];
  for (const template of LEAGUE_TEMPLATES) {
    if (breakerTripped) break;
    let markets: KalshiMarket[];
    try {
      markets = await getOpenMarkets(template.kalshiSeries);
    } catch {
      countFailure();
      continue;
    }
    let ranked = rankCandidates(markets, template, now);
    if (inPlay && ranked.length > 0) ranked = await liveFirst(ranked, template, now);
    if (ranked.length > 0) cursors.push({ template, ranked, next: 0, attempts: 0, rows: 0 });
  }
  const quota = leagueRowQuota(cursors.length, MAX_BOARD_ROWS);

  /** Match and quote one league's next candidate; true when the cursor still has work. */
  const step = async (c: LeagueCursor): Promise<boolean> => {
    c.next = nextUnheld(c.ranked, c.next, skip);
    if (c.next >= c.ranked.length || c.attempts >= MAX_MATCH_ATTEMPTS) return false;
    const cand = c.ranked[c.next++];
    c.attempts += 1;
    let pair: MatchedPair | null;
    try {
      if (pairCache.has(cand.m.ticker)) {
        pair = pairCache.get(cand.m.ticker) ?? null;
        if (pair) pair = { ...pair, kalshi: cand.m }; // refresh live prices
      } else {
        pair = await matchKalshiMarket(cand.m, c.template);
        pairCache.set(cand.m.ticker, pair);
      }
    } catch {
      return !countFailure();
    }
    const window = pair ? lockWindow(pair.gameStartTime, now, inPlay) : null;
    if (!pair || !window?.open) return true;
    // one side per game in play: both sides lead the ranking (which side the book funds moves with
    // the game), and the first that quotes takes the row
    if (window.live && scanned.some((s) => s.res.market.eventTicker === cand.m.eventTicker)) return true;
    let result: CandidateResult;
    try {
      result = applyQuoteRules(await quoteSportsCandidate(pair, cand.mark, now, undefined, undefined, undefined, window.pastCutoff), now);
    } catch {
      return !countFailure();
    }
    if (!fallback) fallback = result;
    if (result.quote.ok && result.evBps !== null) {
      scanned.push({ res: result, evBps: result.evBps });
      c.rows += 1;
    } else noteRefusal(result);
    return true;
  };

  // Step 2: round-robin across leagues up to each league's quota, then a
  // top-up round with the quota lifted so unused shares are not wasted.
  for (const cap of [quota, MAX_BOARD_ROWS]) {
    let progressed = true;
    while (progressed && !breakerTripped && scanned.length < MAX_BOARD_ROWS) {
      progressed = false;
      for (const c of cursors) {
        if (breakerTripped || scanned.length >= MAX_BOARD_ROWS) break;
        if (c.rows >= cap) continue;
        if (await step(c)) progressed = true;
      }
    }
  }

  // Crypto leg: the self-hedge route works for any Kalshi market, so the
  // board carries the best strike markets too (liquidity-ranked, capped).
  let cryptoRows = 0;
  crypto: for (const series of CRYPTO_SERIES) {
    if (breakerTripped || cryptoRows >= MAX_CRYPTO_ROWS) break;
    let markets: KalshiMarket[];
    try {
      markets = await getOpenMarkets(series);
    } catch {
      fetchFailures += 1;
      if (fetchFailures >= FETCH_FAILURE_LIMIT) break;
      continue;
    }
    const ranked = rankShowcaseCandidates(markets, now);
    let attempts = 0;
    for (const sel of ranked) {
      if (cryptoRows >= MAX_CRYPTO_ROWS) break;
      if (attempts >= MAX_MATCH_ATTEMPTS) break;
      if (skip.has(sel.market.ticker)) continue;
      attempts += 1;
      let result: CandidateResult;
      try {
        result = applyQuoteRules(await quoteCryptoCandidate(series, sel, now), now);
      } catch {
        fetchFailures += 1;
        if (fetchFailures >= FETCH_FAILURE_LIMIT) break crypto;
        continue;
      }
      if (!fallback) fallback = result;
      if (result.quote.ok && result.evBps !== null) {
        scanned.push({ res: result, evBps: result.evBps });
        cryptoRows += 1;
      } else noteRefusal(result);
    }
  }

  // Cheapest true insurance cost first; bigger credit breaks ties.
  scanned.sort((a, b) => {
    if (a.evBps !== b.evBps) return a.evBps - b.evBps;
    const ca = a.res.quote.ok ? a.res.quote.creditCents : 0;
    const cb = b.res.quote.ok ? b.res.quote.creditCents : 0;
    return cb - ca;
  });

  const use = scanned[0]?.res ?? fallback;
  if (use) {
    appendCrossLedger(
      {
        at: now.toISOString(),
        kind: "cross_venue_quote",
        kalshiTicker: use.market.ticker,
        pmEventSlug: use.pair?.pm.eventSlug ?? "",
        fingerprint: use.fingerprint,
        markCents: use.markCents,
        entryCents: use.position.entryCents,
        contracts: use.position.contracts,
        result: use.quote,
        ...(use.route ? { route: use.route } : {}),
        ...(use.evBps !== null ? { evCostBps: use.evBps } : {}),
        routesChecked: use.routesChecked,
      },
      LEDGER_PATH,
    );
  }

  return { atIso: now.toISOString(), rows: scanned, fallback, fetchFailures, refused };
}

/* ------------------------------------------------------------------------------------------ */
/* ONE POSITION, ON DEMAND (the lock path)                                                      */
/*                                                                                              */
/* The board quotes the scanner's pick at the showcase size. A real holder has one game and one */
/* size. These two functions let a thin client (the browser extension over a venue's positions  */
/* page) list the games the engine can protect and quote exactly the holder's position, through */
/* the same pairing, the same books, the same rules as the board.                               */
/* ------------------------------------------------------------------------------------------ */

export interface GameMarketRow {
  ticker: string;
  league: string;
  /** the side this market pays on: the team (Kalshi's yes_sub_title) */
  sideName: string;
  title: string;
  /** the game date from the ticker, YYYY-MM-DD (ET) */
  dateIso: string | null;
  closeTimeIso: string;
  markCents: number;
  /** kickoff, from the verified pairing; null until the game is paired */
  startIso: string | null;
  /** can a position on this market be locked in right now (paired, odds in range, inside the window) */
  protectable: boolean;
  /** when the window closes: the in-play bound after kickoff (45 minutes before it with in play off); null when the kickoff is not known */
  protectableUntilIso: string | null;
  /** the game has started (by its kickoff); with in play on it may still be protectable */
  inPlay?: true;
  /** why not, when not */
  notProtectable?: ProtectWindowWhy | "unpaired" | "mark_out_of_range";
}

/**
 * Kickoff per market, from the pairing. A verified pairing is kept for good (pairCache); a market
 * that would not pair is asked again after a while, since the other venue lists games late.
 */
const UNPAIRED_RETRY_MS = 10 * 60_000;
const unpairedAt = new Map<string, number>();
async function kickoffFor(m: KalshiMarket, template: LeagueTemplate): Promise<string | null> {
  if (pairCache.has(m.ticker)) {
    const cached = pairCache.get(m.ticker) ?? null;
    if (cached) return cached.gameStartTime;
    const at = unpairedAt.get(m.ticker) ?? 0;
    if (Date.now() - at < UNPAIRED_RETRY_MS) return null;
    pairCache.delete(m.ticker);
  }
  const pair = await matchKalshiMarket(m, template);
  pairCache.set(m.ticker, pair);
  if (!pair) unpairedAt.set(m.ticker, Date.now());
  return pair?.gameStartTime ?? null;
}

/**
 * Open, active game markets in the horizon for the whitelisted leagues (or one league), each
 * saying whether it can be locked in right now. Public data plus the pairing; no quoting.
 */
export async function listGameMarkets(league?: string, now: Date = new Date(), inPlay: boolean = IN_PLAY): Promise<GameMarketRow[]> {
  const out: GameMarketRow[] = [];
  for (const template of LEAGUE_TEMPLATES) {
    if (league && template.league !== league.toLowerCase()) continue;
    const markets = (await getOpenMarkets(template.kalshiSeries)).filter((m) => m.status === "active" && gameDateWithinHorizon(m.ticker, template, now));
    const starts = await Promise.all(markets.map((m) => kickoffFor(m, template).catch(() => null)));
    markets.forEach((m, i) => {
      const startIso = starts[i];
      const markCents = midCents(m);
      const markOk = markCents >= 1 && markCents <= 99 && m.yesBidCents > 0 && m.yesAskCents < 100;
      const window = startIso ? lockWindow(startIso, now, inPlay) : null;
      const notProtectable = !startIso ? "unpaired" : !markOk ? "mark_out_of_range" : window && !window.open ? window.why : undefined;
      out.push({
        ticker: m.ticker,
        league: template.league,
        sideName: m.subtitle,
        title: m.title,
        dateIso: parseGameTicker(m.ticker, template)?.dateIso ?? null,
        closeTimeIso: m.closeTime,
        markCents,
        startIso,
        protectable: !notProtectable,
        protectableUntilIso: window ? window.untilIso : null,
        ...(startIso && Date.parse(startIso) <= now.getTime() ? { inPlay: true as const } : {}),
        ...(notProtectable ? { notProtectable } : {}),
      });
    });
  }
  return out.sort((a, b) => (a.startIso ?? a.closeTimeIso).localeCompare(b.startIso ?? b.closeTimeIso) || a.ticker.localeCompare(b.ticker));
}

export interface OneQuoteInputs {
  ticker: string;
  /** the holder's size, whole contracts */
  contracts: number;
  /** what the holder paid per contract, cents; absent, the market's mid stands in */
  entryCents?: number;
  now?: Date;
  /** hedge route to pin (see quoteSportsCandidate); absent, the cheaper route wins as on the board */
  route?: HedgeRoute;
  /** where the holder's position lives (hedgeRouting.ts); absent, Kalshi */
  holderVenue?: SettlementVenue;
  /** which hedge venues the executor can send to now; absent, both on paper */
  executable?: Record<HedgeRoute, boolean>;
  /**
   * The shadow's in-game read (eventShadowWorker, measurement only): the game must have started,
   * and the lock window is not applied, since the question is what the books would price in play.
   * Never set on the lock path, which keeps the window as it is.
   */
  inGame?: boolean;
  /** whether a game under way may be quoted, in place of EVENT_X_IN_PLAY (on unless set to 0); a test's lever */
  inPlay?: boolean;
}

export type OneQuoteResult = { ok: true; result: CandidateResult } | { ok: false; code: string; detail: string };

/**
 * Quote one game market at one size. Refuses, by name, anything the board would never carry:
 * a ticker outside the whitelisted leagues, a market that is not open, a game without a verified
 * pairing, a start outside the window. A quotable game comes back as the same CandidateResult the
 * board builds, so the record and the hedge are the same code path.
 */
export async function quoteOne(inputs: OneQuoteInputs): Promise<OneQuoteResult> {
  const now = inputs.now ?? new Date();
  const ticker = inputs.ticker.trim().toUpperCase();
  if (!Number.isFinite(inputs.contracts) || Math.abs(inputs.contracts - roundContracts(inputs.contracts)) > 1e-9 || inputs.contracts < 1 || inputs.contracts > 10_000) {
    return { ok: false, code: "bad_size", detail: "contracts must be from 1 to 10,000, to the hundredth of a contract" };
  }
  if (inputs.entryCents !== undefined && (!Number.isInteger(inputs.entryCents) || inputs.entryCents < 1 || inputs.entryCents > 99)) {
    return { ok: false, code: "bad_entry", detail: "entry must be whole cents from 1 to 99" };
  }
  const template = LEAGUE_TEMPLATES.find((t) => ticker.startsWith(`${t.kalshiSeries}-`));
  if (!template) return { ok: false, code: "not_offered", detail: "Lock in isn't offered on this market." };
  const market = (await getOpenMarkets(template.kalshiSeries)).find((m) => m.ticker === ticker);
  if (!market || market.status !== "active") return { ok: false, code: "market_not_active", detail: "This market isn't open to lock in right now." };
  const markCents = midCents(market);
  if (!(markCents >= 1 && markCents <= 99 && market.yesBidCents > 0 && market.yesAskCents < 100)) {
    return { ok: false, code: "mark_out_of_range", detail: "The odds are outside the range we lock in." };
  }
  let pair: MatchedPair | null;
  if (pairCache.has(ticker)) {
    pair = pairCache.get(ticker) ?? null;
    if (pair) pair = { ...pair, kalshi: market };
  } else {
    pair = await matchKalshiMarket(market, template);
    pairCache.set(ticker, pair);
  }
  if (!pair) return { ok: false, code: "no_matched_market", detail: "Lock in isn't offered on this event yet." };
  const window = lockWindow(pair.gameStartTime, now, inputs.inPlay ?? IN_PLAY);
  if (inputs.inGame) {
    if (protectWindow(pair.gameStartTime, now).why !== "in_progress") return { ok: false, code: "not_started", detail: "The game has not started; the in-game read waits for it." };
  } else if (!window.open) {
    if (window.why === "in_progress") {
      return { ok: false, code: "market_too_close_to_start", detail: (inputs.inPlay ?? IN_PLAY) ? "This game is past the window it can be locked in." : "This game has started; it can be locked in before the start only." };
    }
    return { ok: false, code: "market_too_close_to_start", detail: window.why === "far_out" ? "This one is too far out to lock in yet." : "This one starts too soon to lock in." };
  }
  const position: ReturnType<typeof buildShowcasePosition> = {
    contracts: inputs.contracts,
    entryCents: inputs.entryCents ?? markCents,
    entrySource: "entered_now",
    entryTime: null,
  };
  // past the pre-game cutoff (the last 45 minutes, or under way) the pricers' lead-time gate is set
  // aside; everything else prices as before the game, from the books as they stand
  const result = applyQuoteRules(
    await quoteSportsCandidate(
      pair,
      markCents,
      now,
      position,
      inputs.route,
      {
        holderVenue: inputs.holderVenue ?? "kalshi",
        executable: inputs.executable ?? { kalshi_self: true, polymarket: true, prophetx: true, novig: true },
      },
      !inputs.inGame && window.pastCutoff,
    ),
    now,
  );
  return { ok: true, result: !inputs.inGame && window.live ? { ...result, inPlay: true } : result };
}

/**
 * Render one scan into the payload. When `ticker` names a quotable board row,
 * that row is the showcase (tap-to-showcase); otherwise the best-value row.
 */
export function payloadFromScan(state: ScanState, ticker?: string): CrossShowcasePayload {
  const board: BoardRow[] = state.rows.map((s) => {
    const q = s.res.quote as Extract<CrossQuoteResult, { ok: true }>;
    return {
      kind: s.res.kind,
      league: s.res.league,
      kalshiTicker: s.res.market.ticker,
      kalshiSide: s.res.market.subtitle,
      sideName: s.res.sideName,
      eventTitle: s.res.eventTitle,
      eventTimeIso: s.res.eventTimeIso,
      live: s.res.kind === "sports" && boardWindowOk(s.res.eventTimeIso, new Date(state.atIso)).live,
      markCents: s.res.markCents,
      contracts: s.res.position.contracts,
      entryCents: s.res.position.entryCents,
      floorCents: q.floorCents,
      capCents: q.capCents,
      creditCents: q.creditCents,
      floorTotalCents: q.floorCents * s.res.position.contracts + q.creditCents,
      evCostBps: s.evBps,
      route: s.res.route ?? "polymarket",
      tier: q.tier,
      tierCount: Object.keys(q.tiers).length,
    };
  });

  const tapped = ticker ? state.rows.find((s) => s.res.market.ticker === ticker) : undefined;
  const use = tapped?.res ?? state.rows[0]?.res ?? state.fallback;
  if (!use) {
    return {
      ok: false,
      at: state.atIso,
      pair: null,
      position: null,
      quote: null,
      route: null,
      routesChecked: [],
      evCostBps: null,
      board: [],
      error: state.fetchFailures > 0
        ? "a venue is unreachable from this machine right now (Polymarket's book API is blocked on some networks; a relay via PM_CLOB_REST_BASE fixes it)"
        : "no whitelisted event is quotable right now",
    };
  }

  return {
    ok: true,
    at: state.atIso,
    pair: {
      kind: use.kind,
      league: use.league,
      kalshiTicker: use.market.ticker,
      kalshiTitle: use.market.title,
      kalshiSide: use.market.subtitle,
      sideName: use.sideName,
      opponent: use.pair
        ? use.pair.pm.outcomes[use.pair.pmNoOutcomeIndex] ?? null
        : null,
      eventTitle: use.eventTitle,
      eventTimeIso: use.eventTimeIso,
      parityNote: use.parityNote,
      yesBidCents: use.market.yesBidCents,
      yesAskCents: use.market.yesAskCents,
      markCents: use.markCents,
      pmEventSlug: use.pair?.pm.eventSlug ?? null,
      pmYesPriceMilli: use.pair
        ? use.pair.pm.outcomePricesMilli[use.pair.pmYesOutcomeIndex] ?? -1
        : -1,
    },
    position: use.position,
    quote: use.quote,
    route: use.route,
    routesChecked: use.routesChecked,
    evCostBps: use.evBps,
    board,
  };
}

let cache: { at: number; state: ScanState } | null = null;
const CACHE_TTL_MS = 10_000;
/**
 * KEEP WARM: the scan is refreshed on a timer whether or not anyone is looking, so a visitor
 * arriving after a quiet hour reads books at most a minute old, instantly. A scan takes ten to
 * fifteen seconds of venue round-trips; making the first visitor wait for one (the previous
 * approach) left the page blank for that long, which on a demo reads as broken. The timer is the
 * fix; the stale ceiling below is only the backstop for a timer whose scans keep failing.
 */
const KEEP_WARM_MS = Number(process.env.EVENT_X_KEEP_WARM_MS || 60_000);
/**
 * Backstop: past this age the last scan is not served as is; the request waits for the refresh
 * it started, up to STALE_WAIT_MS, then takes whatever is current. With the keep-warm timer on,
 * a scan this old means the timer's scans have been failing for minutes, so the ceiling sits
 * well above the timer (five minutes) and is not met in normal running.
 */
const STALE_MAX_MS = Number(process.env.EVENT_X_STALE_MAX_MS || 5 * 60_000);
const STALE_WAIT_MS = Number(process.env.EVENT_X_STALE_WAIT_MS || 20_000);

export type CacheServeDecision = "serve" | "refresh_and_serve" | "refresh_and_wait";

/** What a request does with a cached scan of this age; pure, so the thresholds can be tested. */
export function cacheServeDecision(ageMs: number, limits: { ttlMs: number; staleMaxMs: number } = { ttlMs: CACHE_TTL_MS, staleMaxMs: STALE_MAX_MS }): CacheServeDecision {
  if (ageMs < limits.ttlMs) return "serve";
  if (ageMs < limits.staleMaxMs) return "refresh_and_serve";
  return "refresh_and_wait";
}

/** Test seam: serve this scan as the current one (no venue round-trips). */
export function primeScanForTests(state: ScanState): void {
  if (process.env.NODE_ENV !== "test") throw new Error("primeScanForTests is test-only");
  cache = { at: Date.now(), state };
}
let refreshing: Promise<void> | null = null;

// Deploy warm-gate: report unhealthy until the prewarm scan lands so the host
// keeps routing traffic to the old instance during a swap. The grace cap keeps
// a venue outage from ever blocking a deploy (after it, we boot cold exactly as
// before). Once warm, health never flips red again; SWR absorbs later failures.
const BOOT_AT = Date.now();
const WARM_GRACE_MS = 60_000;

function healthReady(): { ready: boolean; warm: boolean } {
  const warm = cache !== null;
  return { ready: warm || Date.now() - BOOT_AT >= WARM_GRACE_MS, warm };
}

function refreshInBackground(): void {
  if (refreshing) return;
  refreshing = buildScan()
    .then((state) => {
      cache = { at: Date.now(), state };
    })
    .catch(() => {
      /* keep serving the last good scan; next poll retries */
    })
    .finally(() => {
      refreshing = null;
    });
}

/**
 * Stale-while-revalidate, kept warm: visitors get an instant answer from the last good scan,
 * which the keep-warm timer holds under a minute old whether or not anyone is looking; a request
 * past the TTL also starts a refresh behind itself. Only past the stale ceiling (the timer's scans
 * failing for minutes) does a request wait, up to STALE_WAIT_MS, for the refresh it started. The
 * very first request after boot (cold cache) waits for the venue round-trips; prewarming at
 * startup usually removes even that.
 */
async function getCachedScan(): Promise<ScanState> {
  if (cache) {
    const decision = cacheServeDecision(Date.now() - cache.at);
    if (decision !== "serve") refreshInBackground();
    if (decision === "refresh_and_wait" && refreshing) {
      await Promise.race([refreshing, new Promise<void>((resolve) => setTimeout(resolve, STALE_WAIT_MS).unref())]);
    }
    return cache.state;
  }
  const state = await buildScan();
  cache = { at: Date.now(), state };
  return state;
}

/** Back-compat with tests and callers that want the default payload directly. */
async function buildPayload(): Promise<CrossShowcasePayload> {
  return payloadFromScan(await buildScan());
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end(JSON.stringify(body));
}

/**
 * The server's own view of a board row, for attributing a Protect tap. Null
 * once it rolls off. `tier` names which of the row's tiers the holder locked;
 * an unknown or missing tier attributes the row's default terms.
 */
export function protectContextFor(ticker: string | null, tier: unknown, state: ScanState | null): ProtectContext | null {
  if (!ticker || !state) return null;
  const row = state.rows.find((s) => s.res.market.ticker === ticker);
  if (!row || !row.res.quote.ok) return null;
  const q = row.res.quote;
  const wanted = typeof tier === "string" ? (q.tiers[tier as ProtectionTier] ? (tier as ProtectionTier) : null) : null;
  const terms: CollarTerms = (wanted && q.tiers[wanted]) || q;
  const contracts = row.res.position.contracts;
  return {
    league: row.res.league,
    kind: row.res.kind,
    route: row.res.route,
    tier: wanted ?? q.tier,
    creditCents: terms.creditCents,
    contracts,
    markCents: row.res.markCents,
    floorCents: terms.floorCents,
    capCents: terms.capCents,
    evCostBps: wanted ? terms.evCostBps : row.evBps,
  };
}

/**
 * Beacon from the page: {sid, action, ticker?, tier?}. Anything else in the
 * body is ignored; the financial facts about the row come from our own scan
 * (the tier only selects which of the row's own tiers to attribute). Always
 * answers 204 on accepted input so the page never has to care.
 */
async function handleMetrics(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!metricsLimiter.allow(clientIp(req), Date.now())) {
    sendJson(res, 429, { ok: false, error: "rate_limited" });
    return;
  }
  const raw = await readBody(req, METRICS_BODY_LIMIT);
  if (raw === null) {
    sendJson(res, 413, { ok: false, error: "body_too_large" });
    return;
  }
  let body: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") throw new Error("not an object");
    body = parsed as Record<string, unknown>;
  } catch {
    sendJson(res, 400, { ok: false, error: "bad_json" });
    return;
  }
  if (!isEventAction(body.action)) {
    sendJson(res, 400, { ok: false, error: "bad_action" });
    return;
  }
  const ticker = typeof body.ticker === "string" ? body.ticker : null;
  const ctx = body.action === "protect_on" ? protectContextFor(ticker, body.tier, cache?.state ?? null) : null;
  const ok = recordAction(funnelState, { sid: body.sid, action: body.action, ticker }, Date.now(), ctx);
  if (!ok) {
    sendJson(res, 400, { ok: false, error: "bad_input" });
    return;
  }
  funnelDirty = true;
  res.writeHead(204, { "cache-control": "no-store" });
  res.end();
}

/** An integer cents query value inside [lo, hi], or null. */
function centsParam(url: URL, key: string, lo: number, hi: number): number | null {
  const raw = url.searchParams.get(key);
  if (raw === null || !/^-?\d{1,9}$/.test(raw)) return null;
  const v = Number(raw);
  return v >= lo && v <= hi ? v : null;
}

/** The hedge routes' public names, and the route a host brand is when it is itself a venue the layer hedges on. */
export const VENUE_VIEW_ROUTE_NAMES: Readonly<Record<HedgeRoute, string>> = { kalshi_self: "Kalshi", polymarket: "Polymarket", prophetx: "ProphetX", novig: "Novig" };
export function hostRouteOf(brand: string): HedgeRoute | null {
  const key = brand.toLowerCase().replace(/\s+/g, "");
  return key === "kalshi" ? "kalshi_self" : key === "polymarket" ? "polymarket" : key === "prophetx" ? "prophetx" : key === "novig" ? "novig" : null;
}
/**
 * Whether a host that is itself a venue the layer buys the other side on is named in its own
 * Venue view. Naming it says we work with that venue, so it is named only on a link that carries
 * the host's own key (the same key as its slate link, HMAC of EVENT_SHADOW_SLATE_KEY), to the
 * operator, or with venue naming on. Otherwise every venue is a letter, the host's included.
 */
export function hostVenueNamed(brand: string, presentedKey: string | null, operator: boolean, slateKey: string | undefined = SLATE_KEY, nameVenues: boolean = NAME_HEDGE_VENUES): boolean {
  if (nameVenues || operator) return true;
  const link = slateLinkKey(slateKey, slateSlugOf(brand));
  if (!link || !presentedKey || presentedKey.length !== link.length) return false;
  return timingSafeEqual(Buffer.from(presentedKey), Buffer.from(link));
}

/** One route's refusal in two or three words, for a venue that priced nothing. */
export function venueViewRefusalWord(detail: string | undefined): string {
  const d = (detail ?? "").toLowerCase();
  if (!d) return "not offered";
  if (/not read|no aggregator key|is not set|not configured/.test(d)) return "not read";
  if (/not mapped|no mapping|unmapped/.test(d)) return "not mapped";
  if (/no depth|empty|too thin|no book/.test(d)) return "no depth";
  if (/not matched|no verified|pairing/.test(d)) return "no match";
  if (/gate|allowlist|tonight/.test(d)) return "not open";
  return "not offered";
}

export interface VenueViewRow {
  kalshiTicker: string;
  sideName: string;
  league: string;
  eventTimeIso: string;
  contracts: number;
  creditCents: number;
  /** every venue asked for the other side: what each would have paid the trader for the same protection, the winner marked */
  venues: Array<{ venue: string; creditCents: number | null; chosen: boolean; why?: string; host: boolean }>;
  hedgeVenue: string | null;
  /** how much more the winner pays the trader than the next priced venue, cents; negative when the scan chose on all-in cost (null without two prices) */
  edgeCents: number | null;
  /** the other side: what it cost to buy, all in, cents */
  hedgeCostCents: number | null;
  /** the spread kept on this lock, cents, and the host's share of it under the published rule */
  spreadCents: number;
  hostShareCents: number;
  evCostBps: number | null;
}

export interface VenueViewPayload {
  ok: boolean;
  at: string;
  retail: true;
  sharePct: number;
  hostVenue: string | null;
  /** false when the venues are lettered rather than named (EVENT_X_NAME_HEDGE_VENUES unset); the page then keeps the trader's lines venue-free */
  venuesNamed: boolean;
  rows: VenueViewRow[];
  error?: string;
}

/**
 * The venues' public names, or with naming off a stable letter per route (the same letter means
 * the same venue on every row and every day) with the host's own book still named: the host
 * knows who it is, and the point of the view is where the other side went relative to it.
 */
export function venueViewNames(hostRoute: HedgeRoute | null, nameVenues: boolean): Record<HedgeRoute, string> {
  if (nameVenues) return { ...VENUE_VIEW_ROUTE_NAMES };
  const letters: Record<HedgeRoute, string> = { kalshi_self: "Venue A", polymarket: "Venue B", prophetx: "Venue C", novig: "Venue D" };
  if (hostRoute) letters[hostRoute] = VENUE_VIEW_ROUTE_NAMES[hostRoute];
  return letters;
}

/**
 * GET /api/venue-view — the embed's Venue view: for every position on the board, what the trader
 * never sees and the venue wants to: the quotes compared across the venues offered tonight
 * (EVENT_HEDGE_VENUES; a venue left out is not shown), which one the other side goes to and by
 * how much it beat the next price, what the hedge costs, and the spread with the host's share.
 * The winner is the route the scan chose (the one the lock would send to); without one, the
 * venue paying the trader most, a tie going to the host when the host is itself a venue asked.
 * Retail-safe by construction: venue names (or letters, with EVENT_X_NAME_HEDGE_VENUES unset) and
 * dollar figures, no keys, no raw refusal detail (two words per refused venue), no record ids.
 */
export function venueViewPayload(
  state: ScanState,
  brand: string,
  sharePct: number,
  offered: readonly HedgeRoute[] = HEDGE_VENUES.routes,
  nameVenues: boolean = NAME_HEDGE_VENUES,
): VenueViewPayload {
  const hostRoute = hostRouteOf(brand);
  const NAMES = venueViewNames(hostRoute, nameVenues);
  const rows: VenueViewRow[] = [];
  for (const s of state.rows) {
    const r = s.res;
    if (!r.quote.ok) continue;
    const q = r.quote;
    const checked = r.routesChecked.filter((c) => offered.includes(c.route));
    const priced = checked.filter((c) => c.ok && c.creditCents != null);
    let winner: HedgeRoute | null = r.route && offered.includes(r.route) && priced.some((c) => c.route === r.route) ? r.route : null;
    if (winner === null) {
      for (const c of priced) {
        if (winner === null) winner = c.route;
        else {
          const w = priced.find((x) => x.route === winner)!;
          if (c.creditCents! > w.creditCents! || (c.creditCents === w.creditCents && c.route === hostRoute)) winner = c.route;
        }
      }
    }
    const sorted = [...checked].sort((a, b) => (b.creditCents ?? -1) - (a.creditCents ?? -1));
    const venues = sorted.map((c) => {
      const pricedHere = c.ok && c.creditCents != null;
      return {
        venue: NAMES[c.route],
        creditCents: pricedHere ? c.creditCents! : null,
        chosen: c.route === winner,
        host: c.route === hostRoute,
        ...(pricedHere ? {} : { why: venueViewRefusalWord(c.detail) }),
      };
    });
    const winnerCredit = winner ? priced.find((c) => c.route === winner)!.creditCents! : null;
    const nextBest = priced.filter((c) => c.route !== winner).map((c) => c.creditCents!).sort((a, b) => b - a)[0];
    const edgeCents = winnerCredit !== null && nextBest !== undefined ? winnerCredit - nextBest : null;
    const spreadCents = Math.max(0, q.takeCents ?? 0);
    // the hedge's cost is known for the route the scan priced; for another winner it follows from the
    // credits (same floor, cap and spread: what one venue pays the trader more, it costs less to buy)
    const hedgeCostCents = q.hedge ? (winner === r.route || winnerCredit === null ? q.hedge.costCents : q.hedge.costCents + q.creditCents - winnerCredit) : null;
    rows.push({
      kalshiTicker: r.market.ticker,
      sideName: r.sideName,
      league: r.league,
      eventTimeIso: r.eventTimeIso,
      contracts: r.position.contracts,
      creditCents: q.creditCents,
      venues,
      hedgeVenue: winner ? NAMES[winner] : null,
      edgeCents,
      hedgeCostCents,
      spreadCents,
      hostShareCents: Math.round((spreadCents * sharePct) / 100),
      evCostBps: s.evBps,
    });
  }
  return { ok: true, at: state.atIso, retail: true, sharePct, hostVenue: hostRoute ? VENUE_VIEW_ROUTE_NAMES[hostRoute] : null, venuesNamed: nameVenues, rows };
}

/**
 * GET /api/close-quote?ticker=&floor=&cap=&credit= — what leaving a protected position pays
 * RIGHT NOW. Terms locked at the tap come from the page (validated, never re-derived: the lock
 * is the point); size and route come from the live scan, so the page cannot invent a position.
 * Both legs are sold into the live bids that second: the user's contracts on the protected
 * market, our other side on its venue. Retail JSON carries what the card shows; the full
 * leg-by-leg quote answers to the operator token.
 */
async function handleCloseQuote(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
  if (!closeQuoteLimiter.allow(clientIp(req), Date.now())) {
    sendJson(res, 429, { ok: false, error: "rate_limited" });
    return;
  }
  const ticker = url.searchParams.get("ticker") || "";
  const state = await getCachedScan();
  const row = state.rows.find((s) => s.res.market.ticker === ticker);
  if (!row || !row.res.quote.ok) {
    sendJson(res, 404, { ok: false, error: "not_on_board", message: "This position is not on the board right now." });
    return;
  }
  const n = row.res.position.contracts;
  const floorCents = centsParam(url, "floor", 1, 99);
  const capCents = centsParam(url, "cap", 1, 99);
  const creditCents = centsParam(url, "credit", 0, 100 * n);
  if (floorCents === null || capCents === null || creditCents === null || floorCents >= capCents) {
    sendJson(res, 400, { ok: false, error: "bad_terms", message: "floor, cap and credit must be the locked terms, in cents." });
    return;
  }
  const route = row.res.route ?? "kalshi_self";
  const books: EarlyCloseBooks = { kalshi: await getKalshiBookSides(ticker) };
  if (route === "polymarket" && row.res.pair) {
    try {
      books.pmNoBook = await getPmBook(row.res.pair.pm.tokenIds[row.res.pair.pmNoOutcomeIndex]);
    } catch {
      // unreachable hedge venue: the pricer refuses the leg honestly
    }
  }
  const q = quoteEarlyClose(
    {
      contracts: n,
      floorCents,
      capCents,
      creditCents,
      takeCents: 0,
      // the sizing rule, exact in milli: (floor + 100 - cap) x N / 100 units
      hedgeUnitsMilli: (floorCents + 100 - capCents) * n * 10,
      route,
    },
    books,
  );
  const at = new Date().toISOString();
  const operator = operatorOf(req, url).operator;
  if (!q.ok) {
    sendJson(res, 200, {
      ok: false,
      at,
      ticker,
      error: "no_depth",
      message: "The books cannot absorb this exit right now. Your terms stay locked and settle at the lock as quoted.",
      ...(operator ? { refusal: q } : {}),
    });
    return;
  }
  sendJson(res, 200, {
    ok: true,
    at,
    ticker,
    contracts: n,
    floorCents,
    capCents,
    creditCents,
    /** what the user leaves with, the credit already paid included */
    leaveWithCents: q.protectedAtCloseCents,
    /** the same sale with no protection ever bought */
    withoutProtectionCents: q.nakedAtCloseCents,
    midCents: q.yesMidCents,
    fillCents: q.yesFillCents,
    feesCents: q.positionFeesCents + q.hedgeFeesCents,
    /** the frictionless number at the mid, and what crossing the books cost against it */
    atMidCents: q.protectedAtMidCents,
    costVsMidCents: q.unwindFrictionCents,
    ...(operator ? { legs: q, route } : {}),
  });
}

/** An operator's address asked for by someone who is not signed in as the operator. */
function answerNotOperator(req: IncomingMessage, res: ServerResponse, url: URL, opCheck: OperatorCheck): void {
  // a browser asking for an operator page is sent to the sign-in and back; a script gets the 403 it always got
  if (adminAuth.enabled && req.method === "GET" && wantsHtml(req.headers) && isPagePath(url.pathname) && !(OP_SESSION.queryToken && url.searchParams.has("token"))) {
    res.writeHead(303, { location: signInLocation(url), "cache-control": "no-store" });
    res.end();
    return;
  }
  sendJson(res, 403, {
    ok: false,
    error: "admin_required",
    message: !adminAuth.enabled
      ? "admin surfaces disabled: set EVENT_X_ADMIN_TOKEN"
      : opCheck.cookieIgnored === "cross_site"
        ? "The sign-in on this browser does not cover an address that changes something when that address is typed, opened from a link elsewhere, or sent from another site. Open it from the box on /operator on this service, or send the token in the x-admin-token header."
        : "bad admin token",
  });
}

const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
  // an address that is not a path is refused here; read loosely it threw, and that ended the process
  const url = requestUrl(req.url, PORT);
  if (!url) return refuseBadAddress(res);
  try {
    // the operator's sign-in page, the sign-out, and an old link with the token in its address
    if (url.pathname === OPERATOR_SIGN_IN_PATH || url.pathname === OPERATOR_SIGN_OUT_PATH || (req.method === "GET" && url.searchParams.has("token"))) {
      if (await handleOperatorSignIn(req, res, url, SIGN_IN_DEPS)) return;
    }
    if (url.pathname === "/healthz") {
      const h = healthReady();
      // brandRecordLinks says where a branded shell's record link goes: "slate" when
      // EVENT_SHADOW_SLATE_KEY is set (the same value as the shadow service), else the
      // full public record. A boolean about configuration, never the value.
      sendJson(res, h.ready ? 200 : 503, { ok: h.ready, warm: h.warm, service: "event-protect-cross-venue-demo", inPlay: IN_PLAY, brandRecordLinks: SLATE_KEY?.trim() ? "slate" : "full record", accessCode: ACCESS.on ? "required" : "off" });
      return;
    }
    // THE ACCESS CODE (accessGate.ts): while one is set, every address below is open by invitation.
    // The operator's own routes keep their own answer, and the operator is not asked for a code.
    if (ACCESS.on) {
      if (url.pathname === ACCESS_PATH) {
        await handleAccessForm(req, res, ACCESS_DEPS);
        return;
      }
      if (!isOperatorOnlyPath(url.pathname) && !operatorOf(req, url).operator && !accessGranted(ACCESS, req.headers, Date.now())) {
        answerAccessRequired(req, res, url, ACCESS_DEPS, isPagePath(url.pathname));
        return;
      }
    }
    // THE PRIVATE TEST VERSION: the operator's, and nobody else's. Switched off it is not there at all.
    if (isLabPath(url.pathname)) {
      if (!LAB.cfg.on) {
        sendJson(res, 404, { ok: false, error: "not found" });
        return;
      }
      const opCheck = operatorOf(req, url);
      if (!opCheck.operator) {
        answerNotOperator(req, res, url, opCheck);
        return;
      }
      if (isLabShadowPath(url.pathname)) {
        if (!LAB_SHADOW.cfg.on) sendJson(res, 404, { ok: false, error: "not found" });
        else handleLabShadow(LAB_SHADOW, req, res, url);
        return;
      }
      await handleLab(LAB, req, res, url);
      return;
    }
    if (await ONCHAIN_DEMO.handle(req, res, url.pathname)) return;
    if (serveMedia(req, res, url.pathname, MEDIA_DIR)) return;
    if (url.pathname === "/contact.vcf" && CARD_CONTACT) {
      if (req.method !== "GET" && req.method !== "HEAD") {
        res.writeHead(405, { allow: "GET, HEAD" });
        res.end();
        return;
      }
      const body = renderVCard(CARD_CONTACT);
      res.writeHead(200, {
        "content-type": "text/vcard; charset=utf-8",
        "content-length": Buffer.byteLength(body),
        "content-disposition": `attachment; filename="${vcardFilename(CARD_CONTACT)}"`,
        "cache-control": "public, max-age=3600",
      });
      res.end(req.method === "HEAD" ? undefined : body);
      return;
    }
    if (url.pathname === "/api/showcase") {
      const ticker = url.searchParams.get("ticker") || undefined;
      const full = payloadFromScan(await getCachedScan(), ticker);
      // Retail first: the holder's JSON carries exactly what the card shows (event, position,
      // floor/cap/credit per tier, a retail refusal sentence). The hedge leg, our take, the
      // pairing, the routes examined and raw refusal detail answer only to the operator token.
      const operator = operatorOf(req, url).operator;
      // the operator also sees where the books came from (the aggregator's feed or the venues), never the key
      sendJson(res, 200, operator ? { ...full, pricingSource: pricingSourceStatus() } : retailCrossPayload(full));
      return;
    }
    if (url.pathname === "/api/metrics" && req.method === "POST") {
      await handleMetrics(req, res);
      return;
    }
    if (url.pathname === "/api/close-quote") {
      await handleCloseQuote(req, res, url);
      return;
    }
    if (url.pathname === "/api/venue-view") {
      // the host's side of the same positions, for the embed's Venue view; retail-safe, no token
      const brand = resolveBrand(url.searchParams.get("brand"), BRAND_ALLOWLIST, EMBED_BRAND);
      const named = hostVenueNamed(brand, url.searchParams.get("k"), operatorOf(req, url).operator);
      sendJson(res, 200, venueViewPayload(await getCachedScan(), named ? brand : "", PARTNER_SHARE_PCT));
      return;
    }
    if (url.pathname === "/api/parlays") {
      const body = await fetchParlays(Date.now());
      if (body === null) {
        sendJson(res, 503, { ok: false, error: "Parlays are unavailable right now." });
        return;
      }
      res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      res.end(body);
      return;
    }
    if (url.pathname === "/api/activity") {
      const body = await fetchActivity(Date.now());
      if (body === null) {
        sendJson(res, 503, { ok: false, error: "Activity is unavailable right now." });
        return;
      }
      res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      res.end(body);
      return;
    }
    // EMBED IS THE FRONT DOOR: the first screen is the layer inside a partner's app. The board moved to /board.
    if (url.pathname === "/" || url.pathname === "/index.html" || url.pathname === "/embed") {
      recordPageLoad(funnelState, "embed", Date.now());
      funnelDirty = true;
      const brand = resolveBrand(url.searchParams.get("brand"), BRAND_ALLOWLIST, EMBED_BRAND);
      const record = brandRecordUrl(TRACK_RECORD_URL, brand, SLATE_KEY, EMBED_BRAND);
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      res.end(
        renderEventEmbedHtml({
          brand,
          minCredit: MIN_CREDIT_RULE,
          trackRecordUrl: record.url,
          recordIsSlate: record.slate,
          liveVideo: LIVE_VIDEO,
          nameVenues: NAME_HEDGE_VENUES,
          hostKey: !NAME_HEDGE_VENUES && hostVenueNamed(brand, url.searchParams.get("k"), false) ? url.searchParams.get("k") : null,
          card: url.searchParams.get("from") === "card" ? CARD_CONTACT : null,
          // no ?skin= and the brand preset decides (DraftKings ships dark, Kalshi light)
          skin: url.searchParams.get("skin") === "dark" ? "dark" : url.searchParams.get("skin") === "light" ? "light" : null,
          // no ?kind= and the brand preset decides (a sportsbook shell hides the crypto strikes)
          sportsOnly: url.searchParams.get("kind") === "sports" ? true : url.searchParams.get("kind") === "all" ? false : null,
        }),
      );
      return;
    }
    if (url.pathname === "/partner" && req.method === "GET" && !operatorOf(req, url).operator) {
      // A visitor (a partner following the pitch's link) gets the case for the console and a CTA; the console itself names our take.
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      const ctaBrand = resolveBrand(url.searchParams.get("brand"), BRAND_ALLOWLIST, EMBED_BRAND);
      res.end(
        renderPartnerCtaHtml({
          brand: ctaBrand,
          contactEmail: CONTACT_EMAIL,
          trackRecordUrl: brandRecordUrl(TRACK_RECORD_URL, ctaBrand, SLATE_KEY, EMBED_BRAND).url,
        }),
      );
      return;
    }
    if (url.pathname.startsWith("/api/admin/") || url.pathname === "/admin/funnel" || url.pathname === "/partner") {
      const opCheck = operatorOf(req, url);
      if (!opCheck.operator) {
        answerNotOperator(req, res, url, opCheck);
        return;
      }
      if (url.pathname === "/partner" && req.method === "GET") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
        res.end(
          renderPartnerHtml({
            atIso: new Date().toISOString(),
            brand: resolveBrand(url.searchParams.get("brand"), BRAND_ALLOWLIST, EMBED_BRAND),
            ledger: summarizeCrossLedger(LEDGER_PATH),
            funnel: eventFunnelSummary(funnelState, Date.now()),
            sharePct: PARTNER_SHARE_PCT,
            maxEvCostBps: MAX_EV_COST_BPS,
          }),
        );
        return;
      }
      if (url.pathname === "/admin/funnel" && req.method === "GET") {
        const nowIso = new Date().toISOString();
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
        res.end(
          renderFunnelHtml(eventFunnelSummary(funnelState, Date.now()), {
            atIso: nowIso,
            funnelPath: FUNNEL_PATH,
          }),
        );
        return;
      }
      if (url.pathname === "/api/admin/funnel" && req.method === "GET") {
        // Pretty-printed: operators read this in a browser tab.
        res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
        res.end(
          JSON.stringify(
            {
              ok: true,
              at: new Date().toISOString(),
              service: "event-protect-cross-venue-demo",
              funnelPath: FUNNEL_PATH,
              readable: `/admin/funnel${url.search}`,
              funnel: eventFunnelSummary(funnelState, Date.now()),
            },
            null,
            2,
          ),
        );
        return;
      }
      if (url.pathname === "/api/admin/reset" && (req.method === "POST" || (req.method === "GET" && url.searchParams.get("confirm") === "reset"))) {
        // FRESH START, ARCHIVE NOT DELETE: the quote ledger (receipts, partner console) and the funnel
        // are renamed beside themselves with a UTC stamp; the next scan writes a new ledger.
        const atIso = new Date().toISOString();
        const ledger = archiveLedgerFile(LEDGER_PATH, atIso);
        flushFunnel();
        const funnel = archiveLedgerFile(FUNNEL_PATH, atIso);
        funnelState = emptyEventFunnel();
        funnelDirty = true;
        flushFunnel();
        if (cache) cache = { at: 0, state: cache.state }; // the next request re-scans and writes the first fresh receipts
        sendJson(res, 200, {
          ok: true,
          at: atIso,
          archived: [ledger, funnel].filter((a) => a.archivedTo).map((a) => ({ from: a.path, to: a.archivedTo })),
          message: "quote ledger and funnel archived; a fresh ledger starts with the next scan",
          rules: { minimumCredit: describeMinimumCredit(MIN_CREDIT_RULE), maxEvCostBps: MAX_EV_COST_BPS },
        });
        return;
      }
      if (url.pathname === "/api/admin/reset") {
        sendJson(res, 405, { ok: false, error: "method_not_allowed", message: "POST /api/admin/reset with the operator token in the x-admin-token header, or GET with confirm=reset" });
        return;
      }
      if (url.pathname === "/api/admin/funnel/reset" && req.method === "POST") {
        // Counter reset for a clean measurement window; the quote ledger is untouched.
        funnelState = emptyEventFunnel();
        funnelDirty = true;
        flushFunnel();
        sendJson(res, 200, { ok: true, message: "funnel counters cleared (page loads + actions + sessions + Lock in taps)" });
        return;
      }
      sendJson(res, 404, { ok: false, error: "not found" });
      return;
    }
    if (url.pathname === "/api/receipts") {
      const summary = summarizeCrossLedger(LEDGER_PATH);
      const operator = operatorOf(req, url).operator;
      // Retail: the track record without our take or the route split (operator information).
      const { takeKeptCents, routeSplit, ...retail } = summary;
      sendJson(res, 200, {
        ok: true,
        at: new Date().toISOString(),
        ...(operator ? { takeKeptCents, routeSplit, ...retail } : retail),
      });
      return;
    }
    if (url.pathname === "/receipts") {
      recordPageLoad(funnelState, "receipts", Date.now());
      funnelDirty = true;
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      res.end(renderReceiptsHtml(summarizeCrossLedger(LEDGER_PATH)));
      return;
    }
    if (url.pathname === "/board") {
      recordPageLoad(funnelState, "app", Date.now());
      funnelDirty = true;
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      res.end(renderEventXAppHtml());
      return;
    }
    sendJson(res, 404, { ok: false, error: "not found" });
  } catch (err) {
    sendJson(res, 500, { ok: false, error: String(err instanceof Error ? err.message : err) });
  }
});

// EVENT_X_EMBED=1 lets the shadow worker import buildScan without starting this
// server. The live demo never sets it, so its boot behavior is unchanged.
if (process.env.NODE_ENV !== "test" && process.env.EVENT_X_EMBED !== "1") {
  server.listen(PORT, () => {
    // eslint-disable-next-line no-console
    console.log(`[event-protect-x] listening on :${PORT} (Lock in router: games + crypto)`);
    // eslint-disable-next-line no-console
    for (const note of ACCESS.notes) console.warn(`[event-protect-x] ${note}`);
    // prewarm so the first visitor is not the one paying for venue round-trips;
    // a failed prewarm must never crash the process (retried on first request)
    getCachedScan().catch(() => {});
    // keep the scan warm on a timer; a refresh already running is left alone (refreshInBackground)
    if (KEEP_WARM_MS > 0) setInterval(refreshInBackground, KEEP_WARM_MS).unref();
    setInterval(flushFunnel, 60_000).unref();
    // the private test version's loop: the books of the paper tickets open, and nothing when there are none
    LAB.start();
    // the shadow run: one look at the board a minute, and the same loop on its own paper tickets
    LAB_SHADOW.start();
  });
  // Best-effort flush on shutdown so a deploy does not drop the last minute of counters.
  for (const sig of ["SIGTERM", "SIGINT"] as const) {
    process.once(sig, () => {
      flushFunnel();
      process.exit(0);
    });
  }
}

export { server, buildPayload, buildScan, flushFunnel, LAB, LAB_SHADOW };

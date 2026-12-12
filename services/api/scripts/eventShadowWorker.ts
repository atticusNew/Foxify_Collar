#!/usr/bin/env tsx
/**
 * EARN & PROTECT — EVENT SHADOW RUN (track-record service)
 *
 * Runs the same protection router as the public demo, continuously, and turns
 * it into an auditable history:
 *   - every SCAN interval, every quotable board row becomes one simulated
 *     position (one per market, ever; first priced quote wins). The scan is
 *     told which markets the book already holds, so it walks past them and
 *     reaches every quotable game in the window over successive scans,
 *   - every SETTLE interval, positions whose events have passed are marked
 *     against the official Kalshi result (floor or cap plus credit, versus
 *     the naked payout),
 *   - the append-only JSONL ledger is replayed on every page view; nothing
 *     is ever edited in place.
 *
 * What is real: venue prices, quoted terms, official results.
 * What is simulated: the positions. No venue credentials, no wallets; this
 * service is structurally unable to trade, deposit, or pay.
 *
 * ISOLATION: imports the demo's scanner with EVENT_X_EMBED=1 (no second demo
 * server starts). Nothing here touches the production Earn & Protect deploy.
 *
 * Run: npx tsx services/api/scripts/eventShadowWorker.ts
 * Env: EVENT_SHADOW_PORT (default 8793) · EVENT_SHADOW_LEDGER_PATH
 *      EVENT_SHADOW_SCAN_MS (default 5m) · EVENT_SHADOW_SETTLE_MS (default 10m)
 *      EVENT_SHADOW_SETTLE_GRACE_MS (default 3h) · EVENT_SHADOW_VOID_AFTER_MS (default 72h)
 *      EVENT_SHADOW_CRYPTO_SHARE_MAX (default 0.5) · EVENT_SHADOW_CRYPTO_FLOOR_PER_DAY (default 4)
 *      EVENT_SHADOW_REREAD_HOURS (price every open game again on every venue this long before its
 *      lock, default 2; 0 = off) · EVENT_SHADOW_REREAD_MS (how often that is checked, default 60s)
 *      EVENT_SHADOW_IN_GAME_MINUTES (price every open game again on every venue this long after its
 *      start, in play, default 20; 0 = off; the read is taken on the same timer as the pre-lock one)
 *      EVENT_SHADOW_HOLD_HOURS (hold the feed's reference books for every open game this long before
 *      its lock and price it again the moment one opens, default 48; 0 = off; needs the aggregator
 *      key) · EVENT_SHADOW_HOLD_MS (how often the holds are reconciled, default 60s)
 *      plus the demo's EVENT_X_* scanner knobs (contracts, board rows, series)
 *      Last-leg shadow (crossVenue/lastLeg.ts): EVENT_LASTLEG_ENABLED (default on) · EVENT_LASTLEG_TICK_MS (10m)
 *      · EVENT_LASTLEG_LEDGER_PATH · EVENT_LASTLEG_STAKE_CENTS · EVENT_LASTLEG_LEG_COUNTS · EVENT_LASTLEG_TICKETS_PER_SIZE
 *      · EVENT_LASTLEG_MAX_OPEN · EVENT_LASTLEG_MAX_PER_GAME (3: no game on more undecided tickets than this)
 *      · EVENT_LASTLEG_FAV_MIN_MILLI / _MAX_MILLI · EVENT_LASTLEG_MIN_GAP_MS · EVENT_LASTLEG_WINDOW_MS
 *      · EVENT_LASTLEG_LEAGUES · EVENT_LASTLEG_CATALOG_PAGES · EVENT_LASTLEG_VOID_AFTER_MS
 * Alerts (optional, see crossVenue/shadowAlerts.ts): EVENT_SHADOW_ALERT_BOT_TOKEN +
 *      EVENT_SHADOW_ALERT_CHAT_ID (Telegram) and/or EVENT_SHADOW_ALERT_WEBHOOK_URL
 * Ledger fingerprints (crossVenue/ledgerFingerprint.ts): EVENT_SHADOW_FINGERPRINTS (default on; 0 = off)
 *      · EVENT_SHADOW_FINGERPRINT_CHECK_MS (how often each ledger is hashed again from its first byte
 *      and compared with what was published, default one day; also done at start-up)
 *
 * Durability: everything lives on one Render disk. GET /api/shadow/export/files lists every
 * file the service keeps (keptFiles.ts) and GET /api/shadow/export?file=<name> is one of them
 * byte for byte, so the whole disk's record can be mirrored off-box on a schedule
 * (.github/workflows/event-ledger-backup.yml does it nightly). GET /api/shadow/export alone is
 * still the record's ledger
 * (`curl -s -H "x-admin-token: $EVENT_X_ADMIN_TOKEN" https://<service>/api/shadow/export > backup-$(date +%F).jsonl`).
 *
 * Fingerprints: GET /api/shadow/fingerprints (public) lists one SHA-256 per closed UTC day of the
 * ledger, chained, so a saved fingerprint shows later whether the history behind it was changed;
 * the record page prints the latest. They are recorded once, append-only, in
 * `<ledger>.fingerprints.jsonl` beside the ledger. A ledger that stops hashing to a published day
 * is said on the page, on /healthz and through the alerts, and is never repaired. A copy is
 * checked with scripts/eventLedgerFingerprint.ts. The lock ledgers are fingerprinted the same way
 * and listed for the operator only (?ledger=lock, &holder=; the /holders page).
 *
 * GET /healthz is public liveness only (ok, service, positions, last scan/settle).
 * Ledger and receipt paths, hedge strategy and venues, error text and failure
 * counters come back on the same route with the operator token.
 *
 * WHAT IS PUBLIC: the record (/, /api/shadow, /api/shadow/positions.csv, /api/shadow/parlays)
 * carries quoted terms, official results and the holder's money on every row, with our side
 * as totals; where the other side was bought and our own side of each row are the operator's
 * (publicRecord.ts, the public CSV's columns); /api/shadow/scoreboard (and .csv, and the /scoreboard page) is the venue scoreboard
 * drawn from it by week (venueScoreboard.ts: which venue took the other side, by how much, what
 * its fee schedule charged, how often each priced, the refusals), with the venues lettered for the public and named for the operator. Everything that is a study rather than a receipt (rule counterfactuals, hedge
 * receipts, the last-leg tickets, netting measured on the book) is an operator view. A new
 * measurement joins the operator views first; it reaches the record only by decision.
 *
 * A holder's lock (source "lock", its own ledger) also carries the money between the two parties:
 * POST /api/shadow/cash (operator) records each payment against the leg it pays (credit, floor,
 * handback); the holder's receipt and the public record say what is owed and what was paid
 * (`curl -s -X POST -H "x-admin-token: $EVENT_X_ADMIN_TOKEN" -H "content-type: application/json" \
 *   -d '{"ticker":"KX...","leg":"floor","cents":1200,"method":"venue transfer","ref":"..."}' https://<service>/api/shadow/cash`).
 */

import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createReadStream, existsSync, readdirSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { basename, dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import {
  CASH_LEGS,
  appendShadowRecord,
  cashDue,
  closeNetCents,
  hedgeUnitsOf,
  ledgerStats,
  loadShadowPositions,
  lockable,
  currentShadowPositions,
  positionsCsv,
  summarizeShadow,
  type CashLeg,
  type HedgeFillOnRecord,
  type ShadowPosition,
  type ShadowSummary,
} from "../src/eventCollar/crossVenue/shadowLedger";
import {
  buildShadowAlerter,
  evaluateShadowHealth,
  parseShadowAlertsFromEnv,
  type ShadowAlerter,
} from "../src/eventCollar/crossVenue/shadowAlerts";
import {
  counterfactualsFor,
  inPlayConfig,
  rereadQuotesFor,
  type ShadowBookOpened,
  type ShadowCounterfactuals,
} from "../src/eventCollar/crossVenue/shadowCounterfactuals";
import type { AggregatorBookSource } from "../src/eventCollar/crossVenue/aggregatorBooks";
import type { HeldBookOpen, HeldBooks } from "../src/eventCollar/crossVenue/aggregatorHeldBooks";
import type { ReferenceBookId } from "../src/eventCollar/crossVenue/venueBooks";
import {
  DEFAULT_CROSS_CONFIG,
  PARLAY_LAST_PICK_TIER,
  PROTECTION_TIERS,
  capTotalCents,
  centsOf,
  contractHundredths,
  floorTotalCents,
  type CrossQuoteResult,
  type CrossSearchConfig,
  type HedgeLeg,
  type HedgeRoute,
  type PmBook,
  type ProtectionTier,
} from "../src/eventCollar/crossVenue/types";
import type { NoAskLevel } from "../src/eventCollar/crossVenue/kalshiLadder";
import { getMarketResult, getSettledMarkets, kalshiBase, type KalshiSettledMarket } from "../src/eventCollar/kalshiPublic";
import { PICK_SERIES, parlayRecordOf, parsePickQueries, resolvePicks, verifyParlayLock, type PickMarket, type PickQuery, type PicksView } from "../src/eventCollar/crossVenue/parlayPicks";
import { checkRule, kalshiRuleText, kalshiRuleUrl, pinRule, pinVenueRules, ruleStateLabel, venueRulesText, type RuleEvidence } from "../src/eventCollar/crossVenue/ruleEvidence";
import { VENUE_NAMES, hedgeVenueOf, hedgeVenuesFromEnv, rulesFor, type HedgeRouting, type SettlementVenue } from "../src/eventCollar/crossVenue/hedgeRouting";
import { foldProphetXFee, prophetxFeeBpsFromEnv, prophetxFeeForTicker, prophetxTakerBpsFromEnv, prophetxTakerLeaguesFromEnv } from "../src/eventCollar/crossVenue/prophetxOrders";
import { TIER_RULES } from "../src/eventCollar/crossVenue/collarSearch";
import { parseAdminAuthFromEnv, tokenBucketLimiter } from "../src/eventCollar/crossVenue/eventFunnel";
import { keptFileByName, keptFiles, type KeptBase, type KeptFilesList } from "../src/eventCollar/crossVenue/keptFiles";
import { refuseBadAddress, requestUrl } from "../src/eventCollar/requestUrl";
import { ACCESS_CONTACT_DEFAULT, ACCESS_DAYS, accessGateFromEnv, accessGranted, accessTally, answerAccessRequired, handleAccessForm, readMark, type AccessDeps } from "../src/eventCollar/crossVenue/accessGate";
import { handleOperatorSignIn, isPagePath, OPERATOR_SIGN_IN_PATH, OPERATOR_SIGN_OUT_PATH, operatorCheck, operatorSessionConfigFromEnv, signInLocation, wantsHtml, type SignInDeps } from "../src/eventCollar/crossVenue/operatorSession";
import {
  BookHedgeExecutor,
  appendHedgeReceipt,
  intentFromHedge,
  sellIntentForNovig,
  loadHedgeReceipts,
  sellIntentForKalshi,
  sellIntentForProphetX,
  summarizeHedgeReceipts,
  type HedgeExecutor,
  type HedgeIntent,
  type HedgeReceipt,
  type HedgeVenue,
} from "../src/eventCollar/crossVenue/hedgeExecutor";
import { hedgeExecutorFromEnv } from "../src/eventCollar/crossVenue/hedgeExecutorFromEnv";
import { inPlayFromEnv, inPlayMaxMsFromEnv } from "../src/eventCollar/crossVenue/lockWindow";
import { liveRailsFromEnv } from "../src/eventCollar/crossVenue/liveHedge";
import { capitalModel } from "../src/eventCollar/crossVenue/capitalModel";
import { holderKeyCounts, pilotCheck, readDiskFacts, type PilotReport } from "../src/eventCollar/crossVenue/pilotCheck";
import { LEAVE_BEING_CHECKED, LEAVE_UNCONFIRMED, appendPending, capRefusals, clearable, judgeHedge, loadPending, lockMode, notRealRefusals, pendingId, pendingRecordFor, refusalWords, summarizePending, type CapRefusalLine, type PendingRecord, type SaleLeftRecord } from "../src/eventCollar/crossVenue/hedgeFirst";
import { LEAVE_NOT_OPEN, LEAVE_NOT_SOLD, LOCK_NOT_OPEN, isRealOnly, notRealOnly, notRealReason, realOnlyHoldersFromEnv, type NotRealWhy, type RealOnlyHolders } from "../src/eventCollar/crossVenue/realOnlyHolders";
import {
  capRefusalDetails,
  capRefusalWords,
  checkExposure,
  exposureCapsFromEnv,
  exposureView,
  fillsBehind,
  gameCentsOf,
  gameKeyOf,
  hedgeReserveCents,
  holderCentsOf,
  holderKeyOf,
  lockedAttempts,
  openExposure,
  proposedExposure,
  type ExposureAdd,
  type ExposureCaps,
  type OpenExposure,
} from "../src/eventCollar/crossVenue/exposureCaps";
import { sentUnitsMilliOn, tickerArmed } from "../src/eventCollar/crossVenue/liveHedge";
import { KALSHI_SHARDS, KalshiAccountClient, KalshiApiError, shardForTicker, type KalshiAccountSnapshot, type KalshiApiKeyInfo } from "../src/eventCollar/crossVenue/kalshiAccount";
import { kalshiRfqCredentialsFromEnv } from "../src/eventCollar/crossVenue/kalshiRfq";
import { AggregatorApiError } from "../src/eventCollar/crossVenue/aggregatorMarkets";
import { FEE_RULE_TEXT, renderCapitalHtml, renderHoldersHtml, renderPilotCheckHtml, renderShadowHtml, renderShadowReportHtml, renderSlateHtml, renderUsageHtml, renderVenuesHtml } from "./eventShadowHtml";
import { memberUsage, parseUsageDay, parseUsageExclude, type MemberUsage } from "../src/eventCollar/crossVenue/memberUsage";
import { publicPosition } from "../src/eventCollar/crossVenue/publicRecord";
import { buildRealizedBook, lockKeyOf, publicRealSummary, realizedMonthlyCsv, type RealizedBook } from "../src/eventCollar/crossVenue/realizedBook";
import { VERDICT_WORDS, isUtcDay, reconcileDay, type DayRecon } from "../src/eventCollar/crossVenue/realizedRecon";
import { appendReconRun, dailyCheckDue, differsAlertText, latestRunPerDay, loadReconRuns, reconRunOf, reconRunView, type ReconRunRecord } from "../src/eventCollar/crossVenue/realizedReconLog";
import { readVenueFills, venueFillReadersFromEnv, type ReadOptions, type VenueFillReaders, type VenueFillReadersView } from "../src/eventCollar/crossVenue/venueFillReaders";
import { renderScoreboardHtml } from "./eventScoreboardHtml";
import { memberAppHtml, memberPrivacyHtml } from "./memberAppHtml";
import { ATTICUS_BIRD_PNG, ATTICUS_WORDMARK_PNG, ICON_180_PNG, ICON_192_PNG, ICON_512_PNG, STX_LOGO_PNG } from "./memberAppAssets";
import { archiveLedgerFile, archiveLedgerLines, archiveLinesPathFor, archivePathFor } from "../src/eventCollar/crossVenue/ledgerArchive";
import { fingerprintReport, mismatchWords, type LedgerFingerprintStatus } from "../src/eventCollar/crossVenue/ledgerFingerprint";
import { LedgerFingerprintKeeper } from "../src/eventCollar/crossVenue/ledgerFingerprintKeeper";
import { cryptoOpenAllowed, openMixRuleFromEnv } from "../src/eventCollar/crossVenue/openMix";
import {
  earlyCloseRuleFromEnv,
  earlyCloseSchedule,
  getKalshiBookSides,
  quoteEarlyClose,
  type EarlyCloseBooks,
  type EarlyCloseQuote,
  type EarlyCloseTerms,
} from "../src/eventCollar/crossVenue/earlyClose";
import { getPmBook } from "../src/eventCollar/crossVenue/polymarketPublic";
import { getComboLegStatus, getComboMarkets } from "../src/eventCollar/crossVenue/polymarketCombos";
import {
  appendLastLegRecord,
  lastLegConfigFromEnv,
  lastLegCsv,
  loadLastLegTickets,
  lockVersusSell,
  runLastLegTick,
  summarizeLastLeg,
  summarizeLegRules,
  type LastLegRouter,
  type LastLegTickReport,
  type RoutedQuote,
} from "../src/eventCollar/crossVenue/lastLeg";
import { retailParlays, withoutLockVenues } from "../src/eventCollar/crossVenue/parlayRetail";
import { measureNetting } from "../src/eventCollar/crossVenue/shadowNetting";
import { venueBreakdown, venueBreakdownCsv } from "../src/eventCollar/crossVenue/shadowVenues";
import { findVenueSlate, parseVenueSlates, slateAccessOk, slateLeaguesOnRecord, slateLinkKey, slatePositions } from "../src/eventCollar/crossVenue/venueSlate";
import type { CandidateResult, ScanOptions, ScanState, listGameMarkets, pricingSourceStatus, quoteOne, referenceCatalog } from "./eventProtectXDemoService";
import { HOLDER_ALIAS_RE, holderKeysFromEnv, lockCaller, lockKeyFromEnv, parseLockRequest, readJsonBody } from "../src/eventCollar/crossVenue/lockGate";
import { ExtTelemetryStore, parseExtTelemetry } from "../src/eventCollar/crossVenue/extTelemetry";
import { VenueClient, excludedWalletsFromEnv, holderPositions, signerFromPem, venueConfigFromEnv, type HolderPosition, type ProtectableMarket } from "../src/eventCollar/crossVenue/venuePositions";
import { PlaysClient, holderPlays, playsConfigFromEnv } from "../src/eventCollar/crossVenue/venuePlays";
import { novigRouteOf, referenceSourcesFromEnv, signedHedgeBook, signedHostFromEnv, type ReferenceBook } from "../src/eventCollar/crossVenue/venueBooks";
import { polyUsForProcess, polyUsPreflight, type PolyUsBookStream, type PolyUsClient, type PolyUsEnvConfig } from "../src/eventCollar/crossVenue/polymarketUs";
import { referencePrintSourcesFromEnv } from "../src/eventCollar/crossVenue/venuePrints";
import { loadRefusals, recordScanRefusals, saveRefusals, summarizeRefusals, type RefusalSummary } from "../src/eventCollar/crossVenue/shadowRefusals";
import { letterScoreboardVenues, venueScoreboard, venueScoreboardCsv } from "../src/eventCollar/crossVenue/venueScoreboard";
import { retailCrossQuote } from "../src/eventCollar/retailShowcase";
import { saleSharePercent } from "../src/eventCollar/shareScale";
import { appendTermsAcceptance, loadTermsAcceptances, parseAcceptRequest, TERMS_NOT_ACCEPTED, termsInForceFromEnv, termsOnRecordFor, termsRefusalMessage, termsStanding, type TermsInForce } from "../src/eventCollar/crossVenue/termsAcceptance";
import { ComboLegMemory, MemberApiError, MemberSessions, clientOrderIdFor, comboTickerOf, isComboTicker, leagueOfCompetition, marketResultWord, matchMemberMarket, maxPriceMicroOf, memberAppConfigFromEnv, memberDemoFromEnv, memberHolderPositions, memberKeyOf, winnerClubOf, type MemberBalance, type MemberClient, type MemberHolderPosition, type MemberParlayLeg, type RawMemberOrder } from "../src/eventCollar/crossVenue/memberApp";
import { askLevels, bidLevels, buyBackRecordOf, centsPerDollarOf, executeLimitOrder, followOrder, memberTailTerms, ownContracts, priceString, quoteBuyBack, quoteSaleTiers, saleEvCostBps, saleRecordOf, venueContractsOf, type ExecuteOptions, type OrderOutcome, type SaleTierQuote } from "../src/eventCollar/crossVenue/memberSale";
import { COMBO_LEGS_CEILING, COMBO_MIN_LEGS, COMBO_REQUEST_LIFE_MS, ComboDesk, ComboError, comboBuyTerms, comboMaxLegsOf, comboCashOutTerms, comboPriceString, comboTickMicroOf, isMoneyString, isRfqId, type ComboBest, type ComboLegAsk, type ComboPlaced, type ComboRequest } from "../src/eventCollar/crossVenue/memberCombo";
import { MICRO_PER_CENT, MICRO_PER_DOLLAR, MILLI_PER_CONTRACT, decimalUnits, divInt, mulDiv } from "../src/eventCollar/crossVenue/exactDecimal";
import { appendMemberBuy, buyRecordOf, buyStillGood, loadMemberBuys, memberBuyFromEnv, memberBuyTotals, memberBuyView, memberBuysOf, parseBuyShown, parseSpendCents, quoteBuy, usdWords, type BuyQuote, type MemberBuyRecord, type MemberBuySettings, type MemberComboPick } from "../src/eventCollar/crossVenue/memberBuy";
import { COMBO_STOP_RETRY_MS, COMBO_STOP_WAITING_AFTER, MemberRuleStore, RULE_LIFE_MS, comboFloorOf, comboStopRetryMs, ruleMaxTries, comboRulePlanView, comboRuleTermsFor, comboStopFirstRead, comboStopNear, comboStopStep, comboWorthOf, comboWorthScaled, coverOrderOf, memberRulesFromEnv, parseRuleAsk, rulePlanView, ruleStep, ruleTermsFor, ruleView, type MemberRule, type MemberRuleSettings, type RuleAction, type RuleAsk, type RuleEndWhy } from "../src/eventCollar/crossVenue/memberRules";
import { coverBuysOf, coverCapVenueContracts, gameCanEndLevel, heldCovers, lastLegOf, memberLastLegFromEnv, opponentMarketOf, quoteCover, type CoverQuote } from "../src/eventCollar/crossVenue/memberCover";
import type { MemberComboSale, MemberSaleComparison, MemberSaleRecord } from "../src/eventCollar/crossVenue/shadowLedger";
import type { RawOutcomeMarket } from "../src/eventCollar/crossVenue/venueMarkets";
import { outcomeCompetitionCode } from "../src/eventCollar/crossVenue/venueBooks";

const PORT = Number(process.env.EVENT_SHADOW_PORT || process.env.PORT || 8793);
const LEDGER_PATH = process.env.EVENT_SHADOW_LEDGER_PATH || "/tmp/event-demo/shadow-ledger.jsonl";
const SCAN_MS = Number(process.env.EVENT_SHADOW_SCAN_MS || 5 * 60_000);
const SETTLE_MS = Number(process.env.EVENT_SHADOW_SETTLE_MS || 10 * 60_000);
/** wait this long past the event time before asking for a result (games run long) */
const SETTLE_GRACE_MS = Number(process.env.EVENT_SHADOW_SETTLE_GRACE_MS || 3 * 3_600_000);
/** an event with no official result after this long is voided (postponed, rebooked) */
const VOID_AFTER_MS = Number(process.env.EVENT_SHADOW_VOID_AFTER_MS || 72 * 3_600_000);
/**
 * EARLY CLOSES: a share of positions leave before the lock, priced as a new trade at the live
 * books that second (EVENT_SHADOW_EARLY_CLOSE_SHARE_PCT, default 20; 0 disables). The record then
 * shows what leaving early paid against holding, and what crossing the books cost against the mid.
 */
const CLOSE_MS = Number(process.env.EVENT_SHADOW_CLOSE_MS || 60_000);
const earlyCloseRule = earlyCloseRuleFromEnv(process.env);
/**
 * PRE-LOCK RE-READ: every open game is priced again on both routes and every reference this many
 * hours before its lock, from fresh books at the position's size, and the read is written beside
 * the open (shadowCounterfactuals.ShadowReread). The open-time read is days before tip for most
 * games, when a venue that opens its books late is not listed yet; the pre-lock read is when a
 * late tap's hedge would actually be placed. Measurement only: nothing is re-hedged or re-written.
 */
const REREAD_HOURS = (() => {
  const raw = process.env.EVENT_SHADOW_REREAD_HOURS;
  const n = Number(raw);
  return raw !== undefined && raw.trim() !== "" && Number.isFinite(n) && n >= 0 && n <= 48 ? n : 2;
})();
const REREAD_MS = Number(process.env.EVENT_SHADOW_REREAD_MS || 60_000);
/** reads per tick, so a Sunday slate of games due at once is spread over a few ticks rather than one burst at the venues */
const REREAD_MAX_PER_TICK = 12;
let lastRereadAt: string | null = null;
let lastRereadError: string | null = null;
let rereadDueLastTick = 0;
let rereadWrittenLastTick = 0;
let rereadInFlight = false;

/**
 * IN-GAME RE-READ: every open game is priced again the same way a fixed number of minutes after
 * its start, while it is in play (shadowCounterfactuals.ShadowInGameReread). The question it
 * answers is whether a floor could be priced at all once the game has begun: which venues still
 * carry a book on the opposing outcome, how wide the protected market's own spread has gone, and
 * what the default tier would pay from those books at the position's size. Measurement only: the
 * lock window stays at 45 minutes before the start, nothing is hedged in play, and the read is the
 * operator's (/venues, the CSV), never the public record's. A game whose read-minute passed while
 * the worker was away is not read late: the read is of that minute or not at all.
 */
const IN_GAME_MINUTES = (() => {
  const raw = process.env.EVENT_SHADOW_IN_GAME_MINUTES;
  const n = Number(raw);
  return raw !== undefined && raw.trim() !== "" && Number.isFinite(n) && n >= 0 && n <= 240 ? n : 20;
})();
/** how long after its read-minute a game is still read (the venues down, the worker restarting): past this, it goes unread */
const IN_GAME_LATE_MINUTES = 30;
let lastInGameAt: string | null = null;
let lastInGameError: string | null = null;
let inGameDueLastTick = 0;
let inGameWrittenLastTick = 0;
let inGameInFlight = false;

/**
 * HELD BOOKS: for every open game inside this window the worker keeps a subscription on the
 * aggregator's stream for each reference venue's book on the opposing outcome
 * (aggregatorHeldBooks.ts), and the first time that book shows a level the game is priced again
 * on every venue at that second, written beside the open as a `book_open` re-read
 * (shadowCounterfactuals.ShadowBookOpenReread). The pre-lock re-read measures a fixed moment; this
 * one measures the moment the late venue actually listed. The partner's own advice: hold the
 * subscription and catch the open, rather than wait for the fixed read. Needs the aggregator key;
 * without it nothing is held and the health says so. Measurement only, like the re-read.
 */
const HOLD_HOURS = (() => {
  const raw = process.env.EVENT_SHADOW_HOLD_HOURS;
  const n = Number(raw);
  return raw !== undefined && raw.trim() !== "" && Number.isFinite(n) && n >= 0 && n <= 240 ? n : 48;
})();
const HOLD_MS = Number(process.env.EVENT_SHADOW_HOLD_MS || 60_000);
/** new games looked up per tick: each is one REST call to the feed, spaced by the source */
const HOLD_MAX_NEW_PER_TICK = 24;
/** a book-open read whose venues were unreachable is tried again this many times, one per tick */
const BOOK_OPEN_MAX_ATTEMPTS = 3;
let heldSource: AggregatorBookSource | null = null;
let heldBooksConn: HeldBooks | null = null;
/** the holds per ticker: which ledger the position is on, and the hold keys (one per reference venue) */
const holdsByTicker = new Map<string, { path: string; keys: string[]; sinceIso: string }>();
/** opens the stream reported, waiting to be priced; drained by the hold tick and on arrival */
const openQueue: Array<{ ev: HeldBookOpen; attempts: number }> = [];
let openDraining = false;
let lastHoldAt: string | null = null;
let lastHoldError: string | null = null;
let holdWantedLastTick = 0;
let holdNotMappedLastTick = 0;
let bookOpensWritten = 0;

/**
 * LAST-LEG SHADOW: representative parlay tickets built from Polymarket's public combo-leg catalog,
 * tracked leg by leg, and quoted for protection at the moment every leg but the last has hit
 * (lastLeg.ts). Its own append-only ledger beside the positions ledger. The raw tickets with their
 * hedge legs are operator views; the retail shape (/api/shadow/parlays) and the lock-sell-hold
 * card on the public record are public, and the demo's Parlays tab reads the former.
 */
const LASTLEG_PATH = process.env.EVENT_LASTLEG_LEDGER_PATH || join(dirname(LEDGER_PATH), "lastleg-ledger.jsonl");
const lastLegCfg = lastLegConfigFromEnv(process.env);
let lastLastLegAt: string | null = null;
let lastLastLegError: string | null = null;
let lastLastLegReport: LastLegTickReport | null = null;

/**
 * VENUE SLATES (crossVenue/venueSlate.ts): the record cut to one venue's leagues, with its name
 * on the page, at /slate/<slug> and /slate/<slug>.csv. Reached by the share key (?k=) or the
 * operator token; no key configured and no slate page opens. Nothing is read from the venue.
 */
const venueSlates = parseVenueSlates(process.env.EVENT_SHADOW_SLATES);
const SLATE_KEY = process.env.EVENT_SHADOW_SLATE_KEY;
/** the interactive demo, which renders in a venue's brand with ?brand= */
const DEMO_URL = (process.env.EVENT_SHADOW_DEMO_URL || "https://atticus-event-demo-cross-venue.onrender.com").replace(/\/+$/, "");
const RECORD_URL = (process.env.EVENT_SHADOW_PUBLIC_URL || "https://atticus-event-shadow.onrender.com").replace(/\/+$/, "");
/**
 * Whether a prospect's slate page names the hedge venues (EVENT_X_NAME_HEDGE_VENUES=1, the same
 * switch the demo page reads). Off by default: the page says how many venues compete, and only
 * the operator's token reads which.
 */
const SLATE_NAMES_HEDGE_VENUES = process.env.EVENT_X_NAME_HEDGE_VENUES === "1";
/** the books the hedges are bought on, by public name, keyed by the record's route codes */
const HEDGE_VENUE_NAMES: Record<string, string> = { kalshi_self: "Kalshi", polymarket: "Polymarket", prophetx: "ProphetX", novig: "Novig" };
/**
 * Which hedge venues are offered tonight (EVENT_HEDGE_VENUES, hedgeRouting.hedgeVenuesFromEnv): the
 * same reading the engine quotes with; here for the status page and the routing's words.
 */
const HEDGE_VENUES = hedgeVenuesFromEnv(process.env);
/** ProphetX's fee on net gains at settlement, for the status page; each game's own fee (by league) is folded into its book before any walk (prophetxOrders.prophetxFeeForTicker) */
const PROPHETX_FEE_BPS = prophetxFeeBpsFromEnv(process.env);

/** one line per hedge: which strategy filled it, at what, and why the other did not */
const RECEIPTS_PATH = process.env.EVENT_HEDGE_RECEIPTS_PATH || join(dirname(LEDGER_PATH), "hedge-receipts.jsonl");
/** one entry per market the scan priced and declined, with the engine's reason (shadowRefusals.ts) */
const REFUSALS_PATH = process.env.EVENT_SHADOW_REFUSALS_PATH || join(dirname(LEDGER_PATH), "scan-refusals.json");
/** the record's refusal figures against the positions it holds; read on every page */
function refusalSummary(positions: ReadonlyArray<{ ticker: string; kind: string }>): RefusalSummary {
  return summarizeRefusals(loadRefusals(REFUSALS_PATH), positions);
}
/**
 * A real holder's locks live in their own ledger beside the scan's. The scan opens one showcase
 * position per market; a holder may lock the same market, so the two cannot share a file keyed by
 * ticker. Same record shape, same settlement; never early-closed (that experiment is the scan's).
 */
const LOCK_LEDGER_PATH = process.env.EVENT_SHADOW_LOCK_LEDGER_PATH || join(dirname(LEDGER_PATH), "lock-ledger.jsonl");
/**
 * The pending trail (hedgeFirst.ts): one line before a real hedge order leaves, one when the
 * attempt ends. Beside the lock ledger, so it rides the same disk and the same backup.
 */
const PENDING_PATH = process.env.EVENT_SHADOW_LOCK_PENDING_PATH || join(dirname(LOCK_LEDGER_PATH), "lock-pending.jsonl");
const hedgeChoice = hedgeExecutorFromEnv(process.env, null, { receiptsPath: RECEIPTS_PATH });
/**
 * THE DAILY CHECK (realizedRecon.ts): once a day the UTC day that ended last is compared, our
 * ledger's real fills against each venue's own, and the result is appended here, beside the lock
 * ledger. The venues are read with the keys already in the env (venueFillReaders.ts): signed
 * GETs only. A venue with no key is "could not be checked: no key for <venue>". The timer waits
 * EVENT_REALIZED_RECON_AFTER_MINUTES past midnight UTC so the venues' lists hold the day's last
 * fills; EVENT_REALIZED_RECON_DAILY=0 turns the timer off and leaves the operator's route.
 */
const RECON_PATH = process.env.EVENT_REALIZED_RECON_PATH || join(dirname(LOCK_LEDGER_PATH), "realized-recon.jsonl");
const RECON_DAILY = process.env.EVENT_REALIZED_RECON_DAILY !== "0";
const RECON_AFTER_MIN = (() => {
  const n = Number(process.env.EVENT_REALIZED_RECON_AFTER_MINUTES ?? 30);
  return Number.isFinite(n) && n >= 0 ? Math.min(Math.floor(n), 23 * 60) : 30;
})();
const RECON_TICK_MS = 5 * 60_000;
let fillReaders: { readers: VenueFillReaders; view: VenueFillReadersView } = venueFillReadersFromEnv(process.env);
let fillReadOpts: ReadOptions = {};
/**
 * Kalshi account administration (kalshiAccount.ts), with the same key the direct hedge signs
 * with, in any strategy: the tier (API rate tier, not an account type), the subaccounts and their
 * cash per shard, and the transfers that put cash where a pod's subaccount will spend it. Reads
 * and in-account transfers only; nothing here places an order. Operator token. Unset key: 503.
 */
const kalshiAccountCreds = kalshiRfqCredentialsFromEnv(process.env);
const kalshiAccount = kalshiAccountCreds ? new KalshiAccountClient(kalshiAccountCreds) : null;
/**
 * Operator views (rule comparison, hedge receipts, raw ledger, full CSV) are
 * gated: they are what we are learning, not what was quoted. Same token as the
 * demo's /admin/funnel; fail-closed when unset so the public record is all
 * that is ever public by default.
 */
const adminAuth = parseAdminAuthFromEnv(process.env);
/** The operator's sign-in (operatorSession.ts): how long it lasts, and whether a token in an address is still read. */
const OP_SESSION = operatorSessionConfigFromEnv(process.env);
/** Sign-in attempts per caller: eight, refilling over a minute. */
const signInAttempts = tokenBucketLimiter(8, 60_000);
const signInAttemptsAll = tokenBucketLimiter(120, 60_000);
/** crypto strikes roll over hourly; without a ceiling they crowd the games out of the record */
const openMix = openMixRuleFromEnv(process.env);
let cryptoSkippedLastScan = 0;
const OPERATOR_PATHS = new Set([
  "/report",
  "/api/shadow/report",
  "/api/shadow/hedges",
  "/api/shadow/hedges/preflight",
  "/api/shadow/polymarket-us/preflight",
  "/api/shadow/hedges/resend",
  "/api/shadow/hedges/pod",
  "/api/shadow/kalshi/account",
  "/api/shadow/kalshi/account/upgrade",
  "/api/shadow/kalshi/subaccounts",
  "/api/shadow/kalshi/subaccounts/transfer",
  "/api/shadow/kalshi/shards/transfer",
  "/api/shadow/kalshi/keys",
  "/api/shadow/kalshi/keys/delete",
  "/api/shadow/lock/reset",
  "/api/shadow/lock/pending",
  "/api/shadow/lock/pending/clear",
  "/api/shadow/cash",
  "/api/shadow/cash/in-full",
  "/api/shadow/holders",
  "/api/shadow/member/raw",
  "/api/shadow/member/buys",
  "/holders",
  "/pilot-check",
  "/api/shadow/pilot-check",
  "/capital",
  "/api/shadow/capital",
  "/api/shadow/export",
  "/api/shadow/export/files",
  "/api/shadow/reset",
  "/api/shadow/lastleg",
  "/api/shadow/lastleg.csv",
  "/api/shadow/netting",
  "/venues",
  "/api/shadow/venues",
  "/api/shadow/venues.csv",
  "/api/shadow/venues/catalog",
  "/api/shadow/ext-telemetry/summary",
  "/api/shadow/realized",
  "/api/shadow/realized.csv",
  "/api/shadow/realized/check",
  "/usage",
  "/api/shadow/usage",
]);

const alertCfg = parseShadowAlertsFromEnv(process.env);
const alerter: ShadowAlerter = buildShadowAlerter(alertCfg);
const BOOT_MS = Date.now();

let scan: ((opts?: ScanOptions) => Promise<ScanState>) | null = null;
let searchConfig: () => CrossSearchConfig = () => DEFAULT_CROSS_CONFIG;
/** the lock path's engine calls (eventProtectXDemoService), wired in main() with the scanner */
let quoteOneFn: typeof quoteOne | null = null;
let listGameMarketsFn: typeof listGameMarkets | null = null;
/**
 * PARLAY PICKS (parlayPicks.ts): a ticket's picks are placed on the week's open game markets and
 * on the markets settled in the last two weeks, which carry the results of the picks already
 * played. The settled lists are read from Kalshi's public API per league and kept a minute; the
 * tests replace the reader.
 */
const PICKS_SETTLED_LOOKBACK_MS = 14 * 86_400_000;
const PICKS_SETTLED_TTL_MS = 60_000;
let settledMarketsFn: (series: string, sinceMs: number) => Promise<KalshiSettledMarket[]> = getSettledMarkets;
const settledCache = new Map<string, { at: number; rows: KalshiSettledMarket[] }>();
async function pickMarkets(now = new Date()): Promise<PickMarket[]> {
  if (!listGameMarketsFn) return [];
  const open = (await listGameMarketsFn()).map(
    (m): PickMarket => ({ ticker: m.ticker, league: m.league, sideName: m.sideName, title: m.title, startIso: m.startIso ?? m.closeTimeIso, settled: false }),
  );
  const seen = new Set(open.map((m) => m.ticker));
  const settled: PickMarket[] = [];
  for (const { league, series } of PICK_SERIES) {
    const hit = settledCache.get(series);
    let rows = hit && now.getTime() - hit.at < PICKS_SETTLED_TTL_MS ? hit.rows : null;
    if (!rows) {
      try {
        rows = await settledMarketsFn(series, now.getTime() - PICKS_SETTLED_LOOKBACK_MS);
        settledCache.set(series, { at: now.getTime(), rows });
      } catch {
        // a league whose settled list could not be read leaves its picks unknown, never guessed
        rows = hit?.rows ?? [];
      }
    }
    for (const m of rows) if (!seen.has(m.ticker)) settled.push({ ticker: m.ticker, league, sideName: m.subtitle, title: m.title, startIso: null, settled: true, result: m.result });
  }
  return [...open, ...settled];
}
const picksViewFor = async (queries: readonly PickQuery[], now = new Date()): Promise<PicksView> => resolvePicks(queries, await pickMarkets(now), now);
/**
 * The live books an early close is priced from: the protected market's two sides on Kalshi and,
 * on a cross-venue route, the hedge token's book (Polymarket, read from the venue) or the hedge
 * strike's book (ProphetX, read through the aggregator's stream by strike id, the settlement fee
 * folded in as at the lock). The hedge venue unreachable leaves the hedge leg unlocatable and the
 * pricer says so. Replaced by the tests (wireLockEngine).
 */
let closeBooksFn: (p: Pick<ShadowPosition, "ticker" | "route" | "hedgeTokenId" | "hedgeStrikeId" | "hedgeMarketId" | "hedgeOutcomeId" | "hedgeOffsetOutcomeId"> & { eventTimeIso?: string }) => Promise<EarlyCloseBooks> = async (p) => {
  const books: EarlyCloseBooks = { kalshi: await getKalshiBookSides(p.ticker) };
  if (p.route === "polymarket" && p.hedgeTokenId) {
    try {
      books.pmNoBook = await getPmBook(p.hedgeTokenId);
    } catch {
      // the hedge venue unreachable: the pricer records the leg as unlocatable, honestly
    }
  } else if (p.route === "prophetx" && p.hedgeStrikeId && heldSource) {
    const r = await heldSource.bookFor({ venue: "PROPHETX", strikeId: p.hedgeStrikeId }, new Date());
    if (r.book) books.pxNoBook = foldProphetXFee(r.book, prophetxFeeForTicker(p.ticker));
  } else if (p.route === "novig" && p.hedgeMarketId && p.hedgeOutcomeId && p.hedgeOffsetOutcomeId && novigBookClient) {
    try {
      // a leave during the game carries the venue's live fee (charged once the event is live)
      books.nvNoBook = await signedHedgeBook(novigBookClient, p.hedgeMarketId, p.hedgeOffsetOutcomeId, p.hedgeOutcomeId, { gameStartIso: p.eventTimeIso, now: new Date() });
    } catch {
      // the venue unreachable: the pricer records the leg as unlocatable, honestly
    }
  }
  return books;
};
/** The Novig route's own book reads for an early close (the venue's public catalog on the reference or holder-positions host); null when neither host is set. */
const novigBookClient: VenueClient | null = (() => {
  const host = signedHostFromEnv(process.env);
  return host ? new VenueClient({ host }) : null;
})();
/** the engine's pricing-source status (the aggregator's feed, then the venues); wired in main() */
let pricingSourceStatusFn: typeof pricingSourceStatus | null = null;
let referenceCatalogFn: typeof referenceCatalog | null = null;
/**
 * LOCK: a real holder's tap (the browser extension over a venue's page) opens a position at
 * their size and fills the hedge through the same executor. Gated by EVENT_SHADOW_LOCK_KEY
 * (lockGate.ts); unset, the lock routes are 404. Tickers on the live allowlist are reserved
 * for the lock: the scan steps over them so the tap, not the scan, opens them.
 */
const LOCK_KEY = lockKeyFromEnv(process.env);
/**
 * HOLDERS (lockGate.ts): EVENT_SHADOW_HOLDER_KEYS names each person who may lock, `alias:key`.
 * A holder's locks live in their own ledger beside the shared one (`lock-ledger-<alias>.jsonl`),
 * so one market can be locked by several holders while the ticker stays the key inside each file;
 * every read of "the locks" below walks all of them. The alias is on the operator's views and
 * the per-holder cash summary (/api/shadow/holders), never on the public record.
 */
const HOLDER_KEYS = holderKeysFromEnv(process.env, LOCK_KEY);
/**
 * REAL-ONLY HOLDERS (realOnlyHolders.ts): EVENT_SHADOW_REAL_ONLY_HOLDERS names the holders whose
 * lock must have a real hedge behind it. For them a tap where the order would not truly leave is
 * refused and nothing is written; everyone else keeps the paper path. Read once at start.
 */
let REAL_ONLY: RealOnlyHolders = realOnlyHoldersFromEnv(
  process.env,
  HOLDER_KEYS.holders.map((h) => h.holder),
);
/**
 * THE USER TERMS (termsAcceptance.ts): EVENT_SHADOW_TERMS_VERSION and EVENT_SHADOW_TERMS_URL put a
 * version in force. A named holder with no acceptance of it on the record is refused at the quote
 * and at the tap; the shared key and the operator acting for nobody are not asked. Acceptances
 * are lines in their own append-only file beside the lock ledgers. Read once at start.
 */
let TERMS: TermsInForce = termsInForceFromEnv(process.env);
const TERMS_PATH = process.env.EVENT_SHADOW_TERMS_PATH || join(dirname(LOCK_LEDGER_PATH), "terms-acceptances.jsonl");
let termsRefusals = 0;
const LOCK_ROUTES_ON = Boolean(LOCK_KEY) || HOLDER_KEYS.holders.length > 0;
const LOCK_PATHS = new Set(["/api/shadow/terms", "/api/shadow/terms/accept", "/api/shadow/lock", "/api/shadow/quote", "/api/shadow/markets", "/api/shadow/picks", "/api/shadow/positions", "/api/shadow/receipt", "/api/shadow/unwind", "/api/shadow/unwind/quote", "/api/shadow/ext-telemetry", "/api/shadow/member", "/api/shadow/member/connect", "/api/shadow/member/disconnect", "/api/shadow/member/account", "/api/shadow/member/games", "/api/shadow/member/history", "/api/shadow/member/buy", "/api/shadow/member/buy/quote", "/api/shadow/member/cover", "/api/shadow/member/cover/quote", "/api/shadow/member/combo/quote", "/api/shadow/member/combo/buy", "/api/shadow/member/combo/cancel", "/api/shadow/member/rule"]);
/**
 * THE EXTENSION'S SWITCHES, served with the markets list so the service, not the build, decides:
 * EVENT_SHADOW_EXT_MIN_VERSION   the version below which the extension shows "update" and draws nothing
 * EVENT_SHADOW_EXT_MARKS_OFF     venues (comma list: prophetx,kalshi,novig,stx) whose marks are off for now
 */
const EXT_MIN_VERSION = (process.env.EVENT_SHADOW_EXT_MIN_VERSION ?? "").trim() || null;
const EXT_MARKS_OFF = new Set(
  (process.env.EVENT_SHADOW_EXT_MARKS_OFF ?? "")
    .split(",")
    .map((v) => v.trim().toLowerCase())
    .filter(Boolean),
);
let protectCutoffMinutes = 45;
/**
 * IN PLAY on the lock path (crossVenue/lockWindow.ts): a game can be locked in while it is being
 * played. On unless EVENT_X_IN_PLAY is 0; the same switch the engine's window reads, so the
 * quote, the lock, the market list and the extension's words agree. Off, `cutoffMinutes` is the
 * whole rule again.
 */
let lockInPlay = inPlayFromEnv(process.env);
/**
 * The shadow's own scan stays pre-game unless EVENT_SHADOW_SCAN_IN_PLAY=1: its positions are
 * paper, filled at the walked book, and a book walked during a game is where that simulation
 * would flatter the record. In-play locks are a holder's tap, hedged first when the order is real.
 */
const SCAN_IN_PLAY = /^(1|true|yes|on)$/i.test((process.env.EVENT_SHADOW_SCAN_IN_PLAY ?? "").trim());
const extConfig = () => ({ minVersion: EXT_MIN_VERSION, marksOff: [...EXT_MARKS_OFF].sort(), cutoffMinutes: protectCutoffMinutes, inPlay: lockInPlay });
/** anonymous counts the extension posts per page (extTelemetry.ts); in memory, operator-read */
const extTelemetry = new ExtTelemetryStore();
/** keyed `${holder ?? ""}|${ticker}`: two holders may lock one market at once, one holder may not lock it twice */
const lockInFlight = new Set<string>();
const inFlightKey = (holder: string | null, ticker: string) => `${holder ?? ""}|${ticker}`;

/** The ledger a holder's locks are written to: the shared file for the shared key, their own otherwise. */
function lockLedgerPathFor(holder: string | null): string {
  if (!holder) return LOCK_LEDGER_PATH;
  const ext = extname(LOCK_LEDGER_PATH);
  return join(dirname(LOCK_LEDGER_PATH), `${basename(LOCK_LEDGER_PATH, ext)}-${holder}${ext}`);
}

/** The holder an existing ledger path belongs to, or null for the shared one. */
function holderOfLedgerPath(path: string): string | null {
  if (path === LOCK_LEDGER_PATH) return null;
  const ext = extname(LOCK_LEDGER_PATH);
  const stem = basename(LOCK_LEDGER_PATH, ext);
  const m = new RegExp(`^${stem.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}-([a-z0-9][a-z0-9_-]{1,23})${ext.replace(".", "\\.")}$`).exec(basename(path));
  return m ? m[1] : null;
}

/**
 * Every lock ledger: the shared one, one per configured holder, and any holder file already on
 * disk (a holder whose key was removed keeps their history on the record). Archives
 * (`*.archived.jsonl`) never match.
 */
function lockLedgerPaths(): string[] {
  const paths = new Set<string>([LOCK_LEDGER_PATH, ...HOLDER_KEYS.holders.map((h) => lockLedgerPathFor(h.holder))]);
  const dir = dirname(LOCK_LEDGER_PATH);
  if (existsSync(dir)) {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (holderOfLedgerPath(full)) paths.add(full);
    }
  }
  return [...paths];
}

/** Every holder's locks, each with the ledger it lives in and whose it is. */
function allLocks(): Array<{ p: ShadowPosition; path: string; holder: string | null }> {
  return lockLedgerPaths().flatMap((path) => {
    const holder = holderOfLedgerPath(path);
    return loadShadowPositions(path).map((p) => ({ p, path, holder }));
  });
}

/**
 * LEDGER FINGERPRINTS (crossVenue/ledgerFingerprint.ts, ledgerFingerprintKeeper.ts): one SHA-256
 * per closed UTC day of a ledger, chained, recorded once in `<ledger>.fingerprints.jsonl` beside
 * it. The record's are public (/api/shadow/fingerprints, the record page); the lock ledgers' are
 * the operator's, since a ledger is named by its holder. Read-only towards every ledger. Each
 * ledger is hashed from its first byte at start-up, every EVENT_SHADOW_FINGERPRINT_CHECK_MS
 * (one day) and when a day of it closes, and compared with what was published; in between only
 * appended bytes are read, on a one-minute timer and whenever a page or route asks.
 * EVENT_SHADOW_FINGERPRINTS=0 turns the whole thing off: nothing is read or written, the page
 * has no section, the route is a 404.
 */
const FINGERPRINTS_ON = !/^(0|false|no|off)$/i.test((process.env.EVENT_SHADOW_FINGERPRINTS ?? "").trim());
const FINGERPRINT_CHECK_MS = (() => {
  const n = Number(process.env.EVENT_SHADOW_FINGERPRINT_CHECK_MS);
  return Number.isFinite(n) && n >= 60_000 ? n : 86_400_000;
})();
const FINGERPRINT_SYNC_MS = 60_000;
const fingerprintKeepers = new Map<string, LedgerFingerprintKeeper>();
/** a ledger as an alert names it; alerts go to the operator, so a holder's alias may be said */
function ledgerWords(path: string): string {
  if (path === LEDGER_PATH) return "the record's ledger";
  const holder = holderOfLedgerPath(path);
  return holder ? `the lock ledger of ${holder}` : "the shared lock ledger";
}
function fingerprintKeeperFor(path: string): LedgerFingerprintKeeper {
  let keeper = fingerprintKeepers.get(path);
  if (!keeper) {
    const holder = holderOfLedgerPath(path);
    const list = path === LEDGER_PATH ? `${RECORD_URL}/api/shadow/fingerprints` : `a copy of ${RECORD_URL}/api/shadow/fingerprints?ledger=lock${holder ? `&holder=${holder}` : ""} saved with the operator token`;
    keeper = new LedgerFingerprintKeeper(path, {
      onMismatch: (m) =>
        void alerter({
          kind: "ledger_fingerprint_mismatch",
          message:
            `${ledgerWords(path)} no longer hashes to the fingerprint published for ${m.day} (published ${m.published.sha256.slice(0, 12)}, ${m.found ? `the file now gives ${m.found.sha256.slice(0, 12)} for ${m.found.day}` : "the file no longer reaches that day"}). ` +
            `The history up to that day was changed after it was published, or the file is damaged. Nothing was repaired and no new day is published until it matches again. ` +
            `To find a copy that still matches: npx tsx services/api/scripts/eventLedgerFingerprint.ts <backup.jsonl> --expect ${list}`,
        }),
      onRestored: (was) =>
        void alerter({ kind: "ledger_fingerprint_restored", message: `${ledgerWords(path)} hashes to every published fingerprint again. The mismatch at ${was.day}, first seen ${was.at}, stays on the record.` }),
    });
    fingerprintKeepers.set(path, keeper);
  }
  return keeper;
}
/** The record ledger's fingerprints, brought up to the file as it is now; null when switched off. */
function recordFingerprints(full = false): LedgerFingerprintStatus | null {
  return FINGERPRINTS_ON ? fingerprintKeeperFor(LEDGER_PATH).sync({ full }) : null;
}
/** Every lock ledger's fingerprints, the shared ledger under holder null. Operator views only. */
function lockFingerprints(full = false): Array<{ holder: string | null; path: string; status: LedgerFingerprintStatus }> {
  if (!FINGERPRINTS_ON) return [];
  return lockLedgerPaths().map((path) => ({ holder: holderOfLedgerPath(path), path, status: fingerprintKeeperFor(path).sync({ full }) }));
}
/** Every ledger, on the timers: `full` hashes each from its first byte and compares. A fault here never reaches the caller. */
function fingerprintTick(full: boolean): void {
  try {
    recordFingerprints(full);
    lockFingerprints(full);
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error(`[event-shadow] ledger fingerprints: ${String(err instanceof Error ? err.message : err)}`);
  }
}
/**
 * Say a ledger is about to be archived, or have lines moved out of it, before it happens: the
 * chain published so far ends on the record and the file that follows starts a new one. A fault
 * here must not stop the operator's reset; the next check then reports the ledger as changed,
 * which without this line on the record is what it is.
 */
function fingerprintRestart(path: string, reason: string, atIso: string, archivedTo: string): void {
  if (!FINGERPRINTS_ON) return;
  try {
    fingerprintKeeperFor(path).restart(reason, atIso, archivedTo);
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error(`[event-shadow] ledger fingerprints: restart of ${path} not recorded: ${String(err instanceof Error ? err.message : err)}`);
  }
}
/** A ledger's fingerprints as the operator's status page carries them: the state and the latest, not the list. */
function fingerprintSummary(path: string, s: LedgerFingerprintStatus) {
  return {
    ledger: path,
    file: fingerprintKeeperFor(path).recordPath,
    state: s.state,
    ...(s.mismatch ? { mismatch: s.mismatch } : {}),
    ...(s.error ? { error: s.error } : {}),
    chain: s.chain,
    publishedDays: s.days.length,
    latest: s.days[s.days.length - 1] ?? null,
    open: s.open,
    fullCheckAt: s.fullCheckAt,
  };
}

/**
 * One lock by ticker: in a named holder's ledger (`holder` a string), the shared ledger (null), or,
 * with `holder` undefined, wherever it is, provided it is in exactly one place. The operator's
 * routes take `?holder=` and get an `ambiguous` refusal naming the holders when they leave it off
 * and more than one person locked the market.
 */
function findLock(ticker: string, holder: string | null | undefined): { ok: true; lock: ShadowPosition; path: string; holder: string | null } | { ok: false; status: 404 | 409; error: string; message: string; holders?: string[] } {
  if (holder !== undefined) {
    const path = lockLedgerPathFor(holder);
    const lock = loadShadowPositions(path).find((p) => p.ticker === ticker);
    return lock ? { ok: true, lock, path, holder } : { ok: false, status: 404, error: "no_lock", message: `no lock on the record for ${ticker}${holder ? ` by ${holder}` : ""}` };
  }
  // one hit per ledger: the current lock on the market, not the earlier generations behind it
  const hits = allLocks().filter((l) => l.p.ticker === ticker).filter((l, i, all) => all.findIndex((o) => o.path === l.path) === i);
  if (hits.length === 0) return { ok: false, status: 404, error: "no_lock", message: `no lock on the record for ${ticker}` };
  if (hits.length > 1) {
    const holders = hits.map((h) => h.holder ?? "(shared)");
    return { ok: false, status: 409, error: "ambiguous", message: `${ticker} is locked by ${holders.join(", ")}; say which with ?holder=`, holders };
  }
  const [{ p, path, holder: h }] = hits;
  return { ok: true, lock: p, path, holder: h };
}

/** `?holder=` on an operator route: an alias, "" or "shared" for the shared ledger, absent for "wherever it is". */
function holderParam(url: URL): string | null | undefined {
  const raw = url.searchParams.get("holder");
  if (raw === null) return undefined;
  const v = raw.trim().toLowerCase();
  return v === "" || v === "shared" ? null : v;
}
/**
 * HOLDER POSITIONS (crossVenue/venuePositions.ts, crossVenue/venuePlays.ts): with a key for the
 * holder's venue account in the service env, GET /api/shadow/positions confirms what they hold
 * (contracts, cost, game) and which of our markets each maps to, so the client points at a row
 * and never guesses a size. Two venue APIs are spoken, chosen by which credentials are set:
 * VENUE_API_KEY_ID + VENUE_API_PRIVATE_KEY_PEM (signed requests, read-only key) or
 * VENUE_API_ACCESS_KEY + VENUE_API_SECRET_KEY (session login, bearer token). Unset, the route
 * answers configured:false and the client reads the page instead.
 */
export interface HolderPositionsSource {
  kind: "signed" | "bearer";
  holderPositions(protectable: ProtectableMarket[]): Promise<HolderPosition[]>;
}
let venueClient: HolderPositionsSource | null = null;
let venueClientNote: string | null = null;
{
  const signed = venueConfigFromEnv(process.env);
  const bearer = playsConfigFromEnv(process.env);
  if (signed) {
    try {
      // the holder's wallets only: the service's hedge subaccount sits in the same account and is left out
      const c = new VenueClient({ host: signed.host, signer: signerFromPem(signed.keyId, signed.pem), excludeWallets: excludedWalletsFromEnv(process.env) });
      venueClient = { kind: "signed", holderPositions: (p) => holderPositions(c, p) };
    } catch (err) {
      venueClientNote = `venue positions: key unusable (${String(err instanceof Error ? err.message : err)})`;
    }
  } else if (bearer) {
    const c = new PlaysClient(bearer);
    venueClient = { kind: "bearer", holderPositions: (p) => holderPlays(c, p) };
  } else {
    // neither pair complete: name the variables (never the values) so an operator can see which one the
    // dashboard dropped; a partially set signed pair is the usual way this reader is silently off
    const want = ["VENUE_API_HOST", "VENUE_API_KEY_ID", "VENUE_API_PRIVATE_KEY_PEM"] as const;
    const set = want.filter((k) => Boolean(process.env[k]?.trim()));
    const missing = want.filter((k) => !process.env[k]?.trim());
    venueClientNote = set.length ? `venue positions: off; set ${set.join(", ")}; missing ${missing.join(", ")}` : "venue positions: off; no VENUE_API_* or VENUE_API_ACCESS_KEY pair in the env";
  }
}
const STARTED_AT = new Date().toISOString();
/** REFERENCE_BOOK_* in the env: the scanner module reads these books on every sports open; this is only the operator's view of what is on */
const referenceBooks = (() => {
  const r = referenceSourcesFromEnv(process.env);
  return { configured: r.sources.map((s) => s.id), notes: r.notes };
})();
/**
 * The long/short-dialect US exchange (polymarketUs.ts), for the operator's check after the key is
 * added: is it set, did the venue accept it, what cash is there. The books themselves are read by
 * the scanner module as one more reference; nothing here sends an order.
 */
let polyUs: Pick<PolyUsEnvConfig, "client" | "stream" | "note"> = polyUsForProcess();
/** REFERENCE_PRINTS_HOST in the env: yesterday's tape from an exchange with no live book, read on every sports open; the operator's view only */
const referencePrints = (() => {
  const r = referencePrintSourcesFromEnv(process.env);
  return { configured: r.sources.map((s) => s.id), notes: r.notes };
})();
const POSITIONS_TTL_MS = Number(process.env.EVENT_SHADOW_POSITIONS_TTL_MS || 20_000);
let positionsCache: { at: number; positions: HolderPosition[] } | null = null;
/**
 * Read the holder's positions again once the cache is stale. A position whose market the venue
 * failed to describe on this pass (a lookup that timed out or was rate limited) keeps the match
 * the last pass made for it, so a passing fault at the venue does not make a position drop out of
 * our market and back in between two reads.
 */
async function refreshPositions(fresh = false): Promise<HolderPosition[]> {
  if (!venueClient || !listGameMarketsFn) return [];
  if (positionsCache && !fresh && Date.now() - positionsCache.at <= POSITIONS_TTL_MS) return positionsCache.positions;
  const markets = await listGameMarketsFn();
  const read = await venueClient.holderPositions(markets);
  const before = new Map((positionsCache?.positions ?? []).map((p) => [p.id, p]));
  const positions = read.map((p) => {
    const prev = before.get(p.id);
    return !p.ticker && p.reason === "market_lookup_failed" && prev?.ticker ? { ...prev, contracts: p.contracts, entryCents: p.entryCents, costCents: p.costCents, payoutCents: p.payoutCents } : p;
  });
  positionsCache = { at: Date.now(), positions };
  return positions;
}
/**
 * The holder's position on the OTHER club of this market's game, as the venue reports it, when
 * their account is readable and they hold nothing on this market. Null otherwise: no key, a read
 * that failed (the lock then proceeds as it does with no key at all), a position on this side, or
 * none on the game.
 */
/**
 * The service's own hedge, seen from the venue it was bought on. A Novig holder's Portfolio shows
 * the hedge subaccount's positions beside their own, so the other side of an open lock held
 * elsewhere and hedged on Novig appears as a card of theirs; a lock on it would hedge the hedge,
 * and the venue nets the two sides in one account and pays out early. Novig only, for now: on
 * Kalshi and ProphetX the hedges go through the aggregator and never show as the holder's cards.
 * Returns the lock the hedge belongs to, or null.
 */
function ownHedgeOn(ticker: string, venue: SettlementVenue, ledger: string): ShadowPosition | null {
  if (venue !== "novig") return null;
  const stem = ticker.slice(0, ticker.lastIndexOf("-") + 1);
  for (const p of loadShadowPositions(ledger)) {
    if (p.status !== "open" || p.source !== "lock" || p.route === "member_sale" || p.ticker === ticker || !p.ticker.startsWith(stem)) continue;
    const route = p.routing?.chosen ?? null;
    if (route && hedgeVenueOf(route) === venue && (p.holderVenue ?? "kalshi") !== venue) return p;
  }
  return null;
}

async function heldOtherSideOf(ticker: string): Promise<HolderPosition | null> {
  if (!venueClient || !listGameMarketsFn) return null;
  let positions: HolderPosition[];
  try {
    positions = await refreshPositions();
  } catch {
    return null;
  }
  const stem = ticker.slice(0, ticker.lastIndexOf("-") + 1);
  const onGame = positions.filter((p) => p.ticker && p.ticker.startsWith(stem));
  if (onGame.some((p) => p.ticker === ticker)) return null;
  return onGame.find((p) => p.ticker !== ticker) ?? null;
}
/**
 * A ticker armed for live orders is hedged on a venue the executor can send to, never on a route
 * the live rails would refuse (the record would carry a simulated fill). With ONE live venue the
 * route is pinned to it and the quote says what the pin cost against the rest. With more than one
 * (Kalshi and ProphetX through the aggregator's pod, Novig with our own key) nothing is pinned: the routing competes the
 * live venues on price, behind the executable gate, and the holder sees which won and why.
 * Unarmed tickers keep the board's rule.
 */
const tickerIsArmed = (ticker: string): boolean => Boolean(hedgeChoice.live && tickerArmed(hedgeChoice.live, ticker));
const lockRouteFor = (ticker: string): HedgeRoute | undefined => {
  const live = hedgeChoice.live;
  if (!live || !tickerIsArmed(ticker)) return undefined;
  const reachable = live.venues.filter((v) => v === "kalshi" || v === "prophetx" || v === "polymarket" || v === "novig");
  if (reachable.length !== 1) return undefined;
  return reachable[0] === "kalshi" ? "kalshi_self" : reachable[0] === "prophetx" ? "prophetx" : reachable[0] === "novig" ? "novig" : "polymarket";
};
/**
 * Which hedge venues an order can reach for this ticker now (hedgeRouting's executable gate): on
 * paper every one; armed for live orders, only the venues the live executor has a client for.
 */
const executableFor = (ticker: string): Record<HedgeRoute, boolean> =>
  tickerIsArmed(ticker) && hedgeChoice.live
    ? { kalshi_self: hedgeChoice.live.venues.includes("kalshi"), polymarket: hedgeChoice.live.venues.includes("polymarket"), prophetx: hedgeChoice.live.venues.includes("prophetx"), novig: hedgeChoice.live.venues.includes("novig") }
    : { kalshi_self: true, polymarket: true, prophetx: true, novig: true };

/**
 * MEMBER APP (crossVenue/memberApp.ts, crossVenue/memberSale.ts). On the outcome-market exchange
 * (hedgeRouting venue "stx") the member connects their own account through the venue's OAuth and
 * a lock is their own limit sell of part of the position into the venue's bid: the cash lands in
 * their balance, the rest rides to the game. No hedge, no counterparty, no capital or fee of ours;
 * the record carries it as route "member_sale", floor and cap read off the fills. The member is
 * the lock caller (a holder alias from EVENT_SHADOW_HOLDER_KEYS, "shared" for the shared key);
 * the extension never holds a token. In the background the same size is priced on the hedge
 * routes and written beside the sale, nothing sent (memberSale.compared).
 *   GET  /api/shadow/member                       this caller's connection state (never a token)
 *   GET  /api/shadow/member/connect               {url}: the venue's authorize page the browser opens
 *   GET  /api/shadow/member/callback?code&state   the venue's redirect, keyless (the one-time state is the key); an HTML page
 *   POST /api/shadow/member/disconnect            revoke at the venue (best effort) and drop the tokens
 * Env: MEMBER_APP_HOST · MEMBER_APP_CLIENT_ID · MEMBER_APP_CLIENT_SECRET · MEMBER_APP_TOKEN_KEY (32 bytes)
 *      · MEMBER_APP_REDIRECT_URI (default <public url>/api/shadow/member/callback) · MEMBER_APP_TOKENS_PATH
 *      · MEMBER_APP_SCOPES · MEMBER_APP_ORDER_WAIT_MS (default 3000) · MEMBER_APP_COMPARE_WAIT_MS (default 4000; 0 = off)
 *      · MEMBER_APP_VENUE_URL (the venue's own web app, linked from the hosted page's top bar)
 *
 * THE HOSTED PAGE (memberAppHtml.ts), GET /app: the member's own surface, no extension to install.
 * Its session is a cookie this service sets on the first visit (HttpOnly, SameSite=Lax, Secure on
 * https; never the token, never a key). A valid cookie names a holder alias `m-<16 hex>` (a hash
 * of the cookie, so no ledger file carries the secret) and that alias is the member on every
 * route above and on the lock routes, in the member's own lane only: positions read no venue
 * account of ours, quote and lock are the member venue's alone (any other venue is 403), leave
 * early and the receipt see that alias's own ledger. POSTs from the cookie must carry the
 * x-member-app header, which a cross-site form cannot. The venue's redirect sends a cookie
 * member back to /app, not to the one-line page the extension's flow lands on.
 *
 * THE ACCESS CODE (crossVenue/accessGate.ts), MEMBER_APP_ACCESS_CODES: while it is set the hosted
 * page is open by invitation. A browser that has not entered a code gets one page at /app (and at
 * the root of the page's own host): the mark, one field, who to write to. A right code sets a
 * 30-day cookie and the page opens as it always did. Without that cookie the page's session
 * cookie is not issued and does not count on the routes above, so nothing of the member lane
 * answers. The privacy page and the page's files (marks, icons, manifest) stay open, the venue's
 * callback is unchanged (the one-time state it checks is only issued on the routes above), and
 * the extension's keys and the operator are not asked for a code. Unset: no gate.
 *   MEMBER_APP_ACCESS_CODES=name:code, name:code   (a bare code is allowed; 8+ characters, no comma or colon)
 */
const MEMBER_VENUE = "stx" as const;
const MEMBER_CALLBACK_PATH = "/api/shadow/member/callback";
const MEMBER_APP_PATH = "/app";
const MEMBER_COOKIE = "ael_member";
const MEMBER_COOKIE_MAX_AGE_S = 180 * 86_400;
const MEMBER_ALIAS_PREFIX = "m-";
const memberApp = memberAppConfigFromEnv(process.env, { redirectUri: `${RECORD_URL}${MEMBER_CALLBACK_PATH}`, storePath: join(dirname(LOCK_LEDGER_PATH), "member-tokens.json") });
let memberSessions: MemberSessions | null = memberApp.config ? new MemberSessions(memberApp.config) : null;
const MEMBER_APP_VENUE_URL = (process.env.MEMBER_APP_VENUE_URL ?? "").trim().replace(/\/+$/, "") || null;
/**
 * The page's own host, when it has one (a subdomain pointed at this service): there the root is
 * the page, the page's files and the API answer as always, and every other path (the public
 * record, the embed, the operator views) is sent to the record URL, so the venue-neutral public
 * pages are never served under a host named for a venue.
 */
const MEMBER_APP_HOSTNAME = (process.env.MEMBER_APP_HOSTNAME ?? "").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "") || null;
const MEMBER_APP_ORIGIN = MEMBER_APP_HOSTNAME ? `https://${MEMBER_APP_HOSTNAME}` : null;
/** who a member writes to for removal, named on the privacy page; the sentence is left out when unset */
const MEMBER_APP_CONTACT = (process.env.MEMBER_APP_CONTACT ?? "").trim() || null;
/**
 * THE BUY TICKET on the hosted page's Games tab (memberBuy.ts): off unless MEMBER_APP_BUY=1. On,
 * a member buys one side of a game the page can lock, in their own venue account, as one limit
 * order at the price shown; MEMBER_APP_BUY_MAX_USD is the most one order may spend (default $100).
 * Each filled buy is a line in its own file beside the lock ledgers.
 */
let memberBuy: MemberBuySettings = memberBuyFromEnv(process.env);
/**
 * The page says it is a demo (paper money, nothing real) when the venue's host is its demo, or
 * when MEMBER_APP_DEMO says so (memberDemoFromEnv).
 */
let memberDemo = memberDemoFromEnv(process.env, memberApp.config?.host ?? null);
for (const note of memberBuy.notes) console.warn(`[member app] ${note}`);
const MEMBER_BUYS_PATH = process.env.MEMBER_APP_BUYS_PATH || join(dirname(LOCK_LEDGER_PATH), "member-buys.jsonl");
/**
 * The last pick of a combo, with the ticket left open (memberCover.ts): on unless MEMBER_APP_LAST_LEG
 * says off, and only where the buy ticket is on, since what it places is a buy.
 */
let memberLastLeg = memberLastLegFromEnv(process.env);
const memberLastLegOn = (): boolean => memberLastLeg && memberBuy.on;
/**
 * A MEMBER'S RULES (memberRules.ts): stake back and a stop loss, set once on a position and run by
 * this service with the page closed, each as the member's own order in their own venue account.
 * MEMBER_APP_RULES: on a demo venue they are on unless this says off; with real money they are off
 * until it is 1. MEMBER_APP_RULES_TICK_MS (3000) is how often the watched books are read,
 * MEMBER_APP_RULES_HOLD_S (30) how long a stop must stay met before its order goes. The rules and
 * what each did are lines in their own append-only file beside the lock ledgers.
 */
let memberRuleSettings: MemberRuleSettings = memberRulesFromEnv(process.env, memberDemo);
for (const note of memberRuleSettings.notes) if (memberApp.config) console.warn(`[member app] ${note}`);
let memberRulesPath = process.env.MEMBER_APP_RULES_PATH || join(dirname(LOCK_LEDGER_PATH), "member-rules.jsonl");
let memberRuleStoreInst: MemberRuleStore | null = null;
const memberRuleStore = (): MemberRuleStore => (memberRuleStoreInst ??= new MemberRuleStore(memberRulesPath));
const memberRulesOn = (): boolean => memberRuleSettings.on && Boolean(memberSessions);
/** the buys file as last read, read again only when it has grown or changed: the positions read asks on every poll */
let memberBuysRead: { key: string; records: MemberBuyRecord[] } | null = null;
const memberBuysNow = (): MemberBuyRecord[] => {
  try {
    const st = statSync(MEMBER_BUYS_PATH);
    const key = `${st.size}:${st.mtimeMs}`;
    if (memberBuysRead?.key !== key) memberBuysRead = { key, records: loadMemberBuys(MEMBER_BUYS_PATH) };
    return memberBuysRead.records;
  } catch {
    return [];
  }
};
/** The access code on the hosted page: off unless MEMBER_APP_ACCESS_CODES is set. */
const MEMBER_ACCESS = accessGateFromEnv(process.env.MEMBER_APP_ACCESS_CODES, "MEMBER_APP_ACCESS_CODES");
const MEMBER_ACCESS_PATH = `${MEMBER_APP_PATH}/access`;
const memberAccessTally = accessTally(MEMBER_ACCESS);
const memberAccessAttempts = tokenBucketLimiter(8, 60_000);
const memberAccessAttemptsAll = tokenBucketLimiter(120, 60_000);
for (const note of MEMBER_ACCESS.notes) console.warn(`[member app] ${note}`);
const ACCESS_MARK = readMark(join(dirname(fileURLToPath(import.meta.url)), "assets", "atticus-lockup.svg"));
/** where each member's connect began (the page's own host, or "" for the record URL), so the venue's callback sends them back to the same origin, where their cookie is */
const memberConnectOrigin = new Map<string, string>();
const isMemberAppHost = (req: IncomingMessage): boolean => {
  if (!MEMBER_APP_HOSTNAME) return false;
  const fwd = req.headers["x-forwarded-host"];
  const host = (Array.isArray(fwd) ? fwd[0] : fwd)?.split(",")[0].trim() || req.headers.host || "";
  return host.split(":")[0].toLowerCase() === MEMBER_APP_HOSTNAME;
};
const memberAccessDeps = (req: IncomingMessage): AccessDeps => {
  const ownHost = isMemberAppHost(req);
  return {
    gate: MEMBER_ACCESS,
    product: "Lock in",
    action: MEMBER_ACCESS_PATH,
    fallback: ownHost ? "/" : MEMBER_APP_PATH,
    allowedNext: (pathname) => pathname === MEMBER_APP_PATH || pathname === `${MEMBER_APP_PATH}/` || (ownHost && pathname === "/"),
    contact: MEMBER_APP_CONTACT ?? ACCESS_CONTACT_DEFAULT,
    mark: ACCESS_MARK,
    // per caller, and across all callers: the caller's address is read from a header a caller can write
    allowAttempt: (who, nowMs) => memberAccessAttempts.allow(who, nowMs) && memberAccessAttemptsAll.allow("all", nowMs),
    onResult: (r, nowMs) => {
      memberAccessTally.record(r, nowMs);
      console.log(r.ok ? `[member app] access code "${r.name}" accepted` : `[member app] access code refused (${r.why === "wait" ? "too many attempts" : "no match"})`);
    },
  };
};
/** the page's files under /app/: the marks, the icons, the manifest (so the page can live on a home screen) */
const MEMBER_APP_FILES: Record<string, { type: string; body: Buffer }> = {
  "stx.png": { type: "image/png", body: STX_LOGO_PNG },
  "bird.png": { type: "image/png", body: ATTICUS_BIRD_PNG },
  "atticus.png": { type: "image/png", body: ATTICUS_WORDMARK_PNG },
  "icon-180.png": { type: "image/png", body: ICON_180_PNG },
  "icon-192.png": { type: "image/png", body: ICON_192_PNG },
  "icon-512.png": { type: "image/png", body: ICON_512_PNG },
  "manifest.webmanifest": {
    type: "application/manifest+json",
    body: Buffer.from(
      JSON.stringify({
        name: `Lock in · ${VENUE_NAMES[MEMBER_VENUE]}`,
        short_name: "Lock in",
        start_url: `${MEMBER_APP_PATH}?source=home`,
        scope: `${MEMBER_APP_PATH}`,
        display: "standalone",
        background_color: "#010101",
        theme_color: "#010101",
        icons: [
          { src: `${MEMBER_APP_PATH}/icon-192.png`, sizes: "192x192", type: "image/png" },
          { src: `${MEMBER_APP_PATH}/icon-512.png`, sizes: "512x512", type: "image/png", purpose: "any maskable" },
        ],
      }),
      "utf8",
    ),
  },
};

/** The cookie's value, when the request carries one of the right shape; nothing is trusted beyond its shape. */
function memberCookieValue(req: IncomingMessage): string | null {
  const raw = req.headers.cookie;
  if (!raw) return null;
  for (const part of raw.split(";")) {
    const [k, ...rest] = part.trim().split("=");
    if (k !== MEMBER_COOKIE) continue;
    const v = rest.join("=").trim();
    return /^[A-Za-z0-9_-]{43}$/.test(v) ? v : null;
  }
  return null;
}
/** The holder alias a cookie stands for: a hash of it, so the alias may sit in a file name and a log line. */
const memberAliasOf = (cookie: string): string => `${MEMBER_ALIAS_PREFIX}${createHash("sha256").update(cookie, "ascii").digest("hex").slice(0, 16)}`;
const isMemberAlias = (holder: string | null): boolean => Boolean(holder && holder.startsWith(MEMBER_ALIAS_PREFIX));
/** The cookie member on this request, when the member app is on and the cookie is sound; null otherwise. */
function memberCookieHolder(req: IncomingMessage): string | null {
  if (!memberSessions) return null;
  const v = memberCookieValue(req);
  return v ? memberAliasOf(v) : null;
}
function memberCookieHeader(value: string): string {
  const secure = RECORD_URL.startsWith("https://") ? "; Secure" : "";
  return `${MEMBER_COOKIE}=${value}; Path=/; Max-Age=${MEMBER_COOKIE_MAX_AGE_S}; HttpOnly; SameSite=Lax${secure}`;
}
const positiveMs = (raw: string | undefined, dflt: number): number => {
  const n = Number(raw);
  return raw !== undefined && raw.trim() !== "" && Number.isFinite(n) && n >= 0 ? n : dflt;
};
/** how long a member's order may rest on the venue before the rest is cancelled; the tests shorten it */
let memberOrderOpts: ExecuteOptions = { waitMs: positiveMs(process.env.MEMBER_APP_ORDER_WAIT_MS, 3000) };
const MEMBER_COMPARE_WAIT_MS = positiveMs(process.env.MEMBER_APP_COMPARE_WAIT_MS, 4000);
/**
 * In play, on unless MEMBER_APP_IN_PLAY=0: a member may lock while the game is on, and the pre-game
 * cutoff does not apply (the sale is their own limit sell into the venue's bids; no one here carries
 * the game's risk, so there is nothing to cut off). The venue holds an in-play order for the market's
 * delay before it can match, so the order rests at least that long past the usual wait. Off: pre-game only.
 */
let memberInPlay = !/^(0|false|no|off)$/i.test(process.env.MEMBER_APP_IN_PLAY ?? "");
/**
 * Combos: a member's combination (parlay) ticket has no book. Its price comes from the venue's
 * combo negotiation, on the venue's socket, as the member (memberCombo.ts): the venue's firms
 * answer a cash out request with an amount for the ticket, the lock accepts it, and the venue
 * places the member's order. So a held combo is locked for cash for as long as the ticket is live:
 * no leg missed and at least one still to play. A leg already won does not stop it (the venue has
 * said a holder may still ask after a leg is decided; whether a firm answers is the firm's). No
 * leave early on a combo: there is nothing to buy it back from. The same negotiation builds a new combo on the Games tab (the
 * member picks the legs and a stake, the firms answer what it pays), with the buy ticket on.
 *
 * This is the default wherever the venue runs combos (MEMBER_APP_COMBO_RFQ unset, or =auto): the
 * service finds out for itself. When a member holds a live combo (or opens Games with the buy
 * ticket on) it joins the venue's combo topic for them, in the background; nothing is asked of
 * any firm. A join that is accepted turns combos on for everyone; "unmatched topic" (this
 * exchange has no combos) leaves them as they always were, riding to settlement, and it asks
 * again half an hour later; anything else (an outage, a refused token) leaves them off and asks
 * again in five minutes. =1 forces it on without asking; =0 forces it off.
 *
 * THE WHOLE TICKET. The venue's cash out request has no size: it is for everything the member
 * holds, less what their own resting orders already offer. So the lock on a combo is the whole
 * ticket for cash. The venue has confirmed both halves (Nov 21 2026): cash out is for the full
 * amount only, and no order may rest on a combo market, where every trade comes through the
 * negotiation. A lock on part of a ticket was once built behind a switch by resting an order of
 * the member's for the part to keep; the venue does not allow that, and it has been taken out.
 */
type ComboRfqMode = "off" | "on" | "auto";
export const comboRfqModeOf = (v: string | undefined): ComboRfqMode => (/^(1|true|yes|on)$/i.test((v ?? "").trim()) ? "on" : /^(0|false|no|off)$/i.test((v ?? "").trim()) ? "off" : "auto");
let memberComboRfq: ComboRfqMode = comboRfqModeOf(process.env.MEMBER_APP_COMBO_RFQ);
/**
 * The most picks a combo built on the Games tab may have (MEMBER_APP_COMBO_MAX_LEGS, a whole number
 * from 2 to 20; 5 unless set). The venue takes 5 today and has said that is going to 20: the
 * setting is raised when the venue says its own limit has moved. Set above the venue's limit, the
 * venue refuses the request and the member is told it is not taking that many yet.
 */
let memberComboMaxLegs = comboMaxLegsOf(process.env.MEMBER_APP_COMBO_MAX_LEGS);
/** "2 to 5", or the one number when the setting is the minimum */
const comboLegsWords = (): string => (memberComboMaxLegs > COMBO_MIN_LEGS ? `${COMBO_MIN_LEGS} to ${memberComboMaxLegs}` : String(COMBO_MIN_LEGS));
/** auto: what the venue's combo topic has answered so far, and when it was last asked */
let comboRfqPath: { state: "unknown" | "available" | "unavailable"; checkedAtMs: number; why: string | null } = { state: "unknown", checkedAtMs: 0, why: null };
let comboRfqProbing: Promise<void> | null = null;
const COMBO_RFQ_RECHECK_MS = { unavailable: 30 * 60_000, unknown: 5 * 60_000 };
/** how long the Games list holds for the venue's answer on whether it runs combos, the first time it is asked */
const COMBO_PROBE_WAIT_MS = 1500;
/** whether combos go through the venue right now: forced on, or auto with the topic proven */
const comboRfqLive = (): boolean => memberComboRfq === "on" || (memberComboRfq === "auto" && comboRfqPath.state === "available");
const noteComboRfqPath = (state: "unknown" | "available" | "unavailable", why: string | null = null): void => {
  // a passing error does not take back a topic that has answered; only the venue's own "no combos here" does
  if (state === "unknown" && comboRfqPath.state === "available") return;
  comboRfqPath = { state, checkedAtMs: Date.now(), why: why ? why.slice(0, 160) : null };
};
/**
 * How long a combo read waits on the venue's firms: a quote for the page (it asks again every few
 * seconds while the row is open), the tap, the first answer on a new combo, and a rule's read of
 * a ticket (the request stays open, so the next read has an answer that came late). The venue
 * pushes nothing in a request's first half second.
 */
let comboWaits = { quoteMs: 2500, tapMs: 4000, buyMs: 1500, ruleMs: 1500 };
/** the member venue's combo negotiation: one socket per member, opened on first use (memberCombo.ts) */
let comboDeskInst: ComboDesk | null = null;
const comboDesk = (): ComboDesk => {
  if (!comboDeskInst) comboDeskInst = new ComboDesk(memberSessions!);
  return comboDeskInst;
};
const closeComboDesk = (): void => {
  comboDeskInst?.close();
  comboDeskInst = null;
};
const LIVE_EVENT_WORDS = /in_progress|in_play|in-play|live|started|underway/;
const OVER_WORDS = /closed|resulted|settled|cancel|void|completed|final/;
/** the game is on at the venue's own word, or on the clock when the venue gives none */
const marketLive = (m: RawOutcomeMarket, startMs: number, nowMs: number): boolean => {
  const ev = String(m.event_status ?? "").toLowerCase();
  if (LIVE_EVENT_WORDS.test(ev)) return true;
  if (OVER_WORDS.test(ev)) return false;
  return Number.isFinite(startMs) && startMs <= nowMs;
};
const inPlayDelaySecOf = (m: RawOutcomeMarket): number => Math.max(0, Number(m.in_play_delay_sec) || 0);
/** the order's rest when the game is on: the venue's delay on top of the usual wait, so the order outlives the hold */
const memberOrderOptsFor = (live: boolean, delaySec: number): ExecuteOptions => (live && delaySec > 0 ? { ...memberOrderOpts, waitMs: (memberOrderOpts.waitMs ?? 3000) + delaySec * 1000 } : memberOrderOpts);
const memberPositionsCache = new Map<string, { at: number; positions: MemberHolderPosition[] }>();

/** where a combination's picks were placed, kept beside the token store so a played leg still reads its result after a restart */
let comboLegMemoryInst: ComboLegMemory | null = null;
const comboLegMemory = (): ComboLegMemory => {
  if (!comboLegMemoryInst) comboLegMemoryInst = new ComboLegMemory(memberSessions ? join(dirname(memberSessions.cfg.storePath), "member-combo-legs.json") : null);
  return comboLegMemoryInst;
};

/** The member's positions on our markets, read again once the cache is stale (the same keep-last-match rule as refreshPositions). */
async function refreshMemberPositions(member: string, fresh = false): Promise<MemberHolderPosition[]> {
  if (!memberSessions || !listGameMarketsFn) return [];
  const hit = memberPositionsCache.get(member);
  if (hit && !fresh && Date.now() - hit.at <= POSITIONS_TTL_MS) return hit.positions;
  const markets = await listGameMarketsFn();
  // a combination's legs are placed on the venue's own listings: every league this service lists games for, under the venue's
  // code for it (the configured map only names the codes that differ from ours), read only when a ticket has a pick to place
  const listings = async (): Promise<RawOutcomeMarket[]> => {
    const codes = memberSessions!.cfg.competitionCodes;
    const wanted = new Set<string>([...Object.values(codes), ...markets.map((r) => r.league).filter((l): l is string => Boolean(l)).map((l) => outcomeCompetitionCode(l, codes))].map((c) => c.toUpperCase()));
    const out: RawOutcomeMarket[] = [];
    for (const code of wanted) {
      // a competition the venue would not list a moment ago is not asked for again on every read
      if ((memberCatalogMiss.get(code) ?? 0) > Date.now()) continue;
      try {
        out.push(...(await memberCompetitionMarkets(member, code)));
      } catch {
        // a competition that would not list leaves its legs as words
        memberCatalogMiss.set(code, Date.now() + MEMBER_CATALOG_TTL_MS);
      }
    }
    return out;
  };
  const read = await memberHolderPositions(memberSessions.client(member), markets, memberSessions.cfg.competitionCodes, listings, comboLegMemory());
  const before = new Map((hit?.positions ?? []).map((p) => [p.id, p]));
  const positions = read.map((p) => {
    const prev = before.get(p.id);
    return !p.ticker && p.reason === "market_lookup_failed" && prev?.ticker ? { ...prev, contracts: p.contracts, entryCents: p.entryCents, costCents: p.costCents, payoutCents: p.payoutCents } : p;
  });
  memberPositionsCache.set(member, { at: Date.now(), positions });
  reconcileMemberRules(member, positions);
  return positions;
}

/** This caller's member connection as the client sees it: on or off and why, never a token. Null when the member app is not configured. */
function memberView(member: string) {
  if (!memberSessions) return null;
  return { venue: MEMBER_VENUE, venueName: VENUE_NAMES[MEMBER_VENUE], configured: true, ...memberSessions.state(member) };
}

/** the balance is read again after this long; a lock or a buy-back reads it fresh */
const MEMBER_BALANCE_TTL_MS = 10_000;
const memberBalanceCache = new Map<string, { at: number; balance: MemberBalance | null; scope: boolean }>();
const memberProfileChecked = new Set<string>();

/**
 * The member's account as the page's top line shows it: the handle and avatar the venue shows
 * them under, and the balance the sale lands in. A grant without balance.read (connected before
 * the scope was asked) says so, so the page can offer the reconnect; nothing else fails on it.
 */
async function memberAccount(member: string, fresh: boolean): Promise<{ profile: { handle: string | null; avatarUrl: string | null }; balance: MemberBalance | null; balanceScope: boolean }> {
  const st = memberSessions!.state(member);
  const profile = st.connected ? { handle: st.handle, avatarUrl: st.avatarUrl } : { handle: null, avatarUrl: null };
  if (st.connected && !st.handle && !memberProfileChecked.has(member)) {
    // a handle set after the connect, or a connect whose profile read missed: once per process
    memberProfileChecked.add(member);
    try {
      await memberSessions!.refreshProfile(member);
      const again = memberSessions!.state(member);
      if (again.connected) Object.assign(profile, { handle: again.handle, avatarUrl: again.avatarUrl });
    } catch {
      // the ids stay as they were
    }
  }
  const hit = memberBalanceCache.get(member);
  if (hit && !fresh && Date.now() - hit.at <= MEMBER_BALANCE_TTL_MS) return { profile, balance: hit.balance, balanceScope: hit.scope };
  let balance: MemberBalance | null = null;
  let scope = true;
  try {
    balance = await memberSessions!.client(member).balance();
  } catch (err) {
    if (err instanceof MemberApiError && err.code === "insufficient_scope") scope = false;
    else throw err;
  }
  memberBalanceCache.set(member, { at: Date.now(), balance, scope });
  return { profile, balance, balanceScope: scope };
}

/** the venue's competition listing, shared by every member (it is the public catalogue), kept 45 s */
const memberCatalogCache = new Map<string, { at: number; markets: RawOutcomeMarket[] }>();
const MEMBER_CATALOG_TTL_MS = 45_000;
/** competitions the venue would not list when a ticket's picks were being placed, and until when each is left alone */
const memberCatalogMiss = new Map<string, number>();
/** what the listing endpoint's books look like, per competition, for the operator: does the list carry depth at all, and one market's top of book as the wire gave it */
const memberCatalogSample = new Map<string, Record<string, unknown>>();
async function memberCompetitionMarkets(member: string, competition: string): Promise<RawOutcomeMarket[]> {
  const key = competition.toUpperCase();
  const hit = memberCatalogCache.get(key);
  if (hit && Date.now() - hit.at <= MEMBER_CATALOG_TTL_MS) return hit.markets;
  const markets = await memberSessions!.client(member).listCompetitionMarkets(key);
  memberCatalogCache.set(key, { at: Date.now(), markets });
  const winners = markets.filter((m) => winnerClubOf(m));
  const withBids = winners.filter((m) => (m.bids ?? []).length > 0);
  const bestBids = withBids.map((m) => bidLevels(m)[0]?.priceMicro ?? 0);
  const one = withBids[0] ?? winners[0] ?? null;
  memberCatalogSample.set(key, {
    readAt: new Date().toISOString(),
    markets: markets.length,
    winners: winners.length,
    winnersWithBids: withBids.length,
    distinctBestBids: new Set(bestBids).size,
    ...(one ? { sample: { marketId: one.market_id, status: one.status ?? null, trading: one.trading ?? null, price: one.price ?? null, lastTradedPrice: one.last_traded_price ?? null, bids: (one.bids ?? []).slice(0, 3), offers: (one.offers ?? []).slice(0, 3) } } : {}),
  });
  return markets;
}

/**
 * A game the Games tab lists, so one a member can buy here (a game a lock can no longer be placed
 * on is not one to buy for protection). Pre-game only (MEMBER_APP_IN_PLAY=0): still outside the
 * cutoff. In play: the lock has no cutoff, so the list has none either. A game stays through its
 * last 45 minutes and while it is on, for the in-play window after the start
 * (EVENT_X_IN_PLAY_HOURS, default 4), whether or not the hedged lock path is in play too. A game
 * whose odds are out of range (all but decided) is not listed either way.
 */
function memberListable(m: Awaited<ReturnType<typeof listGameMarkets>>[number], nowMs: number): boolean {
  const startMs = m.startIso ? Date.parse(m.startIso) : NaN;
  if (!Number.isFinite(startMs)) return false;
  if (!memberInPlay) return m.protectable && startMs - protectCutoffMinutes * 60_000 > nowMs;
  if (m.protectable) return true;
  return (m.notProtectable === "too_close" || m.notProtectable === "in_progress") && nowMs - startMs <= inPlayMaxMsFromEnv(process.env);
}

/**
 * Our markets a member can buy or build a combo from (memberListable), each placed on the venue's
 * own listing where the venue lists it too. What the Games tab shows and the only markets the buy
 * ticket will buy.
 */
async function memberListedMarkets(member: string) {
  const nowMs = Date.now();
  const rows = (await listGameMarketsFn!()).filter((m) => memberListable(m, nowMs));
  const codes = memberSessions!.cfg.competitionCodes;
  const leagues = [...new Set(rows.map((r) => r.league))];
  const byTicker = new Map<string, { market: RawOutcomeMarket; league: string }>();
  for (const league of leagues) {
    const code = outcomeCompetitionCode(league, codes);
    let markets: RawOutcomeMarket[];
    try {
      markets = await memberCompetitionMarkets(member, code);
    } catch {
      continue;
    }
    const protectable = rows.filter((r) => r.league === league).map((r) => ({ ticker: r.ticker, league: r.league, dateIso: r.dateIso, sideName: r.sideName, title: r.title }));
    for (const m of markets) {
      if (!winnerClubOf(m)) continue;
      const matched = matchMemberMarket(m, leagueOfCompetition(m.competition, codes) ?? league, protectable);
      if (matched.ticker && !byTicker.has(matched.ticker)) byTicker.set(matched.ticker, { market: m, league });
    }
  }
  return { rows, leagues, byTicker };
}

/**
 * THE GAMES A MEMBER COULD PROTECT: every protectable market of ours that the venue lists too,
 * with the venue's own market and event (the page links the member to the event on the venue to
 * buy, or, with the buy ticket on, buys it for them at their tap: memberBuyPriced), the best bid
 * there now, the best offer, and what a Max floor lock
 * would keep of it per contract. Grouped by game on the page. Only leagues the venue has a
 * competition code for are read. A game that is on says so, with the venue's hold on an order
 * placed during it; one the venue says is over is left out.
 */
async function memberGames(member: string, held: Set<string>): Promise<{ games: Array<Record<string, unknown>>; leagues: string[]; readAt: string }> {
  const { rows, leagues, byTicker } = await memberListedMarkets(member);
  const nowMs = Date.now();
  const games = rows
    .map((r) => {
      const hit = byTicker.get(r.ticker);
      if (!hit) return null;
      const m = hit.market;
      if (OVER_WORDS.test(`${m.status ?? ""} ${m.event_status ?? ""}`.toLowerCase())) return null;
      const live = memberInPlay && marketLive(m, Date.parse(r.startIso as string), nowMs);
      const maxPriceMicro = maxPriceMicroOf(m);
      const bids = bidLevels(m);
      // per $1 of payout; a fraction of a cent is dropped, so the bid shown is never above the bid there. The last trade is a mark: to the nearest.
      const bestBidCents = bids[0] ? centsPerDollarOf(bids[0].priceMicro, maxPriceMicro, "down") : null;
      // what a buy pays first, per $1 of payout, up: never under the offer there
      const asks = askLevels(m);
      const bestAskCents = asks[0] ? centsPerDollarOf(asks[0].priceMicro, maxPriceMicro, "up") : null;
      const lastMicro = decimalUnits(m.last_traded_price ?? m.price, 6, "nearest");
      const lastCents = lastMicro !== null && lastMicro > 0 ? centsPerDollarOf(lastMicro, maxPriceMicro, "nearest") : null;
      const eventId = m.event_id ?? m.grouping_id?.split(":")[0] ?? null;
      const club = winnerClubOf(m);
      return {
        ticker: r.ticker,
        league: r.league,
        // the club as the venue names it, so the row reads as the portfolio does
        side: club?.name ?? r.sideName,
        opponent: club?.opponent ?? null,
        home: club ? club.side === "home" : null,
        event: (m.event_title ?? "").trim() || r.title,
        startIso: r.startIso,
        untilIso: r.protectableUntilIso,
        markCents: r.markCents,
        held: held.has(r.ticker),
        ...(live ? { live: true, inPlayDelaySec: inPlayDelaySecOf(m) } : {}),
        venue: {
          marketId: m.market_id,
          eventId,
          url: MEMBER_APP_VENUE_URL && eventId ? `${MEMBER_APP_VENUE_URL}/events/${encodeURIComponent(eventId)}` : null,
          trading: m.trading !== false,
          bestBidCents,
          bestAskCents,
          lastCents,
          // a Max floor lock sells 80% into the bid: what each contract keeps on a loss
          floorFromCents: bestBidCents === null ? null : divInt(bestBidCents * 80, 100, "down"),
        },
      };
    })
    .filter((g): g is NonNullable<typeof g> => g !== null)
    .sort((a, b) => Date.parse(a.startIso as string) - Date.parse(b.startIso as string) || String(a.event).localeCompare(String(b.event)));
  return { games, leagues, readAt: new Date().toISOString() };
}

/** A member API failure as a lock refusal: what the venue said, what the member can do. Nothing is written on any of these. */
function memberRefusal(err: unknown): { status: number; body: Record<string, unknown> } {
  if (err instanceof MemberApiError) {
    switch (err.code) {
      case "not_connected":
        return { status: 409, body: { ok: false, error: "member_not_connected", code: "member_not_connected", message: `Connect your ${VENUE_NAMES[MEMBER_VENUE]} account first.` } };
      case "insufficient_scope":
        return { status: 409, body: { ok: false, error: "member_scope", code: "member_scope", message: `Your ${VENUE_NAMES[MEMBER_VENUE]} connection does not allow ${err.scope === "orders.write" ? "orders" : err.scope ?? "this"}; reconnect and allow it.`, scope: err.scope ?? null } };
      case "terms_required":
        return { status: 409, body: { ok: false, error: "member_terms", code: "member_terms", message: `${VENUE_NAMES[MEMBER_VENUE]} needs you to accept its terms first.`, termsUrl: err.termsUrl ?? null } };
      case "ip_not_allowed":
        return { status: 409, body: { ok: false, error: "member_ip", code: "member_ip", message: `${VENUE_NAMES[MEMBER_VENUE]} refused the order from this service's address; the operator has to allowlist it.` } };
      case "unauthorized":
        return { status: 409, body: { ok: false, error: "member_not_connected", code: "member_not_connected", message: `Your ${VENUE_NAMES[MEMBER_VENUE]} connection lapsed; connect it again.` } };
      default:
        return { status: 502, body: { ok: false, error: "venue_refused", code: "venue_refused", message: `${VENUE_NAMES[MEMBER_VENUE]} refused: ${err.message}` } };
    }
  }
  return { status: 502, body: { ok: false, error: "venue_unreachable", code: "venue_unreachable", message: `${VENUE_NAMES[MEMBER_VENUE]} could not be reached: ${String(err instanceof Error ? err.message : err)}` } };
}

/** What the member's lock is priced from: their position, the venue's market and book, our game row, the three tiers. */
interface MemberPriced {
  member: string;
  pos: MemberHolderPosition;
  market: RawOutcomeMarket;
  /** what one venue contract pays, micro-dollars (1_000_000 = $1) */
  maxPriceMicro: number;
  /** the holder's size in our $1 contracts, and in the venue's own contracts */
  contracts: number;
  venueContracts: number;
  entryCents: number;
  game: { league: string; sideName: string; eventTitle: string; eventTimeIso: string; markCents: number };
  tiers: Record<ProtectionTier, SaleTierQuote | null>;
  bestBidCents: number | null;
  bidDepth: number;
  /** the game is on (only with MEMBER_APP_IN_PLAY); the venue's hold on an in-play order, seconds */
  live: boolean;
  inPlayDelaySec: number;
  /**
   * a combination ticket (MEMBER_APP_COMBO_RFQ): the member's open cash out request at the venue and the best amount standing on it, and the legs the
   * ticket carries. The lock is the whole ticket, the one shape the venue's cash out has.
   */
  combo?: { request: ComboRequest; best: ComboBest; legs: number };
}

type MemberPricedResult = { ok: true; priced: MemberPriced } | { ok: false; status: number; body: Record<string, unknown> };

/**
 * Price a member's lock on one market: refuse before the book is read when the account is not
 * connected, holds nothing on the market (or holds the other club), holds less than asked, the
 * game is over or paused, or (in-play off) the game has started or is inside the pre-game cutoff;
 * then the three tiers from the venue's bids as they stand. A combination ticket (its synthetic
 * ticker) is priced from the venue's cash out answer instead (memberComboPriced); `combo` says
 * whether this read may open a request at the venue and how long it waits on an answer.
 */
async function memberPriced(member: string, ticker: string, contracts: number, entryCents: number | undefined, fresh: boolean, combo: { ask: boolean; waitMs: number } = { ask: false, waitMs: comboWaits.quoteMs }): Promise<MemberPricedResult> {
  if (!memberSessions) return { ok: false, status: 404, body: { ok: false, error: "member_app_off", code: "member_app_off", message: "The member app is not configured on this service." } };
  if (!memberSessions.state(member).connected) return { ok: false, status: 409, body: { ok: false, error: "member_not_connected", code: "member_not_connected", message: `Connect your ${VENUE_NAMES[MEMBER_VENUE]} account first.` } };
  let positions: MemberHolderPosition[];
  try {
    positions = await refreshMemberPositions(member, fresh);
  } catch (err) {
    return { ok: false, ...memberRefusal(err) };
  }
  if (isComboTicker(ticker)) return memberComboPriced(member, ticker, contracts, entryCents, positions, combo);
  const stem = ticker.slice(0, ticker.lastIndexOf("-") + 1);
  const pos = positions.find((p) => p.ticker === ticker);
  if (!pos) {
    const other = positions.find((p) => p.ticker && p.ticker.startsWith(stem));
    if (other) return { ok: false, status: 409, body: { ok: false, error: "wrong_side", code: "wrong_side", message: `Your pick on this game is ${other.side || "the other side"}; lock it in from that card.`, heldTicker: other.ticker } };
    return { ok: false, status: 409, body: { ok: false, error: "not_held", code: "not_held", message: `Your ${VENUE_NAMES[MEMBER_VENUE]} account holds nothing on this market.` } };
  }
  if (contractHundredths(contracts) > contractHundredths(pos.contracts)) return { ok: false, status: 409, body: { ok: false, error: "size", code: "size", message: `You hold ${pos.contracts} on this market; the lock can cover up to that.`, held: pos.contracts } };
  let market = pos.market;
  if (!market) {
    try {
      market = (await memberSessions.client(member).markets([pos.marketId]))[0] ?? null;
    } catch (err) {
      return { ok: false, ...memberRefusal(err) };
    }
    if (!market) return { ok: false, status: 502, body: { ok: false, error: "venue_refused", code: "venue_refused", message: `${VENUE_NAMES[MEMBER_VENUE]} did not describe the market.` } };
  }
  const row = (await listGameMarketsFn!()).find((m) => m.ticker === ticker);
  const eventTimeIso = row?.startIso ?? pos.startsIso ?? null;
  if (!row || !eventTimeIso || !row.league) return { ok: false, status: 200, body: { ok: false, code: "not_offered", message: "Lock in isn't offered on this market." } };
  const startMs = Date.parse(eventTimeIso);
  const now = Date.now();
  const VN = VENUE_NAMES[MEMBER_VENUE];
  const statusWords = `${market.status ?? ""} ${market.event_status ?? ""}`.toLowerCase();
  if (!Number.isFinite(startMs) || OVER_WORDS.test(statusWords)) return { ok: false, status: 200, body: { ok: false, code: "market_not_active", message: `This game is over; ${VN} is settling it.` } };
  const live = memberInPlay && marketLive(market, startMs, now);
  if (!memberInPlay) {
    if (startMs <= now) return { ok: false, status: 200, body: { ok: false, code: "market_not_active", message: "This game has started; the lock is pre-game only." } };
    if (startMs - now < protectCutoffMinutes * 60_000) return { ok: false, status: 200, body: { ok: false, code: "market_too_close_to_start", message: `This one starts too soon to lock in (locks close ${protectCutoffMinutes} minutes before the start).`, untilIso: new Date(startMs - protectCutoffMinutes * 60_000).toISOString() } };
  }
  // the venue pauses a market for a moment at a score or a review: nothing matches until it resumes
  if (market.trading === false || /suspend/.test(statusWords)) return { ok: false, status: 200, body: { ok: false, code: "market_suspended", message: `${VN} has paused this market for the moment; try again in a few seconds.` } };
  const maxPriceMicro = maxPriceMicroOf(market);
  const venueContracts = venueContractsOf(contracts, maxPriceMicro);
  const bids = bidLevels(market);
  const tiers = quoteSaleTiers({ positionContracts: venueContracts, maxPriceMicro, bids });
  if (!tiers.wide && !tiers.balanced && !tiers.tight) return { ok: false, status: 200, body: { ok: false, code: "no_bids", message: `${VENUE_NAMES[MEMBER_VENUE]} shows no bids on this market right now; there is nothing to lock at.` } };
  return {
    ok: true,
    priced: {
      member,
      pos,
      market,
      maxPriceMicro,
      contracts,
      venueContracts,
      entryCents: entryCents ?? pos.entryCents,
      // the game's name as the venue gives it (Away at Home); our market's title otherwise
      game: { league: row.league, sideName: row.sideName, eventTitle: pos.event || row.title, eventTimeIso, markCents: row.markCents },
      tiers,
      bestBidCents: bids[0] ? centsPerDollarOf(bids[0].priceMicro, maxPriceMicro, "down") : null,
      bidDepth: divInt(bids.reduce((s, l) => s + l.quantityMilli, 0), MILLI_PER_CONTRACT, "down"),
      live,
      inPlayDelaySec: live ? inPlayDelaySecOf(market) : 0,
    },
  };
}

/** A combination ticket still live: no leg missed, not every leg in. */
const comboTicketLive = (p: MemberHolderPosition): boolean => {
  if (p.reason !== "parlay") return false;
  const legs = p.legs ?? [];
  if (legs.some((l) => l.state === "lost")) return false;
  return !(legs.length > 0 && legs.every((l) => l.state === "won" || l.state === "void"));
};

/** A member's combination ticket is a row the page prices only while combos go through the venue (comboRfqLive) and the ticket is still live. */
const comboLockable = (p: MemberHolderPosition): boolean => comboRfqLive() && comboTicketLive(p);

/** a pick's game is on: by the venue's word, or by the clock when the venue has not said */
const legStarted = (l: MemberParlayLeg): boolean => l.state === "live" || (l.startsIso !== null && Date.parse(l.startsIso) <= Date.now());
/** The pick a ticket may be kept open on (memberCover.ts): one left, the rest in, and once its game is on only where locks are taken in play. */
const coverableLeg = (p: MemberHolderPosition): MemberParlayLeg | null => {
  if (!memberLastLegOn() || !comboTicketLive(p)) return null;
  const c = lastLegOf(p.legs);
  // a pick with no club and opponent under it is not a game winner: there is no other team to buy
  return c.ok && c.leg.opponent && (!legStarted(c.leg) || memberInPlay) ? c.leg : null;
};

/**
 * Auto: find out whether the venue runs combos, by joining the combo topic as this member. One
 * join at a time, in the background of a read, no more often than the recheck windows. Nothing is
 * asked of any firm: the join itself is the answer.
 */
function probeComboRfq(member: string): Promise<void> {
  if (memberComboRfq !== "auto" || comboRfqPath.state === "available" || !memberSessions) return Promise.resolve();
  if (comboRfqProbing) return comboRfqProbing;
  if (Date.now() - comboRfqPath.checkedAtMs < COMBO_RFQ_RECHECK_MS[comboRfqPath.state]) return Promise.resolve();
  comboRfqProbing = comboDesk()
    .reach(member)
    .then(() => noteComboRfqPath("available"))
    .catch((err: unknown) => {
      const code = err instanceof ComboError || err instanceof MemberApiError ? err.code : String(err instanceof Error ? err.message : err);
      // "unmatched topic" is the venue's word for an exchange that has no combos
      noteComboRfqPath(code === "unmatched topic" ? "unavailable" : "unknown", code);
    })
    .finally(() => {
      comboRfqProbing = null;
    });
  return comboRfqProbing;
}

/**
 * What a combination is called on the record: the venue's own title, unless that only counts the
 * legs ("3-Leg Combo"), in which case the picks themselves, which is what tells one ticket from another.
 */
const comboTitleOf = (pos: MemberHolderPosition, legs: NonNullable<MemberHolderPosition["legs"]>): string => {
  const title = (pos.event ?? "").trim();
  const picks = legs.map((l) => l.side.trim()).filter(Boolean);
  return (!title || /^\d+-leg combo$/i.test(title)) && picks.length === legs.length && picks.length > 0 ? picks.join(" + ") : title;
};

/** The member's combination ticket the synthetic ticker names, among their positions. */
const comboPositionOf = (positions: MemberHolderPosition[], ticker: string): MemberHolderPosition | undefined => positions.find((p) => p.reason === "parlay" && comboTickerOf(p.marketId) === ticker);

/**
 * A refusal on the combo path in the member's words: what the venue said, what they can do.
 * `side` is what was being done: taking cash out of a held ticket, or building a new one.
 * Nothing was placed on any of these.
 */
function comboRefusal(err: unknown, side: "lock" | "buy"): { status: number; body: Record<string, unknown> } {
  if (!(err instanceof ComboError)) return memberRefusal(err);
  const VN = VENUE_NAMES[MEMBER_VENUE];
  const say = (code: string, message: string, status = 200) => ({ status, body: { ok: false, code, combo: true, message } });
  switch (err.code) {
    case "unmatched topic":
      noteComboRfqPath("unavailable", "the venue's combo topic answered: unmatched topic");
      return say("combo_quotes_unavailable", `${VN} isn't running combos here yet.`);
    case "insufficient_scope":
      return { status: 409, body: { ok: false, error: "member_scope", code: "member_scope", message: `Your ${VN} connection does not allow orders; reconnect and allow it.`, scope: "orders.write" } };
    case "unauthorized":
      return { status: 409, body: { ok: false, error: "member_not_connected", code: "member_not_connected", message: `Your ${VN} connection lapsed; connect it again.` } };
    case "leg_not_quotable":
    case "unknown_leg":
      // on a held ticket this is a leg the venue has closed or paused for the moment, not a leg that has been decided: the venue takes a cash out request after that
      return side === "lock"
        ? say("combo_unavailable", `${VN} is not pricing this ticket right now. Try again in a moment.`)
        : say("combo_leg_closed", `${VN} is not taking one of those picks in a combo right now. Take it out and ask again.`);
    case "nothing_to_sell":
      return say("combo_not_booked", `${VN} shows nothing of this ticket free to lock yet. It may still be booking it; try again in a moment.`);
    case "market_not_quotable":
    case "unknown_combination":
    case "combination_unavailable":
      return say("combo_unavailable", `${VN} is not pricing this ticket right now.`);
    case "draining":
    case "request_not_started":
    case "account_unreachable":
    case "bind_in_progress":
      return say("combo_busy", `${VN}'s combo desk is busy for a moment; try again.`);
    case "insufficient_assets":
      return say("insufficient_balance", `Your ${VN} balance does not cover that.`);
    case "combo_minimum_two_markets_needed":
      return say("combo_legs", `A combo takes ${comboLegsWords()} picks.`);
    case "combo_maximum_legs_exceeded":
      // the venue's own limit, which may be under the setting here
      return say("combo_legs", `${VN} is not taking a combo of that many picks yet. Take one out and ask again.`);
    case "duplicate_legs":
      return say("combo_legs", "The same game is in the combo twice; one pick per game.");
    case "sub_cent_amount":
    case "malformed_money":
    case "non_positive_amount":
      return say("bad_amount", `That amount is not one ${VN} takes.`);
    case "socket_unreachable":
    case "socket_closed":
    case "socket_refused":
    case "reply_timeout":
    case "join_failed":
    case "no_user_id":
    case "reply_shape":
      return say("venue_unreachable", `${VN}'s combo desk could not be reached; try again.`, 502);
    default:
      // the venue words some refusals (an account's state) as a sentence of its own: passed on as it wrote it
      return say("venue_refused", /\s/.test(err.code) ? `${VN} said: ${err.code}` : `${VN} refused the request (${err.code}).`, 502);
  }
}

/**
 * How an accept that did not place ended, in the member's words. `price_moved` leaves the request
 * open (the page prices again); `combo_unknown` is the one case where something may have been
 * placed and the venue did not say: the operator is told.
 */
function comboAcceptRefusal(err: unknown, side: "lock" | "buy", what: string): { status: number; body: Record<string, unknown> } {
  if (!(err instanceof ComboError)) return memberRefusal(err);
  const VN = VENUE_NAMES[MEMBER_VENUE];
  const none = side === "lock" ? "nothing was locked" : "nothing was bought";
  const say = (code: string, message: string) => ({ status: 200, body: { ok: false, code, combo: true, message } });
  switch (err.code) {
    case "price_moved":
      return say("price_moved", `${VN}'s price moved before the tap reached it; ${none}. The new price is on the ticket.`);
    case "player_refused": {
      const why = String(err.detail.why ?? "");
      if (why === "insufficient_assets") return say("insufficient_balance", `Your ${VN} balance does not cover it; ${none}.`);
      if (why === "nothing_to_sell") return say("combo_not_booked", `${VN} shows nothing of this ticket free to lock; ${none}.`);
      if (why === "match_with_self") return say("venue_refused", `An order of your own resting on ${VN} is in the way; ${none}. Cancel it there and try again.`);
      return say("venue_refused", `${VN} refused the order${why ? ` (${why})` : ""}; ${none}.`);
    }
    case "maker_refused":
      return say("combo_maker_refused", `The firm behind the price could not complete; ${none}. Ask again.`);
    case "market_not_trading":
    case "market_unavailable":
      return say("market_suspended", `${VN} has paused this ticket for the moment; ${none}. Try again in a few seconds.`);
    case "price_out_of_range":
    case "below_one_contract":
      return say("no_bids", `${VN}'s price cannot be placed at this size; ${none}.`);
    case "cancelled":
    case "expired":
    case "not_found":
    case "request_unavailable":
    case "ended":
      return say("quote_lapsed", `${VN}'s price lapsed before the tap reached it; ${none}. Ask again.`);
    case "unknown":
      void alerter({ kind: "member_order_unknown", message: `${what}: ${VN} did not say whether the member's combo order was placed. Check the member's orders at the venue; nothing was written here.` });
      return say("combo_unknown", `${VN} did not say whether the order went in. Check your orders on ${VN} before trying again.`);
    default:
      return comboRefusal(err, side);
  }
}

/**
 * A member's order whose cancel the venue refused, on an order its own read still shows open: what
 * was left of it may still be open in the member's account. The operator is told (this alert is
 * never held back), and the answer carries the words for the member. Empty when the order ended.
 */
function memberOrderLeftOpen(what: string, member: string, outcome: OrderOutcome): { leftOpen?: string } {
  if (!outcome.cancelRefused) return {};
  const VN = VENUE_NAMES[MEMBER_VENUE];
  void alerter({ kind: "member_order_unknown", message: `${what}: ${VN} refused the cancel of what was left of ${member}'s order ${outcome.orderId ?? "unknown"} (${outcome.cancelRefused}); it may still be open at the venue. Cancel it there.` });
  return { leftOpen: `${VN} did not confirm that the unfilled part of the order was cancelled. It may still be open in your ${VN} account: check your open orders there.` };
}

/** A member's answer with the left-open words after it, when there are any. */
const withLeftOpen = (message: string, open: { leftOpen?: string }): string => (open.leftOpen ? `${message} ${open.leftOpen}` : message);

/**
 * The order the venue placed for the member when a combo answer was accepted, followed to its
 * fills like one of ours: read it, wait, cancel whatever of it is left so nothing of the member's
 * stays resting, sum the fills. A read that fails leaves the order's id and the fills to speak.
 * `holdSec` is the venue's in-play hold on the order, which on a combo is set by the legs that are
 * on (the venue's answer of Nov 21 2026): the order rests that much longer before what is left of
 * it is cancelled, so it is not taken back while the venue is still holding it.
 */
async function followComboOrder(client: MemberClient, placed: ComboPlaced, sell: boolean, holdSec = 0): Promise<OrderOutcome> {
  let order: RawMemberOrder;
  try {
    order = await client.order(placed.orderId);
  } catch {
    order = { id: placed.orderId, status: "open", action: sell ? "sell" : "buy", market_id: placed.marketId, price: placed.price, quantity: String(placed.contracts) };
  }
  return followOrder(client, order, { sell, wantMilli: placed.contracts * MILLI_PER_CONTRACT, limitMicro: placed.priceMicro, priceWords: placed.price }, memberOrderOptsFor(holdSec > 0, holdSec));
}

/**
 * Price a member's lock on a combination ticket: the same refusals as a single, then the venue's
 * firms' answer to a cash out request, which is for the size the venue fixes (the holding, less
 * what the member's own resting orders offer). One request per ticket is kept open and read again
 * for as long as it lives (five minutes), so a page that polls costs the venue nothing; a new one
 * is opened only when the read may (`ask`: the page's first look, an open row, the tap). Nothing
 * is accepted here.
 */
async function memberComboPriced(member: string, ticker: string, contracts: number, entryCents: number | undefined, positions: MemberHolderPosition[], opts: { ask: boolean; waitMs: number }): Promise<MemberPricedResult> {
  const VN = VENUE_NAMES[MEMBER_VENUE];
  if (!comboRfqLive()) return { ok: false, status: 409, body: { ok: false, error: "parlay_unsupported", code: "parlay_unsupported", message: `A parlay is not locked on ${VN}; a lock is on one position.` } };
  const pos = comboPositionOf(positions, ticker);
  if (!pos) return { ok: false, status: 409, body: { ok: false, error: "not_held", code: "not_held", message: `Your ${VN} account holds no such combo.` } };
  if (contractHundredths(contracts) > contractHundredths(pos.contracts)) return { ok: false, status: 409, body: { ok: false, error: "size", code: "size", message: `You hold ${pos.contracts} on this ticket; the lock can cover up to that.`, held: pos.contracts } };
  const legs = pos.legs ?? [];
  if (legs.some((l) => l.state === "lost")) return { ok: false, status: 200, body: { ok: false, code: "combo_missed", message: "A leg missed; this ticket has settled its way." } };
  if (legs.length > 0 && legs.every((l) => l.state === "won" || l.state === "void")) return { ok: false, status: 200, body: { ok: false, code: "combo_settling", message: `Every leg hit; ${VN} is settling this ticket.` } };
  const client = memberSessions!.client(member);
  // the ticket, and with it the legs that are on: the venue holds an order on a combo by the in-play rules of its legs
  const liveLegIds = [...new Set(legs.filter((l) => l.state === "live" && l.marketId).map((l) => l.marketId as string))];
  let market: RawOutcomeMarket | undefined;
  let liveLegMarkets: RawOutcomeMarket[] = [];
  try {
    const read = await client.markets([pos.marketId, ...liveLegIds]);
    market = read.find((m) => m.market_id === pos.marketId);
    liveLegMarkets = read.filter((m) => liveLegIds.includes(m.market_id));
  } catch (err) {
    return { ok: false, ...memberRefusal(err) };
  }
  if (!market) return { ok: false, status: 502, body: { ok: false, error: "venue_refused", code: "venue_refused", message: `${VN} did not describe the ticket.` } };
  const statusWords = `${market.status ?? ""} ${market.event_status ?? ""}`.toLowerCase();
  if (OVER_WORDS.test(statusWords) || market.settled_at) return { ok: false, status: 200, body: { ok: false, code: "market_not_active", message: `This ticket is over; ${VN} is settling it.` } };
  // the record settles after the last leg; the page's first-leg start stays on the position
  const lastLegIso = legs.map((l) => l.startsIso).filter((x): x is string => Boolean(x)).sort().at(-1) ?? (market.event_start ? new Date(market.event_start).toISOString() : null) ?? pos.startsIso;
  if (!lastLegIso || !Number.isFinite(Date.parse(lastLegIso))) return { ok: false, status: 200, body: { ok: false, code: "not_offered", message: "Lock in isn't offered on this ticket: no leg has a start time." } };
  const live = legs.some((l) => l.state === "live") || LIVE_EVENT_WORDS.test(statusWords);
  if (live && !memberInPlay) return { ok: false, status: 200, body: { ok: false, code: "market_not_active", inPlay: true, message: "A leg is in play; the lock is pre-game only." } };
  if (market.trading === false || /suspend/.test(statusWords)) return { ok: false, status: 200, body: { ok: false, code: "market_suspended", message: `${VN} has paused this ticket for the moment; try again in a few seconds.` } };
  // the longest hold among the legs that are on, and the ticket's own when it states one
  const inPlayDelaySec = live ? Math.max(inPlayDelaySecOf(market), ...liveLegMarkets.map(inPlayDelaySecOf)) : 0;
  const maxPriceMicro = maxPriceMicroOf(market);
  const tickMicro = comboTickMicroOf(market as { tick_size?: unknown });
  if (comboTicks.size > 2000) comboTicks.clear();
  comboTicks.set(pos.marketId, tickMicro);
  // a combo is priced on everything held: the venue's request has no size of its own
  const venueContracts = venueContractsOf(pos.contracts, maxPriceMicro);
  const held = Math.floor(venueContracts);
  // the ticket's own last price, as the venue shows it (the market's field, else its last trade), per $1; a mark, to the nearest cent
  const lastTrade = (market.recent_trades ?? []).map((t) => decimalUnits(t?.price, 6, "nearest")).filter((x): x is number => x !== null && x > 0).at(-1);
  const lastWritten = market.last_traded_price ?? market.price;
  const lastMicro = lastWritten !== null && lastWritten !== undefined ? decimalUnits(lastWritten, 6, "nearest") : (lastTrade ?? null);
  const lastCents = lastMicro !== null && lastMicro > 0 && lastMicro < maxPriceMicro ? centsPerDollarOf(lastMicro, maxPriceMicro, "nearest") : null;
  const desk = comboDesk();
  // the request already open on this ticket, while it has a few seconds left to be accepted in
  let request = desk.openRequests(member, "sell", pos.marketId).filter((r) => r.expiresAtMs - Date.now() > 4000).at(-1) ?? null;
  if (request && (request.contracts ?? 0) > held) {
    // the venue fixed the size when the request opened; the holding is smaller now
    await desk.cancel(member, request.rfqId);
    request = null;
  }
  if (!request) {
    if (!opts.ask) return { ok: false, status: 200, body: { ok: false, code: "combo_idle", combo: true, message: `Tap for ${VN}'s price.` } };
    try {
      request = await desk.cashOut(member, pos.marketId);
    } catch (err) {
      return { ok: false, ...comboRefusal(err, "lock") };
    }
  }
  const size = request.contracts ?? 0;
  if (size < 1 || size > held) {
    await desk.cancel(member, request.rfqId);
    return { ok: false, status: 200, body: { ok: false, code: "combo_unavailable", combo: true, message: `${VN} is not pricing this ticket right now.` } };
  }
  const best = desk.liveBest(request) ?? (await desk.waitBest(member, request.rfqId, opts.waitMs));
  if (!best) {
    // the request ended under the wait (its socket closed, the venue closed it): the next look asks again
    if (!desk.open(request)) return { ok: false, status: 200, body: { ok: false, code: "combo_idle", combo: true, message: `Tap for ${VN}'s price.` } };
    return { ok: false, status: 200, body: { ok: false, code: "combo_waiting", combo: true, message: `Waiting on a price from ${VN}. No firm has answered yet.`, rfq: { id: request.rfqId, untilIso: new Date(request.expiresAtMs).toISOString() } } };
  }
  const terms = comboCashOutTerms(best.amountMicro, size, maxPriceMicro, tickMicro);
  if (!terms) return { ok: false, status: 200, body: { ok: false, code: "no_bids", combo: true, message: `${VN}'s price cannot be placed at this size.` } };
  const kept = held - size;
  const wholeTier: SaleTierQuote = {
    tier: "tight",
    soldContracts: size,
    keptContracts: kept,
    wantContracts: size,
    limitPriceCents: divInt(terms.priceMicro, MICRO_PER_CENT, "down"),
    avgPriceCents: divInt(terms.priceMicro, MICRO_PER_CENT, "down"),
    cashNowCents: terms.cashCents,
    floorTotalCents: terms.cashCents,
    capTotalCents: terms.cashCents + mulDiv(kept, maxPriceMicro, MICRO_PER_CENT, "down"),
    depthLimited: false,
  };
  // the one shape: the venue's cash out is for the full amount
  const tiers: Record<ProtectionTier, SaleTierQuote | null> = { wide: null, balanced: null, tight: wholeTier };
  // an answer finer than a cent is shown a cent down, never up
  const bidCents = centsPerDollarOf(terms.priceMicro, maxPriceMicro, "down");
  // the mark is the ticket's own last price when the venue shows one, the answer otherwise
  const markCents = lastCents ?? bidCents;
  return {
    ok: true,
    priced: {
      member,
      pos,
      market,
      maxPriceMicro,
      contracts: pos.contracts,
      venueContracts,
      entryCents: entryCents ?? pos.entryCents,
      game: { league: pos.league ?? "combo", sideName: pos.side || `${legs.length}-leg combo`, eventTitle: comboTitleOf(pos, legs) || (market.symbol ?? "").trim() || "Combo", eventTimeIso: lastLegIso, markCents },
      tiers,
      bestBidCents: bidCents,
      bidDepth: size,
      live,
      inPlayDelaySec,
      combo: { request, best, legs: legs.length },
    },
  };
}

/** What the page showed the member before the tap, sent back with it: the request and the firm's amount. */
interface ComboShown {
  rfqId: string | null;
  amount: string | null;
}
function comboShownOf(v: unknown): ComboShown | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  return { rfqId: isRfqId(o.rfqId) ? o.rfqId : null, amount: isMoneyString(o.amount) ? o.amount : null };
}

type ComboLockOrder = { ok: true; outcome: OrderOutcome; limitPriceCents: number; requested: number; clientOrderId: string; combo: MemberComboSale } | { ok: false; status: number; body: Record<string, unknown> };

/**
 * A MEMBER'S LOCK ON A COMBO, the order: accept the venue's firms' answer on the request the page
 * read and follow the order the venue places. The amount the member was shown is the floor of the
 * accept: the best answer standing binds when it is at least that, and when it is under, nothing
 * is sent and the page prices again. It is for the size the venue fixed on the request, the whole
 * of what the member can offer: the venue's cash out has no other.
 */
async function comboLockOrder(member: string, ticker: string, P: MemberPriced, t: SaleTierQuote, shown: ComboShown | null): Promise<ComboLockOrder> {
  const VN = VENUE_NAMES[MEMBER_VENUE];
  const C = P.combo!;
  const desk = comboDesk();
  const client = memberSessions!.client(member);
  const what = `${ticker} (${P.game.eventTitle})`;
  // the floor is the amount the member saw; a page that sent none takes the answer this tap just read
  const floor = shown?.amount ?? C.best.amount;
  const floorMicro = decimalUnits(floor, 6, "up");
  if (floorMicro === null || C.best.amountMicro < floorMicro) return { ok: false, status: 200, body: { ok: false, code: "price_moved", combo: true, cashCents: t.cashNowCents, message: `${VN}'s price moved; nothing was locked. The new price is on the ticket.` } };
  let placed: ComboPlaced;
  try {
    placed = await desk.accept(member, C.request.rfqId, floor);
  } catch (err) {
    return { ok: false, ...comboAcceptRefusal(err, "lock", what) };
  }
  const outcome = await followComboOrder(client, placed, true, P.live ? P.inPlayDelaySec : 0);
  const best = desk.get(member, C.request.rfqId)?.best ?? C.best;
  return {
    ok: true,
    outcome,
    limitPriceCents: divInt(placed.priceMicro, MICRO_PER_CENT, "down"),
    requested: placed.contracts,
    clientOrderId: C.request.rfqId,
    combo: { rfqId: C.request.rfqId, quotedPriceCents: divInt(placed.priceMicro, MICRO_PER_CENT, "down"), quotedPrice: placed.price, amount: best.amount, expiresAtIso: new Date(best.expiresAtMs).toISOString(), legs: C.legs },
  };
}

/** per-contract figure for the tables from a whole-position total, to the nearest cent: the totals on the sale are the money and are what settlement pays */
const perContract = (totalCents: number, contracts: number): number => (contractHundredths(contracts) > 0 ? mulDiv(totalCents, 100, contractHundredths(contracts), "nearest") : 0);

/** One tier of a member sale as the client paints it: the tier's own totals ride beside the per-contract figures the shared slip reads. */
function saleTierView(t: SaleTierQuote, contracts: number, maxPriceMicro: number, markCents: number) {
  return {
    floorCents: perContract(t.floorTotalCents, contracts),
    capCents: perContract(t.capTotalCents, contracts),
    creditCents: 0,
    evCostBps: saleEvCostBps(t, contractHundredths(contracts), maxPriceMicro, markCents),
    floorTotalCents: t.floorTotalCents,
    capTotalCents: t.capTotalCents,
    cashNowCents: t.cashNowCents,
    // our $1 contracts: the sold size up and the riding size down, as the record keeps them (saleRecordOf)
    soldContracts: ownContracts(t.soldContracts * MILLI_PER_CONTRACT, maxPriceMicro, "up"),
    keptContracts: ownContracts(t.keptContracts * MILLI_PER_CONTRACT, maxPriceMicro, "down"),
    wantContracts: ownContracts(t.wantContracts * MILLI_PER_CONTRACT, maxPriceMicro, "up"),
    limitPriceCents: t.limitPriceCents,
    avgPriceCents: t.avgPriceCents,
    depthLimited: t.depthLimited,
    // the share of the position this shape sells, on the one scale every shape is shown on (shareScale.ts)
    ...(saleSharePercent(t.soldContracts, t.soldContracts + t.keptContracts) === null ? {} : { sharePercent: saleSharePercent(t.soldContracts, t.soldContracts + t.keptContracts) as number }),
  };
}

/** The sale as the holder's own views carry it: their order id is theirs to see; the venue's market id and our client id stay in the ledger. */
function memberSaleViewOf(s: MemberSaleRecord) {
  const { marketId: _m, clientOrderId: _c, compared: _cmp, ...rest } = s;
  return { ...rest, venue: MEMBER_VENUE, venueName: VENUE_NAMES[MEMBER_VENUE] };
}

/**
 * The background comparison: the same size priced on the hedge routes now, against the member's
 * venue's rules, nothing sent. Bounded, so a slow venue never holds the member's own sale; what
 * came back in time is written, and "timed_out" otherwise.
 */
async function memberComparison(ticker: string, contracts: number, entryCents: number, at: string, tier?: ProtectionTier): Promise<{ compared: MemberSaleComparison; result: CandidateResult | null }> {
  if (!quoteOneFn || MEMBER_COMPARE_WAIT_MS <= 0) return { compared: { at, ok: false, reason: "off", sent: false }, result: null };
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<"timed_out">((r) => {
    timer = setTimeout(() => r("timed_out"), MEMBER_COMPARE_WAIT_MS);
  });
  try {
    const q = await Promise.race([quoteOneFn({ ticker, contracts, entryCents, holderVenue: MEMBER_VENUE, executable: executableFor(ticker) }).catch((err: unknown) => ({ ok: false as const, code: "unreachable", detail: String(err instanceof Error ? err.message : err) })), timeout]);
    if (q === "timed_out") return { compared: { at, ok: false, reason: "timed_out", sent: false }, result: null };
    if (!q.ok) return { compared: { at, ok: false, reason: q.code, sent: false }, result: null };
    const res = q.result;
    if (!res.quote.ok) return { compared: { at, ok: false, reason: res.quote.code, sent: false }, result: res };
    const r = res.routing;
    // the same shape the member chose, when the hedge routes fund it; else the quote's own head
    const shape = tier && res.quote.tiers[tier] ? { ...res.quote, ...res.quote.tiers[tier], tier } : res.quote;
    return {
      compared: {
        at,
        ok: true,
        tier: shape.tier,
        creditCents: shape.creditCents,
        floorTotalCents: floorTotalCents(shape),
        capTotalCents: capTotalCents(shape),
        chosen: r?.chosen ?? res.route,
        routes: r
          ? r.routes.map((x) => ({ route: x.route, ok: x.ok, creditCents: x.creditCents ?? null, allInBps: x.allInBps ?? null }))
          : res.routesChecked.map((x) => ({ route: x.route, ok: x.ok, creditCents: x.creditCents ?? null, allInBps: null })),
        sent: false,
      },
      result: res,
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** The comparison as the client paints it: each route's venue named, the chosen one, what a hedged lock would have paid. Null when none was priced. */
function comparedViewOf(c: MemberSaleComparison | undefined, result: CandidateResult | null = null) {
  if (!c) return null;
  const name = (route: HedgeRoute) => HEDGE_VENUE_NAMES[route] ?? route;
  // on a quote, every shape the hedge routes fund, so the client's Compared follows the shape the member picks
  const q = result?.quote.ok ? result.quote : null;
  const tiers = q ? Object.fromEntries(Object.entries(q.tiers).filter(([, t]) => t).map(([k, t]) => [k, { creditCents: t!.creditCents, floorTotalCents: floorTotalCents({ ...q, ...t! }), capTotalCents: capTotalCents({ ...q, ...t! }) }])) : null;
  return {
    ...(tiers && Object.keys(tiers).length ? { tiers } : {}),
    at: c.at,
    ok: c.ok,
    sent: false,
    ...(c.reason ? { reason: c.reason } : {}),
    ...(c.ok
      ? {
          tier: c.tier,
          creditCents: c.creditCents,
          floorTotalCents: c.floorTotalCents,
          capTotalCents: c.capTotalCents,
          chosen: c.chosen ?? null,
          chosenName: c.chosen ? name(c.chosen) : null,
          routes: (c.routes ?? []).map((r) => ({ ...r, venue: name(r.route) })),
          priced: (c.routes ?? []).filter((r) => r.ok).length,
        }
      : {}),
  };
}

/** The rule cells of the member's venue for the league, as the client's rules grid reads them, and the tails in the member's words. */
/** The text a combination ticket's pin is over: the venue's description of the legs and what each must do, its rules word, its specifier. */
const comboRuleText = (m: RawOutcomeMarket): string => [m.description, m.question, m.rules, m.specifier].filter((s): s is string => typeof s === "string" && s.trim() !== "").join("\n");

function memberRulesView(league: string, kept: number, combo = false) {
  // a combination settles under the venue's own combo rules (a voided leg drops out and the ticket re-prices), not a league's tails; the page shows the one sentence under Details
  if (combo) {
    const VN = VENUE_NAMES[MEMBER_VENUE];
    return {
      tails: [],
      rules: {},
      comboNote: kept > 0 ? `${VN} settles the ${kept} riding contract${kept === 1 ? "" : "s"} by its own combo rules: a voided leg drops out and the ticket re-prices. The contracts you locked stay locked.` : `Nothing rides after this lock: the cash is yours whatever the legs do. ${VN} places the order; its fee comes off the cash.`,
    };
  }
  const cells = rulesFor(MEMBER_VENUE, league);
  return {
    tails: memberTailTerms(VENUE_NAMES[MEMBER_VENUE], cells, kept),
    rules: Object.fromEntries(Object.entries(cells).map(([b, c]) => [b, { treatment: c.treatment, ...(c.windowHours !== undefined ? { windowHours: c.windowHours } : {}), confirmed: c.confirmed, source: c.source, asOf: c.asOf }])),
  };
}

/** The HTML page the venue's redirect lands on: one sentence, no script, nothing of the grant on it. */
function memberCallbackHtml(ok: boolean, message: string): string {
  const esc = (s: string) => s.replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch] as string);
  const venue = VENUE_NAMES[MEMBER_VENUE];
  const mark = ok
    ? `<svg viewBox="0 0 48 48" fill="none" aria-hidden="true"><circle cx="24" cy="24" r="22" fill="#f9ae1c"/><path d="m15 25 6 6 12-14" stroke="#1a1200" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`
    : `<svg viewBox="0 0 48 48" fill="none" aria-hidden="true"><circle cx="24" cy="24" r="22" fill="#1d1d1d" stroke="#3a3a3a" stroke-width="2"/><path d="M17 17l14 14M31 17 17 31" stroke="#d1d1d1" stroke-width="3" stroke-linecap="round"/></svg>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex, nofollow"><meta name="theme-color" content="#010101"><title>${ok ? "Connected" : "Not connected"}</title><style>body{font:15px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;margin:0;display:grid;place-items:center;min-height:100vh;background:#010101;color:#f4f4f4}main{max-width:26rem;margin:16px;padding:28px 26px 22px;text-align:center;background:#1d1d1d;border:1px solid #2e2e2e;border-radius:14px}svg{width:48px;height:48px;margin:0 auto 14px;display:block}h1{font-size:19px;margin:0 0 8px;color:#fff}p{margin:0 0 16px;color:#b9b9b9}a.go{display:inline-flex;align-items:center;justify-content:center;height:44px;padding:0 22px;border-radius:999px;background:#f9ae1c;color:#1a1200;font-weight:600;text-decoration:none}.fine{font-size:12.5px;color:#818181;margin:14px 0 0}</style></head><body><main>${mark}<h1>${ok ? `${esc(venue)} connected` : "Not connected"}</h1><p>${esc(message)}</p>${ok ? "" : `<a class="go" href="${MEMBER_APP_PATH}">Try again</a>`}<div class="fine">Lock in by Atticus, a third party; not a product of ${esc(venue)}.</div></main></body></html>`;
}

function sendHtml(res: ServerResponse, status: number, html: string): void {
  res.writeHead(status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex, nofollow" });
  res.end(html);
}

/**
 * The open line of a member's own sale, written from the venue's fills: the same line whether a
 * tap placed the order or a rule the member had set did (memberRule says which rule). Nothing of
 * ours is in it: no credit, no take, no hedge.
 */
function memberSaleOpenRecord(
  P: MemberPriced,
  sale: ReturnType<typeof saleRecordOf>,
  x: { at: string; ticker: string; filled: number; tier?: ProtectionTier; compared: MemberSaleComparison; combo?: MemberComboSale; result: CandidateResult | null; holder: string | null; memberRule?: NonNullable<Extract<Parameters<typeof appendShadowRecord>[1], { type: "open" }>["memberRule"]> },
): Extract<Parameters<typeof appendShadowRecord>[1], { type: "open" }> {
  return {
    type: "open",
    at: x.at,
    ticker: x.ticker,
    kind: "sports",
    league: P.game.league,
    sideName: P.game.sideName,
    eventTitle: P.game.eventTitle,
    eventTimeIso: P.game.eventTimeIso,
    contracts: P.contracts,
    markCents: P.game.markCents,
    floorCents: perContract(sale.floorTotalCents, P.contracts),
    capCents: perContract(sale.capTotalCents, P.contracts),
    creditCents: 0,
    evCostBps: saleEvCostBps({ soldContracts: x.filled, cashNowCents: sale.cashNowCents }, mulDiv(P.venueContracts, P.maxPriceMicro, MICRO_PER_CENT, "down"), P.maxPriceMicro, P.game.markCents),
    route: "member_sale",
    feesCents: sale.feeCents ?? 0,
    takeCents: 0,
    hedgeCostCents: 0,
    hedgeUnitsMilli: 0,
    ...(x.tier ? { tier: x.tier } : {}),
    holderVenue: MEMBER_VENUE,
    source: "lock",
    entryCents: P.entryCents,
    memberSale: { ...sale, compared: x.compared, ...(x.combo ? { combo: x.combo } : {}) },
    ...(x.memberRule ? { memberRule: x.memberRule } : {}),
    // the member's venue's published rules for the league, pinned; the Kalshi market the result is read from, when the comparison read it.
    // A combination pins the ticket's own text as the venue describes it: the result is read from that market at settlement.
    rule: x.combo
      ? pinRule({ venue: MEMBER_VENUE, marketId: P.pos.marketId, ruleText: comboRuleText(P.market), sourceUrl: `${MEMBER_APP_VENUE_URL ?? memberSessions!.cfg.host}/markets/${encodeURIComponent(P.pos.marketId)}`, readAtIso: x.at })
      : pinVenueRules({ venue: MEMBER_VENUE, marketId: x.ticker, cells: rulesFor(MEMBER_VENUE, P.game.league) }),
    ...(x.result ? { referenceRule: pinRule({ venue: "kalshi", marketId: x.ticker, ruleText: kalshiRuleText(x.result.market), sourceUrl: kalshiRuleUrl(x.ticker, kalshiBase()), readAtIso: x.at }) } : {}),
    ...(x.holder ? { holder: x.holder } : {}),
  };
}

/**
 * A MEMBER'S LOCK: price again at the tap (fresh positions, fresh book), send the sell as one limit
 * order at the walked price for the tier's share, wait briefly, cancel the rest, read the fills.
 * The record is written from the fills, never from the quote: a partial fill is a smaller sale
 * with more riding, and no fill writes nothing. The comparison on the hedge routes runs while the
 * order rests and is written beside the sale, nothing sent. A combination ticket has no book: its
 * order is the one the venue places when the firms' answer is accepted (comboLockOrder), and the
 * record is written from that order's fills the same way.
 */
async function memberLock(res: ServerResponse, holder: string | null, ticker: string, contracts: number, entryCents: number | undefined, tier: ProtectionTier | undefined, ownLedger: string, atIso: string, shown: ComboShown | null = null): Promise<void> {
  const member = memberKeyOf(holder);
  const priced = await memberPriced(member, ticker, contracts, entryCents, true, { ask: true, waitMs: comboWaits.tapMs });
  if (!priced.ok) {
    sendJson(res, priced.status, { at: atIso, ticker, ...priced.body });
    return;
  }
  const P = priced.priced;
  const want = tier ?? (P.tiers[searchConfig().defaultTier] ? searchConfig().defaultTier : (PROTECTION_TIERS.find((t) => P.tiers[t]) as ProtectionTier));
  // a combo's lock has the one shape, whatever the page named
  const t = P.tiers[want] ?? (P.combo ? P.tiers.tight : null);
  if (!t) {
    sendJson(res, 200, { ok: false, at: atIso, ticker, code: "no_bids", message: `${VENUE_NAMES[MEMBER_VENUE]}'s bids cannot fund that shape right now; pick another.` });
    return;
  }
  // the comparison starts now and runs while the order rests: the member's own sale never waits on the other venues.
  // A combination has no Kalshi twin to price against: nothing is compared.
  const cmp = P.combo ? Promise.resolve({ compared: { at: atIso, ok: false as const, reason: "combo", sent: false as const }, result: null }) : memberComparison(ticker, P.contracts, P.entryCents, atIso, want);
  let clientOrderId = clientOrderIdFor("lock", ticker);
  let limitPriceCents = t.limitPriceCents;
  let requested = t.soldContracts;
  let combo: MemberComboSale | undefined;
  let outcome: OrderOutcome;
  try {
    if (P.combo) {
      const r = await comboLockOrder(member, ticker, P, t, shown);
      if (!r.ok) {
        void cmp.catch(() => undefined);
        memberPositionsCache.delete(member);
        sendJson(res, r.status, { at: atIso, ticker, ...r.body });
        return;
      }
      ({ outcome, limitPriceCents, requested, clientOrderId, combo } = r);
    } else {
      outcome = await executeLimitOrder(
        memberSessions!.client(member),
        { action: "sell", market_id: P.pos.marketId, order_type: "limit", price: priceString(t.limitPriceCents), quantity: String(t.soldContracts), client_order_id: clientOrderId },
        memberOrderOptsFor(P.live, P.inPlayDelaySec),
      );
    }
  } catch (err) {
    void cmp.catch(() => undefined);
    memberPositionsCache.delete(member);
    const r = memberRefusal(err);
    sendJson(res, r.status, { at: atIso, ticker, ...r.body });
    return;
  }
  // the position changed at the venue; the next read is fresh
  memberPositionsCache.delete(member);
  const stillOpen = memberOrderLeftOpen(`lock ${ticker}`, member, outcome);
  if (outcome.filled <= 0) {
    void cmp.catch(() => undefined);
    const why = P.combo
      ? stillOpen.leftOpen
        ? `${VENUE_NAMES[MEMBER_VENUE]} placed the order but nothing filled; nothing was locked.`
        : P.live && P.inPlayDelaySec > 0
          ? `${VENUE_NAMES[MEMBER_VENUE]} held the order for its ${P.inPlayDelaySec}s in-play delay and nothing filled; what was left of it was cancelled and nothing was locked.`
          : `${VENUE_NAMES[MEMBER_VENUE]} placed the order but nothing filled, and what was left of it was cancelled; nothing was locked.`
      : P.live && P.inPlayDelaySec > 0
        ? `${VENUE_NAMES[MEMBER_VENUE]} held the order for its ${P.inPlayDelaySec}s in-play delay and the bid moved away before it could match; nothing was locked.`
        : `${VENUE_NAMES[MEMBER_VENUE]}'s bid moved before the order reached it; nothing was locked.`;
    sendJson(res, 200, { ok: false, at: atIso, ticker, code: "not_filled", live: P.live, message: withLeftOpen(why, stillOpen), ...stillOpen, order: { id: outcome.orderId, status: outcome.status, note: outcome.note } });
    return;
  }
  const sale = saleRecordOf(outcome, { marketId: P.pos.marketId, positionContracts: P.venueContracts, maxPriceMicro: P.maxPriceMicro, limitPriceCents, clientOrderId, requested });
  const { compared, result } = await cmp;
  const at = new Date().toISOString();
  const record = memberSaleOpenRecord(P, sale, { at, ticker, filled: outcome.filled, tier: t.tier, compared, combo, result, holder });
  // the position is locked by hand: a rule set on it has nothing left to do
  if (memberRulesOn()) {
    const standingRule = memberRuleStore().watchingOn(member, ticker);
    if (standingRule) endMemberRule(standingRule, "locked");
  }
  if (!appendOrAlert(record, ownLedger)) {
    sendJson(res, 500, { ok: false, error: "ledger_write_failed", message: `The record could not be written; your order on ${VENUE_NAMES[MEMBER_VENUE]} stands (order ${sale.orderId ?? "unknown"}).`, memberSale: memberSaleViewOf(sale) });
    return;
  }
  sendJson(res, 200, {
    ok: true,
    at,
    ticker,
    ...(holder ? { holder } : {}),
    sideName: P.game.sideName,
    eventTitle: P.game.eventTitle,
    eventTimeIso: P.game.eventTimeIso,
    contracts: P.contracts,
    tier: t.tier,
    floorCents: record.floorCents,
    capCents: record.capCents,
    creditCents: 0,
    floorTotalCents: sale.floorTotalCents,
    capTotalCents: sale.capTotalCents,
    route: "member_sale",
    memberSale: memberSaleViewOf({ ...sale, ...(combo ? { combo } : {}) }),
    partial: sale.soldContracts < sale.requestedContracts,
    ...stillOpen,
    live: P.live,
    ...(P.live ? { inPlayDelaySec: P.inPlayDelaySec } : {}),
    ...(combo ? { combo: true, whole: sale.keptContracts <= 0 } : {}),
    member: memberView(member),
    ...memberRulesView(P.game.league, sale.keptContracts, Boolean(combo)),
    compared: comparedViewOf(compared),
    hedge: null,
    routing: null,
    rule: ruleViewOf(record),
  });
}

// ---------------------------------------------------------------------------
// A MEMBER'S RULES (memberRules.ts): set, watched, run
// ---------------------------------------------------------------------------

/** how long after a rule ran or ended the positions read still says so, for a page that was closed when it happened */
const RULE_NEWS_MS = 24 * 3_600_000;

function endMemberRule(rule: MemberRule, why: RuleEndWhy): void {
  try {
    memberRuleStore().end(rule.id, new Date().toISOString(), why);
  } catch (err) {
    void alerter({ kind: "ledger_write_failed", message: `could not append the end of rule ${rule.id} (${why}) to ${memberRulesPath}: ${String(err instanceof Error ? err.message : err)}` });
  }
}

/** Every rule this member has standing ends: the grant the orders would go out on is gone. */
function endMemberRulesOf(member: string, why: RuleEndWhy): void {
  if (!memberRuleStoreInst && !existsSync(memberRulesPath)) return;
  for (const r of memberRuleStore().watching()) if (r.member === member) endMemberRule(r, why);
}

/**
 * The rules with a look or an order out right now. The watch reads on while one rests at the venue
 * (during a game the venue holds an order for its in-play delay), so a rule is never looked at
 * twice at once, and its own fill, seen in the positions before the order comes back, is not taken
 * for the member changing the position.
 */
const ruleBusy = new Set<string>();

/** A rule was set on the position as it stood: one the member has since closed or resized at the venue ends it. A ticket that is gone once its first game has begun has settled its way. */
function reconcileMemberRules(member: string, positions: MemberHolderPosition[]): void {
  if (!memberRulesOn()) return;
  for (const r of memberRuleStore().watching()) {
    if (r.member !== member || ruleBusy.has(r.id)) continue;
    const pos = positions.find((p) => p.marketId === r.marketId);
    if (pos && contractHundredths(pos.contracts) === contractHundredths(r.contracts)) continue;
    const begun = Boolean(r.combo) && !pos && r.combo!.firstStartIso !== null && Date.parse(r.combo!.firstStartIso) <= Date.now();
    endMemberRule(r, begun ? "game_over" : "position_changed");
  }
}

/** the ends a rule comes to on its own that the row and a later page say (memberAppHtml.ts ruleStrip, ruleNews) */
const RULE_ENDS_SAID: ReadonlySet<RuleEndWhy> = new Set(["not_filled", "position_changed", "balance", "over_cap", "stop_met"]);

/** each ticket's price step, as its last cash out read it (the venue's default until then) */
const comboTicks = new Map<string, number>();

/**
 * What a rule can be on a combination ticket right now. The stop needs the venue's cash out. Stake
 * back at the last pick needs more than one pick still open (on the last one the row offers the
 * buy by hand), none voided, and every open pick placed on a game with another club to buy:
 * which pick will be the last is not known when the rule is set. `cashCents` is the firms' amount
 * standing on the ticket now, when a request is open on it.
 */
function comboRuleCan(member: string, p: MemberHolderPosition): { stops: boolean; lastPick: boolean; cashCents: number | null } {
  const legs = p.legs ?? [];
  const open = legs.filter((l) => l.state === "pending" || l.state === "live");
  const lastPick = memberLastLegOn() && open.length >= 2 && !legs.some((l) => l.state === "void") && open.every((l) => Boolean(l.marketId) && Boolean(l.opponent));
  const stops = comboRfqLive();
  const request = stops ? (comboDesk().openRequests(member, "sell", p.marketId).at(-1) ?? null) : null;
  const best = request ? comboDesk().liveBest(request) : null;
  // the amount as the row's cash out states it (memberComboPriced): what the order at the venue's tick brings in
  const terms = request && best ? comboCashOutTerms(best.amountMicro, request.contracts ?? 0, p.maxPriceMicro, comboTicks.get(p.marketId)) : null;
  return { stops, lastPick, cashCents: terms ? terms.cashCents : null };
}

/** What the page draws on a position's row: what can be set on it, and the rule standing on it or the last one's end. */
function memberRuleRowView(member: string, row: MemberHolderPosition, ticker: string | null, bestBidMicro: number | null, locked: boolean) {
  if (!memberRulesOn() || !ticker || locked) return {};
  const combo = isComboTicker(ticker);
  if (combo ? !comboLockable(row) : row.reason !== undefined && row.reason !== null) return {};
  const venueContracts = venueContractsOf(row.contracts, row.maxPriceMicro);
  const last = memberRuleStore().latestOn(member, ticker);
  // a rule that ended on its own (no fill, the position changed, the balance was short) stays on the row for a day so the member sees why it is gone
  const shown = last && (last.state === "watching" || (last.state === "ended" && last.why !== undefined && RULE_ENDS_SAID.has(last.why) && Date.now() - Date.parse(last.endedAt ?? last.setAt) < RULE_NEWS_MS)) ? last : null;
  const pos = { venueContracts, costCents: row.costCents, maxPriceMicro: row.maxPriceMicro };
  let rulePlan: ReturnType<typeof rulePlanView> | ReturnType<typeof comboRulePlanView>;
  if (combo) {
    const can = comboRuleCan(member, row);
    // a stake back already set stays on the row, to be seen and switched off, after the ticket is down to its last pick
    rulePlan = comboRulePlanView(pos, { ...can, lastPick: can.lastPick || Boolean(shown?.state === "watching" && shown.combo?.lastPick) });
    if (!rulePlan.back && rulePlan.stops.length === 0 && !shown) return {};
  } else rulePlan = rulePlanView(pos, bestBidMicro);
  // a ticket's stop the venue has not priced for a few asks in a row cannot run: the row says so
  const waiting = Boolean(shown?.state === "watching" && shown.combo?.stop && (memberRuleStore().unpriced.get(shown.id)?.misses ?? 0) >= COMBO_STOP_WAITING_AFTER);
  return { rulePlan, ...(shown ? { rule: { ...ruleView(shown), ...(waiting ? { stopWaiting: true } : {}) } } : {}) };
}

/** The rules of this member that ran or ended on their own in the last day, newest first: what a page opened later says once. */
function memberRuleNews(member: string): Array<Record<string, unknown>> {
  if (!memberRulesOn()) return [];
  const now = Date.now();
  return memberRuleStore()
    .all()
    .filter((r) => r.member === member)
    .flatMap((r) => [
      ...(r.endedAt && now - Date.parse(r.endedAt) < RULE_NEWS_MS && (r.state === "done" || (r.why !== undefined && r.why !== "position_changed" && RULE_ENDS_SAID.has(r.why))) ? [{ r, at: r.endedAt, stopOnly: false }] : []),
      // a stop that came off while the stake back stays is said the same way, as the stop's own end
      ...(r.stopOff && now - Date.parse(r.stopOff.at) < RULE_NEWS_MS ? [{ r, at: r.stopOff.at, stopOnly: true }] : []),
    ])
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
    .slice(0, 10)
    .map(({ r, at, stopOnly }) => ({
      id: stopOnly ? `${r.id}:stop` : r.id,
      ticker: r.ticker,
      side: r.sideName,
      at,
      ...(r.combo ? { combo: true } : {}),
      ...(stopOnly
        ? { why: "stop_met", stopOnly: true }
        : r.ran
          ? { ran: r.ran.kind, cashCents: r.ran.cashCents, partial: r.ran.filledContracts < r.ran.requestedContracts, ...(r.ran.kind === "cover" ? { coverSide: r.ran.side ?? null, spentCents: r.ran.spentCents ?? 0, paysCents: r.ran.paysCents ?? 0 } : {}) }
          : { why: r.why }),
    }));
}

type RuleSetResult = { ok: true; rule: ReturnType<typeof ruleView> | null } | { ok: false; status: number; code: string; message: string; body?: Record<string, unknown> };

/** how long the positions are given to show a fill before a rule asked for with the buy is given up on, and how often they are read */
const RULE_AFTER_BUY_TRIES = 6;
const RULE_AFTER_BUY_WAIT_MS = 500;

/**
 * SET, CHANGE OR CLEAR the rule on one position. Both off clears it. Refused on a position the
 * page cannot lock, on one already locked, and on a stop whose level has already been reached.
 * Nothing is sent to the venue here: the rule is a line on our record, and the order goes when
 * its level is met. A combination ticket takes the rule in its own shape (memberRules.ts): the
 * stop in cash for the whole ticket, stake back at the last pick. `tries` is for a rule asked for
 * with a buy: the venue's positions may take a moment to show the fill.
 */
async function memberRuleSetCore(holder: string | null, ticker: string, ask: RuleAsk, ownLedger: string, atIso: string, tries = 1): Promise<RuleSetResult> {
  const member = memberKeyOf(holder);
  const VN = VENUE_NAMES[MEMBER_VENUE];
  const combo = isComboTicker(ticker);
  const refuse = (status: number, code: string, message: string): RuleSetResult => ({ ok: false, status, code, message });
  if (!memberSessions!.state(member).connected) return refuse(409, "member_not_connected", `Connect your ${VN} account first.`);
  if (lockInFlight.has(inFlightKey(holder, ticker))) return refuse(409, "lock_in_flight", "This position is being locked right now.");
  const store = memberRuleStore();
  const standingRule = store.watchingOn(member, ticker);
  if (!ask.stakeBack && ask.stop === null) {
    if (standingRule) endMemberRule(standingRule, "cancelled");
    return { ok: true, rule: null };
  }
  if (!lockable(loadShadowPositions(ownLedger), ticker)) return refuse(409, "already_on_record", "This position is already locked.");
  let positions: MemberHolderPosition[] = [];
  let pos: MemberHolderPosition | undefined;
  for (let i = 0; ; i += 1) {
    try {
      positions = await refreshMemberPositions(member, true);
    } catch (err) {
      const r = memberRefusal(err);
      return { ok: false, status: r.status, code: String(r.body.code ?? "venue_refused"), message: String(r.body.message ?? `${VN} could not be read.`), body: r.body };
    }
    pos = combo ? comboPositionOf(positions, ticker) : positions.find((p) => p.ticker === ticker);
    if (pos || i + 1 >= tries) break;
    await new Promise((r) => setTimeout(r, RULE_AFTER_BUY_WAIT_MS));
  }
  if (!pos) return refuse(409, "not_held", combo ? `Your ${VN} account holds no such combo.` : `Your ${VN} account holds nothing on this market.`);
  const venueContracts = venueContractsOf(pos.contracts, pos.maxPriceMicro);
  const size = { venueContracts, costCents: pos.costCents, maxPriceMicro: pos.maxPriceMicro };
  const full = !standingRule && store.watching().filter((r) => r.member === member).length >= memberRuleSettings.maxPerMember;
  const limit = () => refuse(200, "rule_limit", `You can have ${memberRuleSettings.maxPerMember} rules set at once.`);
  let rule: MemberRule;
  if (combo) {
    if (!comboLockable(pos)) return refuse(200, "not_offered", "A rule isn't offered on this ticket.");
    const legs = pos.legs ?? [];
    const starts = legs.map((l) => l.startsIso).filter((x): x is string => Boolean(x) && Number.isFinite(Date.parse(x as string))).sort();
    const lastIso = starts.at(-1) ?? pos.startsIso ?? null;
    if (!lastIso || !Number.isFinite(Date.parse(lastIso))) return refuse(200, "not_offered", "A rule isn't offered on this ticket.");
    let can = comboRuleCan(member, pos);
    // a stop is set against the firms' own amount. With none standing they are asked once, so a level the ticket is
    // already at is refused here and is not run the moment it is set (a ticket just bought cashes out for less than it cost)
    if (ask.stop !== null && can.stops && can.cashCents === null) {
      const priced = await memberPriced(member, ticker, pos.contracts, pos.entryCents, false, { ask: true, waitMs: comboWaits.ruleMs });
      const whole = priced.ok ? priced.priced.tiers.tight : null;
      if (whole) can = { ...can, cashCents: whole.cashNowCents };
    }
    const terms = comboRuleTermsFor(size, ask, can);
    if (!terms.ok) return refuse(200, terms.code, terms.code === "stop_met" ? "The ticket is already at that level." : terms.code === "stop_unavailable" ? "That stop isn't available on this ticket." : "Stake back isn't available on this ticket.");
    if (full) return limit();
    rule = {
      id: `rule-${randomUUID().slice(0, 12)}`,
      member,
      holder,
      ticker,
      marketId: pos.marketId,
      sideName: pos.side || `${legs.length}-leg combo`,
      eventTitle: comboTitleOf(pos, legs) || "Combo",
      eventTimeIso: lastIso,
      contracts: pos.contracts,
      venueContracts,
      costCents: pos.costCents,
      entryCents: pos.entryCents,
      maxPriceMicro: pos.maxPriceMicro,
      back: null,
      stop: null,
      // a stop set with the firms' amount standing over its level (anything else was refused above) is armed from the start;
      // with no amount to read it waits for one, and runs only once it has seen the ticket over the level (memberComboStopLook)
      combo: { stop: terms.stop, lastPick: terms.lastPick, legs: legs.length, firstStartIso: starts[0] ?? pos.startsIso ?? null, ...(terms.stop ? { armed: can.cashCents !== null } : {}) },
      state: "watching",
      setAt: atIso,
      untilMs: Date.parse(lastIso) + RULE_LIFE_MS,
      tries: 0,
    };
  } else {
    const row = (await listGameMarketsFn!()).find((m) => m.ticker === ticker);
    const eventTimeIso = row?.startIso ?? pos.startsIso ?? null;
    const startMs = eventTimeIso ? Date.parse(eventTimeIso) : NaN;
    const market = pos.market ?? null;
    if (!row || !row.league || !Number.isFinite(startMs)) return refuse(200, "not_offered", "A rule isn't offered on this market.");
    if (market && OVER_WORDS.test(`${market.status ?? ""} ${market.event_status ?? ""}`.toLowerCase())) return refuse(200, "market_not_active", `This game is over; ${VN} is settling it.`);
    if (!memberInPlay && startMs <= Date.now()) return refuse(200, "market_not_active", "This game has started.");
    const bids = market ? bidLevels(market) : [];
    const terms = ruleTermsFor(size, ask, bids[0]?.priceMicro ?? null);
    if (!terms.ok) return refuse(200, terms.code, terms.code === "stop_met" ? "The price is already at that level." : terms.code === "stop_unavailable" ? "That stop isn't available on this position." : "Stake back isn't available on this position.");
    if (full) return limit();
    rule = {
      id: `rule-${randomUUID().slice(0, 12)}`,
      member,
      holder,
      ticker,
      marketId: pos.marketId,
      sideName: row.sideName,
      eventTitle: pos.event || row.title,
      eventTimeIso: eventTimeIso!,
      contracts: pos.contracts,
      venueContracts,
      costCents: pos.costCents,
      entryCents: pos.entryCents,
      maxPriceMicro: pos.maxPriceMicro,
      back: terms.back,
      stop: terms.stop,
      state: "watching",
      setAt: atIso,
      untilMs: startMs + RULE_LIFE_MS,
      tries: 0,
    };
  }
  try {
    if (standingRule) store.end(standingRule.id, atIso, "replaced");
    store.set(rule);
  } catch (err) {
    void alerter({ kind: "ledger_write_failed", message: `could not append rule ${rule.id} to ${memberRulesPath}: ${String(err instanceof Error ? err.message : err)}` });
    return refuse(500, "record_unwritable", "The rule could not be written; nothing changed. Try again.");
  }
  return { ok: true, rule: ruleView(rule) };
}

/** POST {ticker, stakeBack, stop}: the rule on one position, set from its row. */
async function memberRuleSet(res: ServerResponse, holder: string | null, body: unknown, ownLedger: string, atIso: string): Promise<void> {
  const b = (body ?? {}) as Record<string, unknown>;
  const ticker = typeof b.ticker === "string" ? b.ticker.trim() : "";
  const ask = parseRuleAsk(body);
  if (!ticker || !ask) {
    sendJson(res, 400, { ok: false, at: atIso, ticker, error: "bad_request", code: "bad_request", message: "POST a JSON body {ticker, stakeBack: true or false, stop: 67, 50, 33 or null}" });
    return;
  }
  const out = await memberRuleSetCore(holder, ticker, ask, ownLedger, atIso);
  if (out.ok) sendJson(res, 200, { ok: true, at: atIso, ticker, ...(holder ? { holder } : {}), rule: out.rule });
  else sendJson(res, out.status, out.body ? { at: atIso, ticker, ...out.body } : { ok: false, at: atIso, ticker, error: out.code, code: out.code, message: out.message });
}

/** The rule a buy carried, when it asks for one: `rule: {stakeBack, stop}` with at least one of them on. Null otherwise. */
function ruleAskWithBuy(body: Record<string, unknown>): RuleAsk | null {
  if (body.rule === undefined || body.rule === null) return null;
  const ask = parseRuleAsk(body.rule);
  return ask && (ask.stakeBack || ask.stop !== null) ? ask : null;
}

/**
 * A RULE ASKED FOR WITH A BUY: set once the buy has filled, on the position as the venue then
 * shows it, so its levels are from what was paid. The buy never waits on it or depends on it:
 * whatever happens here the order stands, and the answer says whether the rule is on.
 */
async function memberRuleAfterBuy(holder: string | null, ticker: string, ask: RuleAsk, ownLedger: string): Promise<{ rule: ReturnType<typeof ruleView> } | { ruleError: string }> {
  if (!memberRulesOn()) return { ruleError: "Rules are not on here." };
  try {
    const out = await memberRuleSetCore(holder, ticker, ask, ownLedger, new Date().toISOString(), RULE_AFTER_BUY_TRIES);
    if (out.ok && out.rule) return { rule: out.rule };
    // the venue has the fill and has not listed it yet: nothing is wrong with the buy, and the row takes the rule once it shows
    if (!out.ok && out.code === "not_held") return { ruleError: `${VENUE_NAMES[MEMBER_VENUE]} isn't showing it yet. Set the rule on Portfolio.` };
    return { ruleError: out.ok ? "The rule could not be set." : out.message };
  } catch (err) {
    console.warn(`[member rules] a rule asked for with the buy of ${ticker} could not be set: ${String(err instanceof Error ? err.message : err)}`);
    return { ruleError: "The rule could not be set." };
  }
}

/** A rule's look at its position was refused: the refusals that mean the position or the game is gone end it; anything else (a pause, no price, a read that failed) is the next read's to try. */
function ruleRefused(rule: MemberRule, body: Record<string, unknown>): void {
  const code = String(body.code ?? "");
  if (code === "not_held" || code === "size" || code === "wrong_side") endMemberRule(rule, "position_changed");
  // a ticket with a pick in play where locks are pre-game only is not over: its next gap between games is priced again
  else if (code === "combo_missed" || code === "combo_settling" || code === "not_offered" || (code === "market_not_active" && body.inPlay !== true)) endMemberRule(rule, "game_over");
  else if (code === "member_not_connected") endMemberRule(rule, "disconnected");
}

/** a stake back at the last pick the offers do not fund is looked at again after this */
const COVER_RULE_RETRY_MS = 15_000;

/**
 * A rule's level is met: place its order, exactly as a tap would. The position and the book are
 * read again first (memberPriced, fresh) and the rule is stepped again on that book, so the order
 * that goes is the one the book calls for now. A fill of any size writes the member's lock on the
 * record and ends the rule; no fill counts a try, and the third ends it (the sixth while the game
 * is on, where the venue holds each order for its in-play delay first). Never two orders on one
 * position at once: the same guard a tap takes is taken here. A combination ticket's stop is the
 * venue's own cash out, accepted with a floor a little under the amount just read.
 */
async function memberRuleFire(rule: MemberRule): Promise<void> {
  const store = memberRuleStore();
  const holder = rule.holder;
  const ownLedger = lockLedgerPathFor(holder);
  const flight = inFlightKey(holder, rule.ticker);
  if (lockInFlight.has(flight)) return;
  lockInFlight.add(flight);
  try {
    if (!lockable(loadShadowPositions(ownLedger), rule.ticker)) return endMemberRule(rule, "locked");
    const standing = termsStanding(TERMS, TERMS.required && holder !== null ? loadTermsAcceptances(TERMS_PATH) : [], holder);
    if (standing.asked && !standing.accepted) return endMemberRule(rule, "terms");
    const priced = await memberPriced(rule.member, rule.ticker, rule.contracts, rule.entryCents, true, rule.combo ? { ask: true, waitMs: comboWaits.tapMs } : undefined);
    if (!priced.ok) return ruleRefused(rule, priced.body);
    const P = priced.priced;
    if (Boolean(P.combo) !== Boolean(rule.combo) || P.venueContracts !== rule.venueContracts || contractHundredths(P.pos.contracts) !== contractHundredths(rule.contracts)) return endMemberRule(rule, "position_changed");
    const nowMs = Date.now();
    let action: RuleAction | null = null;
    let underSinceMs: number | null = null;
    const whole = P.combo ? P.tiers.tight : null;
    if (rule.combo) {
      if (!rule.combo.stop || !rule.combo.armed || !whole) return;
      const step = comboStopStep(rule.combo.stop, whole.cashNowCents, nowMs, store.under.get(rule.id) ?? null, memberRuleSettings.holdMs);
      underSinceMs = step.underSinceMs;
      // the order asks for everything the venue's request is for, and takes no less than the floor
      if (step.fire) action = { kind: "stop", contracts: whole.soldContracts, limitPriceCents: whole.limitPriceCents, expectCents: comboFloorOf(whole.cashNowCents), bidCents: P.bestBidCents ?? 0 };
    } else {
      const step = ruleStep(rule, { bids: bidLevels(P.market), asks: askLevels(P.market) }, nowMs, store.under.get(rule.id) ?? null, memberRuleSettings.holdMs);
      underSinceMs = step.underSinceMs;
      action = step.action;
    }
    if (!action) {
      if (underSinceMs === null) store.under.delete(rule.id);
      return;
    }
    let clientOrderId = clientOrderIdFor("rule", rule.ticker);
    let limitPriceCents = action.limitPriceCents;
    let requested = action.contracts;
    let comboSale: MemberComboSale | undefined;
    const tryLine = { kind: action.kind, contracts: action.contracts, limitPriceCents: action.limitPriceCents };
    const noFill = (note: string) => {
      const after = store.tried(rule.id, new Date().toISOString(), { ...tryLine, note });
      if (after && after.tries >= ruleMaxTries(P.live)) endMemberRule(after, "not_filled");
    };
    let outcome: OrderOutcome;
    try {
      if (P.combo && whole) {
        const r = await comboLockOrder(rule.member, rule.ticker, P, whole, { rfqId: P.combo.request.rfqId, amount: priceString(action.expectCents) });
        if (!r.ok) {
          memberPositionsCache.delete(rule.member);
          const code = String(r.body.code ?? "error");
          // a price that moved or lapsed under the accept is the next read's to take; anything else the venue refused is a try
          if (code !== "price_moved" && code !== "quote_lapsed" && code !== "combo_waiting") noFill(`venue refused: ${code}`);
          return;
        }
        ({ outcome, limitPriceCents, requested, clientOrderId, combo: comboSale } = r);
      } else {
        outcome = await executeLimitOrder(
          memberSessions!.client(rule.member),
          { action: "sell", market_id: P.pos.marketId, order_type: "limit", price: priceString(action.limitPriceCents), quantity: String(action.contracts), client_order_id: clientOrderId },
          memberOrderOptsFor(P.live, P.inPlayDelaySec),
        );
      }
    } catch (err) {
      memberPositionsCache.delete(rule.member);
      noFill(`venue refused: ${String(memberRefusal(err).body.code ?? "error")}`);
      return;
    }
    memberPositionsCache.delete(rule.member);
    memberBalanceCache.delete(rule.member);
    const stillOpen = memberOrderLeftOpen(`rule ${rule.ticker}`, rule.member, outcome);
    if (outcome.filled <= 0) {
      noFill(outcome.note ?? outcome.status ?? "no fill");
      // an order the venue would not confirm cancelled may still fill: the rule sends no other
      if (stillOpen.leftOpen) endMemberRule(rule, "not_filled");
      return;
    }
    const sale = saleRecordOf(outcome, { marketId: P.pos.marketId, positionContracts: P.venueContracts, maxPriceMicro: P.maxPriceMicro, limitPriceCents, clientOrderId, requested });
    const at = new Date().toISOString();
    const comboStop = rule.combo?.stop ?? null;
    const atCents = comboStop
      ? centsPerDollarOf(mulDiv(comboStop.atCashCents, MICRO_PER_CENT, Math.max(1, Math.floor(rule.venueContracts)), "down"), rule.maxPriceMicro, "down")
      : action.kind === "back"
        ? (rule.back?.atCents ?? action.bidCents)
        : (rule.stop?.atCents ?? action.bidCents);
    const record = memberSaleOpenRecord(P, sale, {
      at,
      ticker: rule.ticker,
      filled: outcome.filled,
      ...(comboSale ? { tier: "tight" as const, combo: comboSale } : {}),
      compared: { at, ok: false, reason: "rule", sent: false },
      result: null,
      holder,
      memberRule: { id: rule.id, kind: action.kind === "back" ? "stake_back" : "stop_loss", setAt: rule.setAt, atCents, ...(comboStop ? { atCashCents: comboStop.atCashCents } : {}) },
    });
    const written = appendOrAlert(record, ownLedger);
    try {
      store.ran(rule.id, { kind: action.kind, at, requestedContracts: requested, filledContracts: outcome.filled, cashCents: sale.cashNowCents, orderId: sale.orderId ?? null });
    } catch (err) {
      void alerter({ kind: "ledger_write_failed", message: `rule ${rule.id} ran (order ${sale.orderId ?? "unknown"}) and could not be appended to ${memberRulesPath}: ${String(err instanceof Error ? err.message : err)}` });
    }
    if (!written) console.warn(`[member rules] ${rule.id} filled ${outcome.filled} on ${rule.ticker} (order ${sale.orderId ?? "unknown"}) and the lock line could not be written`);
  } finally {
    lockInFlight.delete(flight);
  }
}

/** the refusals of a ticket's price that cost the venue nothing to give again: a pause, firms yet to answer, a pick in play where locks are pre-game only */
const COMBO_STOP_ASK_AGAIN = new Set(["combo_waiting", "market_suspended", "market_not_active"]);
/** the first wait after the venue would not price a ticket for its stop (memberRules.comboStopRetryMs); a test wires a shorter one */
let comboStopFirstRetryMs: number = COMBO_STOP_RETRY_MS.first;

/**
 * A ticket's stop, one look: the firms' cash out for the whole ticket (the request already open on
 * it, or a new one) against the level. The amount has to stay at or under the level for the hold
 * before the order goes; no answer from the firms is not a price, and starts the hold again.
 * A stop not yet armed (set with no amount to read) takes its first amount here: over the level
 * arms it, on the record; at the level or under it ends the rule unrun, and the ticket stays.
 * A request the venue would not take (it is not pricing the ticket, its desk is busy, the read
 * failed) is asked again after a wait that doubles to a minute, not on every read.
 */
async function memberComboStopLook(rule: MemberRule, nowMs: number, worthCents: number | null): Promise<void> {
  const store = memberRuleStore();
  const stop = rule.combo?.stop;
  if (!stop) return;
  // a tap on the ticket is at the venue right now: its order is not raced
  if (lockInFlight.has(inFlightKey(rule.holder, rule.ticker))) return;
  const priced = await memberPriced(rule.member, rule.ticker, rule.contracts, rule.entryCents, false, { ask: true, waitMs: comboWaits.ruleMs });
  const whole = priced.ok ? priced.priced.tiers.tight : null;
  if (!priced.ok || !whole) {
    store.under.delete(rule.id);
    if (!priced.ok) {
      ruleRefused(rule, priced.body);
      if (rule.state === "watching" && !COMBO_STOP_ASK_AGAIN.has(String(priced.body.code ?? ""))) {
        const misses = (store.unpriced.get(rule.id)?.misses ?? 0) + 1;
        store.unpriced.set(rule.id, { misses, notBeforeMs: Date.now() + comboStopRetryMs(misses, comboStopFirstRetryMs) });
      }
    }
    return;
  }
  store.unpriced.delete(rule.id);
  if (worthCents !== null && worthCents > 0) store.seen.set(rule.id, { cashCents: whole.cashNowCents, worthCents });
  if (!rule.combo?.armed) {
    const first = comboStopFirstRead(stop, whole.cashNowCents);
    // already at the level: the stop never runs. Stake back, when the rule is that too, stays on its own
    if (first === "already_met" && !rule.combo?.lastPick) return endMemberRule(rule, "stop_met");
    try {
      if (first === "already_met") store.stopOff(rule.id, new Date(nowMs).toISOString(), whole.cashNowCents);
      else store.armed(rule.id, new Date(nowMs).toISOString(), whole.cashNowCents);
    } catch (err) {
      // not on the record, so neither armed nor off: the next look reads the amount again
      void alerter({ kind: "ledger_write_failed", message: `could not append the first read of rule ${rule.id}'s stop to ${memberRulesPath}: ${String(err instanceof Error ? err.message : err)}` });
      return;
    }
    if (first === "already_met") return;
  }
  const step = comboStopStep(stop, whole.cashNowCents, nowMs, store.under.get(rule.id) ?? null, memberRuleSettings.holdMs);
  if (step.underSinceMs === null) store.under.delete(rule.id);
  else store.under.set(rule.id, step.underSinceMs);
  if (step.fire) await memberRuleFire(rule);
}

/**
 * STAKE BACK AT THE LAST PICK, the order: the ticket is down to one pick and the rest have won, so
 * the other club in that last game is bought in the member's own account, sized to return what
 * the ticket cost if the last pick misses (memberRules.coverOrderOf). The same reads and the same
 * limit buy as the cover by hand (memberCoverMarket, executeLimitOrder), and the same line, with
 * the rule on it. It needs the balance: short of it, or over the most one buy here may be, the
 * rule ends and says so. Offers that do not fund it are looked at again; they are not a try.
 */
async function memberRuleCoverFire(rule: MemberRule): Promise<void> {
  const store = memberRuleStore();
  const holder = rule.holder;
  const VN = VENUE_NAMES[MEMBER_VENUE];
  // the guard the cover by hand takes, and the ticket's own: neither a tap on the cover nor a lock of the ticket is raced
  const flights = [inFlightKey(holder, `cover:${rule.ticker}`), inFlightKey(holder, rule.ticker)];
  if (flights.some((f) => lockInFlight.has(f))) return;
  for (const f of flights) lockInFlight.add(f);
  const later = () => store.notBefore.set(rule.id, Date.now() + COVER_RULE_RETRY_MS);
  try {
    const standing = termsStanding(TERMS, TERMS.required && holder !== null ? loadTermsAcceptances(TERMS_PATH) : [], holder);
    if (standing.asked && !standing.accepted) return endMemberRule(rule, "terms");
    const cm = await memberCoverMarket(rule.member, rule.ticker, true);
    if (!cm.ok) {
      const code = String(cm.body.code ?? "");
      if (code === "not_held") endMemberRule(rule, "position_changed");
      else if (code === "combo_missed" || code === "market_not_active") endMemberRule(rule, "game_over");
      else if (code === "member_not_connected") endMemberRule(rule, "disconnected");
      else later();
      return;
    }
    const M = cm.cover;
    if (contractHundredths(M.pos.contracts) !== contractHundredths(rule.contracts)) return endMemberRule(rule, "position_changed");
    // the member already holds the other club for everything the ticket pays: it was done by hand
    if (M.cap <= 0) return endMemberRule(rule, "locked");
    const order = coverOrderOf(askLevels(M.market), rule.costCents, M.maxPriceMicro, M.cap);
    if (!order) return void later();
    if (order.maxCostCents > memberBuy.maxOrderCents) return endMemberRule(rule, "over_cap");
    if (M.availableCents !== null && order.maxCostCents > M.availableCents) return endMemberRule(rule, "balance");
    const clientOrderId = clientOrderIdFor("rule", rule.ticker);
    const noFill = (note: string) => {
      const after = store.tried(rule.id, new Date().toISOString(), { kind: "cover", contracts: order.contracts, limitPriceCents: order.limitPriceCents, note });
      if (after && after.tries >= ruleMaxTries(M.live)) endMemberRule(after, "not_filled");
      else later();
    };
    let outcome: OrderOutcome;
    try {
      outcome = await executeLimitOrder(
        memberSessions!.client(rule.member),
        { action: "buy", market_id: M.market.market_id, order_type: "limit", price: priceString(order.limitPriceCents), quantity: String(order.contracts), client_order_id: clientOrderId },
        memberOrderOptsFor(M.live, M.inPlayDelaySec),
      );
    } catch (err) {
      const code = String(memberRefusal(err).body.code ?? "error");
      // the venue's own word that the balance does not cover it ends the rule the same way
      if (code === "insufficient_balance") return endMemberRule(rule, "balance");
      noFill(`venue refused: ${code}`);
      return;
    }
    memberPositionsCache.delete(rule.member);
    memberBalanceCache.delete(rule.member);
    const stillOpen = memberOrderLeftOpen(`rule ${rule.ticker} (stake back at the last pick)`, rule.member, outcome);
    if (outcome.filled <= 0) {
      noFill(outcome.note ?? outcome.status ?? "no fill");
      if (stillOpen.leftOpen) endMemberRule(rule, "not_filled");
      return;
    }
    const at = new Date().toISOString();
    const record = buyRecordOf(outcome, {
      at,
      holder: rule.member,
      venue: MEMBER_VENUE,
      ticker: M.market.market_id,
      league: M.game.league,
      side: M.game.side,
      event: M.game.event,
      eventTimeIso: M.game.eventTimeIso,
      marketId: M.market.market_id,
      maxPriceMicro: M.maxPriceMicro,
      spendCents: order.maxCostCents,
      limitPriceCents: order.limitPriceCents,
      clientOrderId,
      requested: order.contracts,
      cover: { comboMarketId: M.pos.marketId, combo: M.combo, leg: M.game.legSide, rule: { id: rule.id, setAt: rule.setAt } },
    });
    try {
      appendMemberBuy(MEMBER_BUYS_PATH, record);
    } catch (err) {
      void alerter({ kind: "ledger_write_failed", message: `could not append the stake back at the last pick of ${rule.ticker} for ${rule.member} to ${MEMBER_BUYS_PATH}: ${String(err instanceof Error ? err.message : err)}; the member's order on ${VN} stands (order ${record.orderId ?? "unknown"})` });
    }
    try {
      store.ran(rule.id, { kind: "cover", at, requestedContracts: order.contracts, filledContracts: outcome.filled, cashCents: 0, orderId: record.orderId ?? null, side: M.game.side, spentCents: record.costCents, paysCents: record.payoutCents });
    } catch (err) {
      void alerter({ kind: "ledger_write_failed", message: `rule ${rule.id} ran (order ${record.orderId ?? "unknown"}) and could not be appended to ${memberRulesPath}: ${String(err instanceof Error ? err.message : err)}` });
    }
  } finally {
    for (const f of flights) lockInFlight.delete(f);
  }
}

let memberRulesTicking = false;
/**
 * ONE READ of every watched market, member by member (one venue call each, as the member), and
 * the order of any rule whose level is met. Reads only while something is watched. A read that
 * fails is the next read's to make; a game the venue says is over, or a watch past its life, ends
 * the rule. A ticket's picks are read with the singles, in the same call; the venue's firms are
 * asked for the ticket's cash out only when those picks' prices put it near its stop, or cannot
 * say. Runs on a timer in the service (MEMBER_APP_RULES_TICK_MS); never two reads at once. The
 * orders are not part of the read: one resting at the venue (during a game, for its in-play delay)
 * does not hold up the next read of every other rule. A rule with a look or an order still out is
 * left alone until it comes back (ruleBusy). The call itself resolves once its own orders have.
 */
export async function memberRulesTick(nowMs: number = Date.now()): Promise<void> {
  if (!memberRulesOn() || memberRulesTicking) return;
  if (!memberRuleStoreInst && !existsSync(memberRulesPath)) return;
  memberRulesTicking = true;
  const fires: Array<Promise<void>> = [];
  try {
    const store = memberRuleStore();
    const fire = (r: MemberRule, go: () => Promise<void>) => {
      ruleBusy.add(r.id);
      fires.push(
        go()
          .catch((err) => console.warn(`[member rules] ${r.id} on ${r.ticker}: ${String(err instanceof Error ? err.message : err)}`))
          .finally(() => ruleBusy.delete(r.id)),
      );
    };
    const byMember = new Map<string, MemberRule[]>();
    for (const r of store.watching()) byMember.set(r.member, [...(byMember.get(r.member) ?? []), r]);
    for (const [member, rules] of byMember) {
      if (!memberSessions!.state(member).connected) {
        for (const r of rules) endMemberRule(r, "disconnected");
        continue;
      }
      const live = rules.filter((r) => {
        // its look or its order from an earlier read is still out
        if (ruleBusy.has(r.id)) return false;
        if (nowMs <= r.untilMs) return true;
        endMemberRule(r, "expired");
        return false;
      });
      if (live.length === 0) continue;
      // a ticket's picks and where each stands come with the member's positions (read again when the last read is stale)
      let positions: MemberHolderPosition[] | null = null;
      if (live.some((r) => r.combo)) {
        try {
          positions = await refreshMemberPositions(member, false);
        } catch {
          positions = null;
        }
      }
      const ticketOf = (r: MemberRule) => positions?.find((p) => p.marketId === r.marketId) ?? null;
      const ids = new Set<string>();
      for (const r of live) {
        if (r.state !== "watching") continue;
        if (!r.combo) ids.add(r.marketId);
        else if (r.combo.stop) for (const l of ticketOf(r)?.legs ?? []) if (l.marketId && (l.state === "pending" || l.state === "live")) ids.add(l.marketId);
      }
      let markets: RawOutcomeMarket[] = [];
      if (ids.size > 0) {
        try {
          markets = await memberSessions!.client(member).markets([...ids]);
        } catch {
          continue;
        }
      }
      for (const r of live) {
        // the read of the positions may have ended it (the position changed)
        if (r.state !== "watching") continue;
        if (r.combo) {
          const pos = ticketOf(r);
          if (!pos) continue;
          const legs = pos.legs ?? [];
          if (!comboTicketLive(pos)) {
            endMemberRule(r, "game_over");
            continue;
          }
          // stake back first: once it has run the stake is covered, and the stop goes with it
          if (r.combo.lastPick && coverableLeg(pos)) {
            if ((store.notBefore.get(r.id) ?? 0) <= Date.now()) fire(r, () => memberRuleCoverFire(r));
            continue;
          }
          if (!r.combo.stop || !comboRfqLive()) continue;
          // the venue would not price the ticket a moment ago: not asked again before its wait is up
          if ((store.unpriced.get(r.id)?.notBeforeMs ?? 0) > Date.now()) continue;
          const worth = comboWorthOf(
            pos.payoutCents,
            legs.map((l) => {
              const m = l.marketId ? markets.find((x) => x.market_id === l.marketId) : undefined;
              return { state: l.state, bidMicro: m ? (bidLevels(m)[0]?.priceMicro ?? null) : null, maxPriceMicro: m ? maxPriceMicroOf(m) : null };
            }),
          );
          // a stop still to be armed needs the firms' amount whatever the picks say; an armed one only when the ticket is near its
          // level, the picks' prices read as the firms last paid against them (an armed stop with nothing read yet asks once)
          const seen = store.seen.get(r.id) ?? null;
          if (r.combo.armed && seen && !comboStopNear(r.combo.stop, comboWorthScaled(worth, seen))) {
            store.under.delete(r.id);
            continue;
          }
          fire(r, () => memberComboStopLook(r, nowMs, worth));
          continue;
        }
        const m = markets.find((x) => x.market_id === r.marketId);
        if (!m) continue;
        const words = `${m.status ?? ""} ${m.event_status ?? ""}`.toLowerCase();
        if (OVER_WORDS.test(words)) {
          endMemberRule(r, "game_over");
          continue;
        }
        // a pause at a score or a review is not a price: the stop's hold starts again after it
        if (m.trading === false || /suspend/.test(words)) {
          store.under.delete(r.id);
          continue;
        }
        const step = ruleStep(r, { bids: bidLevels(m), asks: askLevels(m) }, nowMs, store.under.get(r.id) ?? null, memberRuleSettings.holdMs);
        if (step.underSinceMs === null) store.under.delete(r.id);
        else store.under.set(r.id, step.underSinceMs);
        // the orders go out side by side: one member's wait at the venue never holds up another's
        if (step.action) fire(r, () => memberRuleFire(r));
      }
    }
  } finally {
    memberRulesTicking = false;
  }
  await Promise.all(fires);
}

/** The buy-back priced from the member's venue's offers: the contracts sold at the lock, bought again at the walked price. */
async function memberBuyBackPriced(holder: string | null, lock: ShadowPosition): Promise<{ ok: true; member: string; market: RawOutcomeMarket; maxPriceMicro: number; bb: NonNullable<ReturnType<typeof quoteBuyBack>>; midCents: number | null; sale: MemberSaleRecord } | { ok: false; status: number; body: Record<string, unknown> }> {
  const sale = lock.memberSale;
  if (!sale) return { ok: false, status: 409, body: { ok: false, error: "no_sale", code: "no_sale", message: "This lock has nothing to buy back." } };
  const member = memberKeyOf(holder);
  if (!memberSessions) return { ok: false, status: 404, body: { ok: false, error: "member_app_off", code: "member_app_off", message: "The member app is not configured on this service." } };
  if (!memberSessions.state(member).connected) return { ok: false, status: 409, body: { ok: false, error: "member_not_connected", code: "member_not_connected", message: `Connect your ${VENUE_NAMES[MEMBER_VENUE]} account first.` } };
  let market: RawOutcomeMarket | undefined;
  try {
    market = (await memberSessions.client(member).markets([sale.marketId]))[0];
  } catch (err) {
    return { ok: false, ...memberRefusal(err) };
  }
  if (!market) return { ok: false, status: 502, body: { ok: false, error: "venue_refused", code: "venue_refused", message: `${VENUE_NAMES[MEMBER_VENUE]} did not describe the market.` } };
  const maxPriceMicro = maxPriceMicroOf(market);
  const want = venueContractsOf(sale.soldContracts, maxPriceMicro);
  const asks = askLevels(market);
  const bb = quoteBuyBack(asks, want, maxPriceMicro);
  if (!bb) return { ok: false, status: 200, body: { ok: false, code: "no_offers", message: `${VENUE_NAMES[MEMBER_VENUE]} shows no offers on this market right now; the contracts you locked cannot be bought back.` } };
  const bids = bidLevels(market);
  // the middle of the book per $1 of payout, to the nearest cent: a yardstick for what crossing cost, not money
  const midCents = bids[0] && asks[0] ? mulDiv(bids[0].priceMicro + asks[0].priceMicro, 100, 2 * maxPriceMicro, "nearest") : null;
  return { ok: true, member, market, maxPriceMicro, bb, midCents, sale };
}

/**
 * The member's view of leaving early, before the tap (the quote) and after it (what filled): the
 * buy-back, the sale it undoes, what the round trip leaves in their balance with the position back
 * at its size, against staying to the floor and the cap. The same shape both times.
 */
function memberUnwindViewOf(lock: ShadowPosition, sale: MemberSaleRecord, bb: { wantContracts: number; contracts: number; limitPriceCents: number; avgPriceCents: number; costCents: number; depthLimited?: boolean }, maxPriceMicro: number, midCents: number | null) {
  // bb counts the venue's contracts; the view speaks in our $1 contracts, as the buy-back record does (buyBackRecordOf)
  const own = (venueContracts: number): number => ownContracts(decimalUnits(venueContracts, 3, "down") ?? 0, maxPriceMicro, "down");
  const bought = own(bb.contracts);
  return {
    route: "member_sale" as const,
    venue: MEMBER_VENUE,
    venueName: VENUE_NAMES[MEMBER_VENUE],
    contracts: lock.contracts,
    buyBack: { wantContracts: own(bb.wantContracts), contracts: bought, limitPriceCents: bb.limitPriceCents, avgPriceCents: bb.avgPriceCents, costCents: bb.costCents, depthLimited: bb.depthLimited ?? false },
    cashNowCents: sale.cashNowCents,
    soldContracts: sale.soldContracts,
    /** the sale less the buy-back: what the round trip leaves in the member's balance */
    protectedAtCloseCents: sale.cashNowCents - bb.costCents,
    nakedAtCloseCents: 0,
    closeNetCents: sale.cashNowCents - bb.costCents,
    creditCents: 0,
    yesMidCents: midCents,
    protectedAtMidCents: midCents !== null ? sale.cashNowCents - centsOf(midCents, bought) : null,
    stayFloorCents: sale.floorTotalCents,
    stayCapCents: sale.capTotalCents,
  };
}

/** The member's settlement on their venue for the sale's market, best effort: null when not connected, unread or none yet. */
async function memberSettlementOf(holder: string | null, sale: MemberSaleRecord) {
  const member = memberKeyOf(holder);
  if (!memberSessions || !memberSessions.state(member).connected) return null;
  try {
    const rows = await memberSessions.client(member).settlements([sale.marketId]);
    const s = rows.find((r) => r.market_id === sale.marketId);
    return s ? { type: s.type, closingPrice: s.closing_price, quantity: s.quantity, fee: s.fee, grossPnl: s.gross_pnl, realizedPnl: s.realized_pnl, time: s.time } : null;
  } catch {
    return null;
  }
}

/**
 * A MEMBER'S LEAVE: price the buy-back again at the tap, send the buy as one limit order at the
 * walked price, wait briefly, cancel the rest, read the fills. The close line is written from the
 * fills: the sale less what the buy-back cost is what the round trip left in the member's balance;
 * a partial buy-back is written as such (the rest stays sold). No fill writes nothing.
 */
async function memberUnwind(res: ServerResponse, holder: string | null, lock: ShadowPosition, ownLedger: string, atIso: string): Promise<void> {
  const bp = await memberBuyBackPriced(holder, lock);
  if (!bp.ok) {
    sendJson(res, bp.status, { at: atIso, ticker: lock.ticker, ...bp.body });
    return;
  }
  const clientOrderId = clientOrderIdFor("leave", lock.ticker);
  let outcome: OrderOutcome;
  try {
    outcome = await executeLimitOrder(
      memberSessions!.client(bp.member),
      { action: "buy", market_id: bp.sale.marketId, order_type: "limit", price: priceString(bp.bb.limitPriceCents), quantity: String(bp.bb.contracts), client_order_id: clientOrderId },
      // a buy-back during the game waits out the venue's in-play hold too
      memberOrderOptsFor(marketLive(bp.market, Date.parse(lock.eventTimeIso), Date.now()), inPlayDelaySecOf(bp.market)),
    );
  } catch (err) {
    const r = memberRefusal(err);
    sendJson(res, r.status, { at: atIso, ticker: lock.ticker, ...r.body });
    return;
  }
  memberPositionsCache.delete(bp.member);
  const stillOpen = memberOrderLeftOpen(`leave ${lock.ticker}`, bp.member, outcome);
  if (outcome.filled <= 0) {
    sendJson(res, 200, { ok: false, at: atIso, ticker: lock.ticker, code: "not_filled", message: withLeftOpen(`${VENUE_NAMES[MEMBER_VENUE]}'s offers moved before the order reached them; nothing was bought back and the lock stands.`, stillOpen), ...stillOpen, order: { id: outcome.orderId, status: outcome.status, note: outcome.note } });
    return;
  }
  const back = buyBackRecordOf(outcome, { maxPriceMicro: bp.maxPriceMicro, limitPriceCents: bp.bb.limitPriceCents, clientOrderId, requested: bp.bb.contracts });
  const at = new Date().toISOString();
  const protectedAtCloseCents = bp.sale.cashNowCents - back.costCents;
  const protectedAtMidCents = bp.midCents !== null ? bp.sale.cashNowCents - centsOf(bp.midCents, back.boughtContracts) : null;
  const ok = appendOrAlert(
    {
      type: "close",
      at,
      ticker: lock.ticker,
      priced: true,
      source: "unwind",
      hedgeSent: false,
      yesMidCents: bp.midCents,
      yesFillCents: back.avgPriceCents,
      positionProceedsCents: 0,
      hedgeProceedsCents: 0,
      feesCents: back.feeCents ?? 0,
      protectedAtCloseCents,
      protectedAtMidCents,
      unwindFrictionCents: protectedAtMidCents !== null ? protectedAtMidCents - protectedAtCloseCents : null,
      memberBuyBack: back,
    },
    ownLedger,
  );
  if (!ok) {
    sendJson(res, 500, { ok: false, error: "ledger_write_failed", message: `The record could not be written; your buy-back on ${VENUE_NAMES[MEMBER_VENUE]} stands (order ${back.orderId ?? "unknown"}).`, memberBuyBack: back });
    return;
  }
  const closed = loadShadowPositions(ownLedger).find((p) => p.ticker === lock.ticker)!;
  sendJson(res, 200, {
    ok: true,
    at,
    ticker: lock.ticker,
    ...(holder ? { holder } : {}),
    status: closed.status,
    route: "member_sale",
    unwind: memberUnwindViewOf(lock, bp.sale, { wantContracts: bp.bb.wantContracts, contracts: outcome.filled, limitPriceCents: bp.bb.limitPriceCents, avgPriceCents: back.avgPriceCents, costCents: back.costCents, depthLimited: back.boughtContracts < back.requestedContracts }, bp.maxPriceMicro, bp.midCents),
    memberBuyBack: back,
    partial: back.boughtContracts < back.requestedContracts,
    ...stillOpen,
    hedge: { sent: false, note: "no hedge on a direct lock; the contracts were bought back in your own account" },
    cash: [],
  });
}

/** What a member's buy is priced from: the game, the venue's market and its offers as they stand, what the amount named buys of them. */
interface MemberBuyPriced {
  member: string;
  ticker: string;
  market: RawOutcomeMarket;
  maxPriceMicro: number;
  quote: BuyQuote;
  game: { league: string; side: string; opponent: string | null; event: string; eventTimeIso: string };
  /** what the member's venue balance has free, cents; null when the venue did not say (a grant without balance.read) */
  availableCents: number | null;
  /** what a Max floor lock on the bought contracts would bring in at the venue's bids as they stand, cents; null with no bids */
  lockFloorCents: number | null;
  /** the game is on (only with MEMBER_APP_IN_PLAY); the venue's hold on an order placed during it, seconds */
  live: boolean;
  inPlayDelaySec: number;
}

type MemberBuyPricedResult = { ok: true; priced: MemberBuyPriced } | { ok: false; status: number; body: Record<string, unknown> };

/**
 * Price a member's buy of one side (memberBuy.ts): refuse before the book is read when the ticket
 * is off, the account is not connected, the side is not one the Games tab lists (ours and the
 * venue's; outside the pre-game cutoff where buying is pre-game only) or is already held; then
 * the venue's market read fresh, refused when the game is over or paused, or is on where buying
 * is pre-game only; then what the amount named buys of the offers, and whether the balance covers
 * the most the order can cost. Nothing is sent here.
 */
async function memberBuyPriced(member: string, ticker: string, spendCents: number, fresh: boolean): Promise<MemberBuyPricedResult> {
  const VN = VENUE_NAMES[MEMBER_VENUE];
  const no = (status: number, code: string, message: string, more: Record<string, unknown> = {}): MemberBuyPricedResult => ({ ok: false, status, body: { ok: false, error: code, code, message, ...more } });
  if (!memberSessions) return no(404, "member_app_off", "The member app is not configured on this service.");
  if (!memberBuy.on) return no(404, "member_buy_off", `Buying is not switched on here; buy on ${VN} and it lands in your portfolio.`);
  if (!memberSessions.state(member).connected) return no(409, "member_not_connected", `Connect your ${VN} account first.`);
  const { rows, byTicker } = await memberListedMarkets(member);
  const row = rows.find((r) => r.ticker === ticker);
  if (!row || !row.startIso) {
    const any = (await listGameMarketsFn!()).find((r) => r.ticker === ticker);
    if (any?.protectable && any.startIso) return no(200, "market_too_close_to_start", `This game starts too soon to buy here (the list closes ${protectCutoffMinutes} minutes before the start).`);
    return no(200, "not_offered", "This side isn't on the Games list.");
  }
  const hit = byTicker.get(ticker);
  if (!hit) return no(200, "not_offered", `${VN} doesn't list this side right now.`);
  let positions: MemberHolderPosition[];
  try {
    positions = await refreshMemberPositions(member, fresh);
  } catch (err) {
    return { ok: false, ...memberRefusal(err) };
  }
  if (positions.some((p) => p.ticker === ticker)) return no(200, "already_held", "You already hold this side; it is on Portfolio with its Lock in line.");
  let market: RawOutcomeMarket | undefined;
  let availableCents: number | null = null;
  try {
    market = (await memberSessions.client(member).markets([hit.market.market_id]))[0];
    availableCents = (await memberAccount(member, fresh)).balance?.availableCents ?? null;
  } catch (err) {
    return { ok: false, ...memberRefusal(err) };
  }
  if (!market) return no(502, "venue_refused", `${VN} did not describe the market.`);
  const startMs = Date.parse(row.startIso);
  const statusWords = `${market.status ?? ""} ${market.event_status ?? ""}`.toLowerCase();
  if (!Number.isFinite(startMs) || OVER_WORDS.test(statusWords)) return no(200, "market_not_active", `This game is over; ${VN} is settling it.`);
  const live = marketLive(market, startMs, Date.now());
  if (live && !memberInPlay) return no(200, "market_not_active", "This game has started; buying here is before the game only.");
  if (market.trading === false || /suspend/.test(statusWords)) return no(200, "market_suspended", `${VN} has paused this market for the moment; try again in a few seconds.`);
  const maxPriceMicro = maxPriceMicroOf(market);
  const q = quoteBuy(askLevels(market), spendCents, maxPriceMicro);
  if (!q.ok) {
    if (q.why === "too_small") return no(200, "too_small", `The least that buys one contract of this side right now is ${usdWords(q.leastCents)}.`, { leastCents: q.leastCents });
    return no(200, "no_offers", `${VN} shows no offers on this side right now; there is nothing to buy at.`);
  }
  if (availableCents !== null && q.quote.maxCostCents > availableCents)
    return no(200, "insufficient_balance", `Your ${VN} balance has ${usdWords(availableCents)} available; this order can cost up to ${usdWords(q.quote.maxCostCents)}.`, { availableCents, maxCostCents: q.quote.maxCostCents });
  const club = winnerClubOf(market);
  const tight = quoteSaleTiers({ positionContracts: q.quote.venueContracts, maxPriceMicro, bids: bidLevels(market) }).tight;
  return {
    ok: true,
    priced: {
      member,
      ticker,
      market,
      maxPriceMicro,
      quote: q.quote,
      game: { league: row.league, side: club?.name ?? row.sideName, opponent: club?.opponent ?? null, event: (market.event_title ?? "").trim() || row.title, eventTimeIso: row.startIso },
      availableCents,
      lockFloorCents: tight && !tight.depthLimited ? tight.cashNowCents : null,
      live,
      inPlayDelaySec: live ? inPlayDelaySecOf(market) : 0,
    },
  };
}

/** The buy as the page shows it before the tap: what the amount buys, the most it can cost, what it pays, and what a lock right after would keep. */
const memberBuyViewOf = (P: MemberBuyPriced) => ({
  ticker: P.ticker,
  venue: MEMBER_VENUE,
  venueName: VENUE_NAMES[MEMBER_VENUE],
  league: P.game.league,
  side: P.game.side,
  opponent: P.game.opponent,
  event: P.game.event,
  eventTimeIso: P.game.eventTimeIso,
  ...P.quote,
  availableCents: P.availableCents,
  lockFloorCents: P.lockFloorCents,
  ...(P.live ? { live: true, inPlayDelaySec: P.inPlayDelaySec } : {}),
  // the rule that can be asked for with the buy, from the cost shown: the levels are set again from what the fills cost (memberRuleAfterBuy)
  ...(memberRulesOn() ? { rulePlan: rulePlanView({ venueContracts: P.quote.venueContracts, costCents: P.quote.costCents, maxPriceMicro: P.maxPriceMicro }, bidLevels(P.market)[0]?.priceMicro ?? null) } : {}),
});

/**
 * A MEMBER'S BUY: price again at the tap; if the book no longer gives what the member was shown,
 * send nothing and answer with the new price; otherwise send the order shown, one limit buy, wait
 * briefly (through the venue's hold when the game is on), cancel the rest, read the fills. The
 * line is written from the fills (a partial fill is a smaller buy; no fill writes nothing). The
 * member's order stands whether or not our line could be written: the line is our count of what
 * this page originated, not the member's position.
 */
async function memberBuyNow(res: ServerResponse, holder: string | null, ticker: string, spendCents: number, shown: { venueContracts: number; limitPriceCents: number }, atIso: string, ruleAsk: RuleAsk | null = null, ownLedger: string = lockLedgerPathFor(holder)): Promise<void> {
  const VN = VENUE_NAMES[MEMBER_VENUE];
  const member = memberKeyOf(holder);
  const bp = await memberBuyPriced(member, ticker, spendCents, true);
  if (!bp.ok) {
    sendJson(res, bp.status, { at: atIso, ticker, ...bp.body });
    return;
  }
  const P = bp.priced;
  if (!buyStillGood(shown, P.quote)) {
    sendJson(res, 200, { ok: false, at: atIso, ticker, code: "price_moved", message: `${VN}'s offers moved since the price was shown; nothing was sent. Here is the price now.`, buy: memberBuyViewOf(P) });
    return;
  }
  const maxCostCents = shown.venueContracts * shown.limitPriceCents;
  if (maxCostCents > spendCents) {
    sendJson(res, 400, { ok: false, at: atIso, ticker, error: "bad_request", code: "bad_request", message: "The order shown costs more than the amount named; nothing was sent." });
    return;
  }
  const clientOrderId = clientOrderIdFor("buy", ticker);
  let outcome: OrderOutcome;
  try {
    outcome = await executeLimitOrder(
      memberSessions!.client(member),
      { action: "buy", market_id: P.market.market_id, order_type: "limit", price: priceString(shown.limitPriceCents), quantity: String(shown.venueContracts), client_order_id: clientOrderId },
      memberOrderOptsFor(P.live, P.inPlayDelaySec),
    );
  } catch (err) {
    const r = memberRefusal(err);
    sendJson(res, r.status, { at: atIso, ticker, ...r.body });
    return;
  }
  memberPositionsCache.delete(member);
  memberBalanceCache.delete(member);
  const stillOpen = memberOrderLeftOpen(`buy ${ticker}`, member, outcome);
  if (outcome.filled <= 0) {
    const held = P.live && P.inPlayDelaySec > 0;
    sendJson(res, 200, {
      ok: false,
      at: atIso,
      ticker,
      code: "not_filled",
      message: withLeftOpen(held ? `${VN} held the order for its ${P.inPlayDelaySec}s in-play delay and the offers moved away before it could match; nothing was bought.` : `${VN}'s offers moved before the order reached them; nothing was bought.`, stillOpen),
      ...stillOpen,
      order: { id: outcome.orderId, status: outcome.status, note: outcome.note },
    });
    return;
  }
  const at = new Date().toISOString();
  const record = buyRecordOf(outcome, { at, holder: member, venue: MEMBER_VENUE, ticker, league: P.game.league, side: P.game.side, event: P.game.event, eventTimeIso: P.game.eventTimeIso, marketId: P.market.market_id, maxPriceMicro: P.maxPriceMicro, spendCents, limitPriceCents: shown.limitPriceCents, clientOrderId, requested: shown.venueContracts });
  let recorded = true;
  try {
    appendMemberBuy(MEMBER_BUYS_PATH, record);
  } catch (err) {
    recorded = false;
    void alerter({ kind: "ledger_write_failed", message: `could not append the member buy on ${ticker} for ${member} to ${MEMBER_BUYS_PATH}: ${String(err instanceof Error ? err.message : err)}; the member's order stands (order ${record.orderId ?? "unknown"})` });
  }
  // the rule asked for with the buy, set on what was bought; the buy stands whether or not it could be
  const ruled = ruleAsk ? await memberRuleAfterBuy(holder, ticker, ruleAsk, ownLedger) : {};
  sendJson(res, 200, {
    ok: true,
    at,
    ticker,
    ...(holder ? { holder } : {}),
    recorded,
    partial: record.boughtContracts < record.requestedContracts,
    ...stillOpen,
    ...ruled,
    buy: {
      venue: MEMBER_VENUE,
      venueName: VN,
      league: record.league,
      side: record.side,
      event: record.event,
      eventTimeIso: record.eventTimeIso,
      spendCents,
      requestedContracts: record.requestedContracts,
      boughtContracts: record.boughtContracts,
      limitPriceCents: record.limitPriceCents,
      avgPriceCents: record.avgPriceCents,
      costCents: record.costCents,
      ...(record.feeCents !== undefined ? { feeCents: record.feeCents } : {}),
      payoutCents: record.payoutCents,
      orderId: record.orderId,
      status: record.status,
      note: outcome.note,
    },
  });
}

// ---------------------------------------------------------------------------
// THE LAST PICK OF A COMBO, WITH THE TICKET LEFT OPEN (memberCover.ts)
//
// One pick left and every other one in: the member may buy the other club in that last game, in
// their own account, for an amount they name. The ticket stays open; if the last pick misses, the
// contracts bought pay. It is the buy ticket's order and the buy ticket's line, with the ticket it
// covers written on it. Nothing of ours is on either side.
// ---------------------------------------------------------------------------

/** The last pick of a ticket and the market that covers it, read fresh: everything a cover is priced from, before any amount is named. */
interface MemberCoverMarket {
  member: string;
  ticker: string;
  pos: MemberHolderPosition;
  /** the other club's market, read fresh: its offers are what the buy is priced from */
  market: RawOutcomeMarket;
  maxPriceMicro: number;
  /** the most contracts of the other club a cover may buy: one for each dollar the ticket pays, less what is already held (0 or less: nothing left to cover) */
  cap: number;
  game: { league: string; side: string; legSide: string; event: string; eventTimeIso: string };
  /** the ticket by its picks */
  combo: string;
  availableCents: number | null;
  /** what the member's holding of the other club already pays if it wins, cents */
  heldPayoutCents: number;
  canEndLevel: boolean;
  live: boolean;
  inPlayDelaySec: number;
}

interface MemberCoverPriced extends MemberCoverMarket {
  quote: CoverQuote;
}

type MemberCoverMarketResult = { ok: true; cover: MemberCoverMarket } | { ok: false; status: number; body: Record<string, unknown> };
type MemberCoverPricedResult = { ok: true; priced: MemberCoverPriced } | { ok: false; status: number; body: Record<string, unknown> };

/**
 * The market a ticket's last pick is covered on: refuse unless the ticket is held, live, with one
 * pick left and the rest in; read the ticket and the pick's market fresh (the pick's game has to
 * be the ticket's own last game, not over, and before its start unless locks are taken in play);
 * find the other club's market on the same event and read it fresh, with the balance. The cover
 * by hand prices an amount on it (memberCoverPriced); a stake back set on the ticket sizes its own
 * order on it (memberRuleCoverFire). Nothing is sent here.
 */
async function memberCoverMarket(member: string, ticker: string, fresh: boolean): Promise<MemberCoverMarketResult> {
  const VN = VENUE_NAMES[MEMBER_VENUE];
  const no = (status: number, code: string, message: string, more: Record<string, unknown> = {}): MemberCoverMarketResult => ({ ok: false, status, body: { ok: false, error: code, code, message, ...more } });
  if (!memberSessions) return no(404, "member_app_off", "The member app is not configured on this service.");
  if (!memberLastLegOn()) return no(404, "last_leg_off", "Keeping a combo open on its last pick is not switched on here.");
  if (!memberSessions.state(member).connected) return no(409, "member_not_connected", `Connect your ${VN} account first.`);
  let positions: MemberHolderPosition[];
  try {
    positions = await refreshMemberPositions(member, fresh);
  } catch (err) {
    return { ok: false, ...memberRefusal(err) };
  }
  const pos = comboPositionOf(positions, ticker);
  if (!pos) return no(409, "not_held", `Your ${VN} account holds no such combo.`);
  const legs = pos.legs ?? [];
  if (legs.some((l) => l.state === "lost")) return no(200, "combo_missed", "A leg missed; this ticket has settled its way.");
  const check = lastLegOf(legs);
  if (!check.ok) {
    if (check.why === "leg_void") return no(200, "leg_void", "A pick on this ticket was voided; this is offered only when every other pick has won.");
    if (check.why === "leg_unplaced") return no(200, "leg_unplaced", `${VN} does not say which game the last pick is on; nothing is offered on it.`);
    return no(200, "not_last_leg", "This is offered once one pick is left and every other pick has won.");
  }
  const leg = check.leg;
  const client = memberSessions.client(member);
  let ticket: RawOutcomeMarket | undefined;
  let legMarket: RawOutcomeMarket | undefined;
  try {
    const read = await client.markets([pos.marketId, leg.marketId as string]);
    ticket = read.find((m) => m.market_id === pos.marketId);
    legMarket = read.find((m) => m.market_id === leg.marketId);
  } catch (err) {
    return { ok: false, ...memberRefusal(err) };
  }
  if (!ticket || !legMarket) return no(502, "venue_refused", `${VN} did not describe the ticket.`);
  if (OVER_WORDS.test(`${ticket.status ?? ""} ${ticket.event_status ?? ""}`.toLowerCase()) || ticket.settled_at) return no(200, "market_not_active", `This ticket is over; ${VN} is settling it.`);
  // the ticket's own start is its last pick's on the wire: a pick placed on another night's game of the same club is not covered
  const legStartMs = legMarket.event_start ? Date.parse(legMarket.event_start) : NaN;
  const ticketStartMs = ticket.event_start ? Date.parse(ticket.event_start) : NaN;
  if (!Number.isFinite(legStartMs) || (Number.isFinite(ticketStartMs) && Math.abs(ticketStartMs - legStartMs) > 3 * 3_600_000)) return no(200, "leg_unplaced", `${VN} does not say which game the last pick is on; nothing is offered on it.`);
  const legWords = `${legMarket.status ?? ""} ${legMarket.event_status ?? ""}`.toLowerCase();
  if (OVER_WORDS.test(legWords) || legMarket.settled_at) return no(200, "market_not_active", `The last game is over; ${VN} is settling the ticket.`);
  const live = marketLive(legMarket, legStartMs, Date.now());
  if (live && !memberInPlay) return no(200, "market_not_active", "The last game has started; this is offered before it starts.");
  let listed: RawOutcomeMarket | null = null;
  try {
    listed = legMarket.competition ? opponentMarketOf(legMarket, await memberCompetitionMarkets(member, legMarket.competition)) : null;
  } catch (err) {
    return { ok: false, ...memberRefusal(err) };
  }
  if (!listed) return no(200, "not_offered", `${VN} does not list the other side of the last game as its own market; nothing is offered on it.`);
  let market: RawOutcomeMarket | undefined;
  let availableCents: number | null = null;
  try {
    market = (await client.markets([listed.market_id]))[0];
    availableCents = (await memberAccount(member, fresh)).balance?.availableCents ?? null;
  } catch (err) {
    return { ok: false, ...memberRefusal(err) };
  }
  // read fresh, it still has to be the other side of the same game
  if (!market || !opponentMarketOf(legMarket, [market])) return no(502, "venue_refused", `${VN} did not describe the market.`);
  const words = `${market.status ?? ""} ${market.event_status ?? ""}`.toLowerCase();
  if (OVER_WORDS.test(words) || market.settled_at) return no(200, "market_not_active", `The last game is over; ${VN} is settling the ticket.`);
  if (market.trading === false || legMarket.trading === false || /suspend/.test(`${words} ${legWords}`)) return no(200, "market_suspended", `${VN} has paused this game for the moment; try again in a few seconds.`);
  const maxPriceMicro = maxPriceMicroOf(market);
  const heldRow = positions.find((p) => p.marketId === market.market_id);
  // our $1 contracts back into the venue's, up: what is held is never undercounted
  const heldVenueMilli = heldRow ? mulDiv(contractHundredths(heldRow.contracts), 10 * MICRO_PER_DOLLAR, maxPriceMicro, "up") : 0;
  const cap = coverCapVenueContracts(pos.payoutCents, maxPriceMicro, heldVenueMilli);
  const club = winnerClubOf(market);
  const coverSide = club?.name ?? leg.opponent ?? "the other side";
  const league = leagueOfCompetition(legMarket.competition, memberSessions.cfg.competitionCodes);
  return {
    ok: true,
    cover: {
      member,
      ticker,
      pos,
      market,
      maxPriceMicro,
      cap,
      game: { league: league ?? "other", side: coverSide, legSide: leg.side, event: (market.event_title ?? "").trim() || leg.event, eventTimeIso: new Date(legStartMs).toISOString() },
      combo: comboTitleOf(pos, legs) || `${legs.length}-leg combo`,
      availableCents,
      heldPayoutCents: heldRow?.payoutCents ?? 0,
      canEndLevel: gameCanEndLevel(league),
      live,
      inPlayDelaySec: live ? Math.max(inPlayDelaySecOf(market), inPlayDelaySecOf(legMarket)) : 0,
    },
  };
}

/**
 * Price a cover of a ticket's last pick for an amount the member names: the market it is bought on
 * (memberCoverMarket), then what the amount buys of its offers, never more contracts than the
 * ticket pays dollars, and whether the balance covers the most the order can cost. Nothing is sent here.
 */
async function memberCoverPriced(member: string, ticker: string, spendCents: number, fresh: boolean): Promise<MemberCoverPricedResult> {
  const VN = VENUE_NAMES[MEMBER_VENUE];
  const no = (status: number, code: string, message: string, more: Record<string, unknown> = {}): MemberCoverPricedResult => ({ ok: false, status, body: { ok: false, error: code, code, message, ...more } });
  const cm = await memberCoverMarket(member, ticker, fresh);
  if (!cm.ok) return cm;
  const M = cm.cover;
  if (M.cap <= 0) return no(200, "cover_full", `You already hold ${M.game.side} for everything this ticket pays.`);
  const q = quoteCover(askLevels(M.market), spendCents, M.maxPriceMicro, M.cap);
  if (!q.ok) {
    if (q.why === "too_small") return no(200, "too_small", `The least that buys one contract of ${M.game.side} right now is ${usdWords(q.leastCents)}.`, { leastCents: q.leastCents });
    return no(200, "no_offers", `${VN} shows no offers on ${M.game.side} right now; there is nothing to buy at.`);
  }
  if (M.availableCents !== null && q.quote.maxCostCents > M.availableCents)
    return no(200, "insufficient_balance", `Your ${VN} balance has ${usdWords(M.availableCents)} available; this order can cost up to ${usdWords(q.quote.maxCostCents)}.`, { availableCents: M.availableCents, maxCostCents: q.quote.maxCostCents });
  return { ok: true, priced: { ...M, quote: q.quote } };
}

/** The cover as the page shows it before the tap: what the amount buys of the other club, what the member gets either way, the most it can cost. */
const memberCoverViewOf = (P: MemberCoverPriced) => ({
  ticker: P.ticker,
  venue: MEMBER_VENUE,
  venueName: VENUE_NAMES[MEMBER_VENUE],
  league: P.game.league,
  side: P.game.side,
  legSide: P.game.legSide,
  event: P.game.event,
  eventTimeIso: P.game.eventTimeIso,
  ...P.quote,
  ticketPayoutCents: P.pos.payoutCents,
  heldPayoutCents: P.heldPayoutCents,
  availableCents: P.availableCents,
  canEndLevel: P.canEndLevel,
  live: P.live,
  inPlayDelaySec: P.inPlayDelaySec,
});

/**
 * A COVER OF THE LAST PICK: priced again at the tap; if the offers no longer give what the member
 * was shown, nothing is sent and the answer is the new price; otherwise the order shown, one limit
 * buy of the other club in the member's own account, followed to its fills (through the venue's
 * hold when the game is on). The line is the buy's own, with the ticket it covers on it.
 */
async function memberCoverNow(res: ServerResponse, holder: string | null, ticker: string, spendCents: number, shown: { venueContracts: number; limitPriceCents: number }, atIso: string): Promise<void> {
  const VN = VENUE_NAMES[MEMBER_VENUE];
  const member = memberKeyOf(holder);
  const cp = await memberCoverPriced(member, ticker, spendCents, true);
  if (!cp.ok) {
    sendJson(res, cp.status, { at: atIso, ticker, ...cp.body });
    return;
  }
  const P = cp.priced;
  if (!buyStillGood(shown, P.quote)) {
    sendJson(res, 200, { ok: false, at: atIso, ticker, code: "price_moved", message: `${VN}'s offers moved since the price was shown; nothing was sent. Here is the price now.`, cover: memberCoverViewOf(P) });
    return;
  }
  if (shown.venueContracts * shown.limitPriceCents > spendCents) {
    sendJson(res, 400, { ok: false, at: atIso, ticker, error: "bad_request", code: "bad_request", message: "The order shown costs more than the amount named; nothing was sent." });
    return;
  }
  const clientOrderId = clientOrderIdFor("cover", ticker);
  let outcome: OrderOutcome;
  try {
    outcome = await executeLimitOrder(
      memberSessions!.client(member),
      { action: "buy", market_id: P.market.market_id, order_type: "limit", price: priceString(shown.limitPriceCents), quantity: String(shown.venueContracts), client_order_id: clientOrderId },
      memberOrderOptsFor(P.live, P.inPlayDelaySec),
    );
  } catch (err) {
    const r = memberRefusal(err);
    sendJson(res, r.status, { at: atIso, ticker, ...r.body });
    return;
  }
  memberPositionsCache.delete(member);
  memberBalanceCache.delete(member);
  const stillOpen = memberOrderLeftOpen(`cover ${ticker}`, member, outcome);
  if (outcome.filled <= 0) {
    sendJson(res, 200, { ok: false, at: atIso, ticker, code: "not_filled", message: withLeftOpen(`${VN}'s offers moved before the order reached them; nothing was bought.`, stillOpen), ...stillOpen, order: { id: outcome.orderId, status: outcome.status, note: outcome.note } });
    return;
  }
  // the last pick is covered by hand: a rule set on the ticket has nothing left to do, and its stop would close a ticket the cover was bought for
  if (memberRulesOn()) {
    const standingRule = memberRuleStore().watchingOn(member, ticker);
    if (standingRule) endMemberRule(standingRule, "locked");
  }
  const at = new Date().toISOString();
  const record = buyRecordOf(outcome, {
    at,
    holder: member,
    venue: MEMBER_VENUE,
    ticker: P.market.market_id,
    league: P.game.league,
    side: P.game.side,
    event: P.game.event,
    eventTimeIso: P.game.eventTimeIso,
    marketId: P.market.market_id,
    maxPriceMicro: P.maxPriceMicro,
    spendCents,
    limitPriceCents: shown.limitPriceCents,
    clientOrderId,
    requested: shown.venueContracts,
    cover: { comboMarketId: P.pos.marketId, combo: P.combo, leg: P.game.legSide },
  });
  let recorded = true;
  try {
    appendMemberBuy(MEMBER_BUYS_PATH, record);
  } catch (err) {
    recorded = false;
    void alerter({ kind: "ledger_write_failed", message: `could not append the member cover on ${ticker} for ${member} to ${MEMBER_BUYS_PATH}: ${String(err instanceof Error ? err.message : err)}; the member's order stands (order ${record.orderId ?? "unknown"})` });
  }
  sendJson(res, 200, {
    ok: true,
    at,
    ticker,
    ...(holder ? { holder } : {}),
    recorded,
    partial: record.boughtContracts < record.requestedContracts,
    ...stillOpen,
    cover: {
      venue: MEMBER_VENUE,
      venueName: VN,
      side: record.side,
      legSide: P.game.legSide,
      combo: P.combo,
      spendCents,
      requestedContracts: record.requestedContracts,
      boughtContracts: record.boughtContracts,
      limitPriceCents: record.limitPriceCents,
      avgPriceCents: record.avgPriceCents,
      costCents: record.costCents,
      ...(record.feeCents !== undefined ? { feeCents: record.feeCents } : {}),
      payoutCents: record.payoutCents,
      heldPayoutCents: P.heldPayoutCents,
      ticketPayoutCents: P.pos.payoutCents,
      canEndLevel: P.canEndLevel,
      orderId: record.orderId,
      status: record.status,
      note: outcome.note,
    },
  });
}

// ---------------------------------------------------------------------------
// BUILDING A COMBINATION (the Games tab, with the buy ticket on and combos live)
//
// The member picks two to five sides and names a stake; the venue's firms answer with what they
// put up against it (the win above the stake). Nothing is placed until the member taps the price
// shown: the amount they saw is the floor of the accept, and the best standing answer binds. The
// order is the venue's own placement in the member's account; it is followed to its fills and the
// line is written from those, like a single buy.
// ---------------------------------------------------------------------------

/** the picks behind each open request this service asked for, so a later read or tap names them without asking the venue again */
const comboBuilds = new Map<string, { member: string; picks: MemberComboPick[]; legIds: string[]; atMs: number; holds: ComboBuildHold[] }>();
const tidyComboBuilds = (): void => {
  const cut = Date.now() - COMBO_REQUEST_LIFE_MS - 60_000;
  for (const [id, b] of comboBuilds) if (b.atMs < cut) comboBuilds.delete(id);
};

/** Whether a member can build a combination here: the buy ticket on and the venue's combo topic live. */
const comboBuildOn = (): boolean => memberBuy.on && comboRfqLive();

/** each pick's start and the venue's in-play hold on its market, as the request was asked */
type ComboBuildHold = { startMs: number; delaySec: number };
/** The venue's hold on the order of a combination with a pick whose game is on: the longest among those picks, seconds. Null with no pick in play. */
const comboBuildHoldSec = (holds: ComboBuildHold[], nowMs: number = Date.now()): number | null => {
  const on = holds.filter((h) => h.startMs <= nowMs);
  return on.length > 0 ? Math.max(0, ...on.map((h) => h.delaySec)) : null;
};

/** A request as the page shows it: the picks, the stake, whether a pick's game is on, and, once a firm has answered, what the stake buys at that answer. */
function comboBuildView(r: ComboRequest, picks: MemberComboPick[], availableCents: number | null, holds: ComboBuildHold[] = []) {
  const best = comboDesk().liveBest(r);
  const terms = best && r.stakeCents ? comboBuyTerms(r.stakeCents, best.amountMicro) : null;
  const holdSec = comboBuildHoldSec(holds);
  return {
    rfqId: r.rfqId,
    stakeCents: r.stakeCents,
    picks,
    untilIso: new Date(r.expiresAtMs).toISOString(),
    availableCents,
    ...(holdSec !== null ? { live: true, inPlayDelaySec: holdSec } : {}),
    best:
      best && terms
        ? { amount: best.amount, price: comboPriceString(terms.priceMicro), contracts: terms.contracts, maxCostCents: terms.maxCostCents, payoutCents: terms.payoutCents, expiresAtIso: new Date(best.expiresAtMs).toISOString() }
        : null,
    // the rule that can be asked for with the buy, from the most it can cost: the levels are set again from what the fills cost (memberRuleAfterBuy)
    ...(best && terms && memberRulesOn() ? { rulePlan: comboRulePlanView({ venueContracts: terms.contracts, costCents: terms.maxCostCents, maxPriceMicro: MICRO_PER_DOLLAR }, { stops: true, lastPick: memberLastLegOn(), cashCents: null }) } : {}),
  };
}

type ComboBuildResult = { ok: true; body: Record<string, unknown> } | { ok: false; status: number; body: Record<string, unknown> };

/** Ask the venue's firms for a price on a new combination of these sides at this stake. Nothing is placed. */
async function comboBuildAsk(member: string, tickers: string[], stakeCents: number): Promise<ComboBuildResult> {
  const VN = VENUE_NAMES[MEMBER_VENUE];
  const no = (status: number, code: string, message: string, more: Record<string, unknown> = {}): ComboBuildResult => ({ ok: false, status, body: { ok: false, error: code, code, combo: true, message, ...more } });
  if (tickers.length < COMBO_MIN_LEGS || tickers.length > memberComboMaxLegs || new Set(tickers).size !== tickers.length) return no(200, "combo_legs", `A combo takes ${comboLegsWords()} picks, each a different game.`);
  let listed: Awaited<ReturnType<typeof memberListedMarkets>>;
  let availableCents: number | null = null;
  try {
    listed = await memberListedMarkets(member);
    availableCents = (await memberAccount(member, false)).balance?.availableCents ?? null;
  } catch (err) {
    return { ok: false, ...memberRefusal(err) };
  }
  const picks: MemberComboPick[] = [];
  const legs: ComboLegAsk[] = [];
  // each pick's start and the venue's in-play hold on it: a pick whose game is on, or starts before the tap, holds the order that long
  const holds: ComboBuildHold[] = [];
  const games = new Set<string>();
  for (const ticker of tickers) {
    const row = listed.rows.find((x) => x.ticker === ticker);
    const hit = listed.byTicker.get(ticker);
    if (!row || !row.startIso || !hit) return no(200, "combo_leg_closed", "One of those picks is no longer on the Games list. Take it out and ask again.", { ticker });
    // one pick per game: two sides of one game cannot both win
    const game = hit.market.event_id ?? hit.market.grouping_id?.split(":")[0] ?? `${row.title}|${row.startIso}`;
    if (games.has(game)) return no(200, "combo_legs", "Two of those picks are the same game; one pick per game.", { ticker });
    games.add(game);
    const club = winnerClubOf(hit.market);
    picks.push({ ticker, league: row.league, side: club?.name ?? row.sideName, event: (hit.market.event_title ?? "").trim() || row.title, eventTimeIso: row.startIso });
    legs.push({ marketId: hit.market.market_id, outcome: "won" });
    holds.push({ startMs: Date.parse(row.startIso), delaySec: inPlayDelaySecOf(hit.market) });
  }
  if (availableCents !== null && stakeCents > availableCents) return no(200, "insufficient_balance", `Your ${VN} balance has ${usdWords(availableCents)} available; this combo costs up to ${usdWords(stakeCents)}.`, { availableCents });
  const desk = comboDesk();
  // one build at a time per member: the request before this one is let go, so no firm is left pricing a slip the member has changed
  for (const old of desk.openRequests(member, "buy")) {
    comboBuilds.delete(old.rfqId);
    await desk.cancel(member, old.rfqId).catch(() => undefined);
  }
  let request: ComboRequest;
  try {
    request = await desk.requestQuote(member, legs, stakeCents);
  } catch (err) {
    return { ok: false, ...comboRefusal(err, "buy") };
  }
  tidyComboBuilds();
  comboBuilds.set(request.rfqId, { member, picks, legIds: legs.map((l) => l.marketId), atMs: Date.now(), holds });
  await desk.waitBest(member, request.rfqId, comboWaits.buyMs);
  return { ok: true, body: { combo: comboBuildView(request, picks, availableCents, holds) } };
}

/** A request this member opened here, still open at the venue; null when it lapsed, was taken or was never theirs. */
function comboBuildOpen(member: string, rfqId: string): { request: ComboRequest; picks: MemberComboPick[]; legIds: string[]; holds: ComboBuildHold[] } | null {
  const b = comboBuilds.get(rfqId);
  if (!b || b.member !== member) return null;
  const request = comboDesk().get(member, rfqId);
  if (!request || request.side !== "buy" || !comboDesk().open(request)) return null;
  return { request, picks: b.picks, legIds: b.legIds, holds: b.holds };
}

/**
 * THE TAP on a combination: the amount the member saw is the floor. If the best answer standing
 * is under it, nothing is sent and the page gets the price now; otherwise the venue binds the
 * best answer and places the member's order, which is followed to its fills. A fill writes the
 * line; no fill writes nothing. The member's order stands whether or not our line could be written.
 */
async function comboBuildBuy(res: ServerResponse, holder: string | null, rfqId: string, amount: string, atIso: string, ruleAsk: RuleAsk | null = null, ownLedger: string = lockLedgerPathFor(holder)): Promise<void> {
  const VN = VENUE_NAMES[MEMBER_VENUE];
  const member = memberKeyOf(holder);
  const desk = comboDesk();
  const lapsed = () => sendJson(res, 200, { ok: false, at: atIso, code: "quote_lapsed", combo: true, message: `${VN}'s price lapsed; nothing was bought. Ask again.` });
  const open = comboBuildOpen(member, rfqId);
  if (!open) return lapsed();
  const { request, picks, legIds, holds } = open;
  const stakeCents = request.stakeCents ?? 0;
  const view = () => comboBuildView(request, picks, null, holds);
  const best = desk.liveBest(request);
  if (!best) {
    sendJson(res, 200, { ok: false, at: atIso, code: "combo_waiting", combo: true, message: `The firms on ${VN} have no price standing right now; nothing was bought. A new one shows here when they answer.`, build: view() });
    return;
  }
  const floorMicro = decimalUnits(amount, 6, "up");
  if (floorMicro === null || best.amountMicro < floorMicro) {
    sendJson(res, 200, { ok: false, at: atIso, code: "price_moved", combo: true, message: `${VN}'s price moved since it was shown; nothing was sent. Here is the price now.`, build: view() });
    return;
  }
  const what = `a ${picks.length}-leg combo for ${member} (${picks.map((x) => x.ticker).join(", ")})`;
  let placed: ComboPlaced;
  try {
    placed = await desk.accept(member, rfqId, amount);
  } catch (err) {
    const r = comboAcceptRefusal(err, "buy", what);
    const still = comboBuildOpen(member, rfqId);
    sendJson(res, r.status, { at: atIso, ...r.body, ...(still ? { build: view() } : {}) });
    return;
  }
  comboBuilds.delete(rfqId);
  // the games under the picks are known for certain here and nowhere else: the venue lists the new ticket by its picks' words
  // alone. Written down before anything reads the ticket, so its row, a rule and the last pick all stand on the games bought.
  comboLegMemory().setBuilt(placed.marketId, legIds);
  const client = memberSessions!.client(member);
  // a pick whose game is on (the Games list carries games in play where MEMBER_APP_IN_PLAY is on): the order rests for the venue's hold on it
  const holdSec = comboBuildHoldSec(holds);
  const outcome = await followComboOrder(client, placed, false, holdSec ?? 0);
  memberPositionsCache.delete(member);
  memberBalanceCache.delete(member);
  const stillOpen = memberOrderLeftOpen(what, member, outcome);
  if (outcome.filled <= 0) {
    const held = holdSec !== null && holdSec > 0;
    sendJson(res, 200, {
      ok: false,
      at: atIso,
      code: "not_filled",
      combo: true,
      message: withLeftOpen(
        stillOpen.leftOpen
          ? `${VN} placed the order but nothing filled; nothing was bought.`
          : held
            ? `${VN} held the order for its ${holdSec}s in-play delay and nothing filled; what was left of it was cancelled and nothing was bought.`
            : `${VN} placed the order but nothing filled, and what was left of it was cancelled; nothing was bought.`,
        stillOpen,
      ),
      ...stillOpen,
      order: { id: outcome.orderId, status: outcome.status, note: outcome.note },
    });
    return;
  }
  // what one contract of the new combo pays, from the venue's own description of it; $1 when it cannot be read
  let maxPriceMicro = MICRO_PER_DOLLAR;
  try {
    const m = (await client.markets([placed.marketId]))[0];
    if (m) maxPriceMicro = maxPriceMicroOf(m);
  } catch {
    // the record is written on the venue's standard contract
  }
  const at = new Date().toISOString();
  const ticker = comboTickerOf(placed.marketId);
  const lastLegIso = picks.map((x) => x.eventTimeIso).sort().at(-1) ?? at;
  const record = buyRecordOf(outcome, {
    at,
    holder: member,
    venue: MEMBER_VENUE,
    ticker,
    league: "combo",
    side: `${picks.length}-leg combo`,
    event: picks.map((x) => x.side).join(" + "),
    eventTimeIso: lastLegIso,
    marketId: placed.marketId,
    maxPriceMicro,
    spendCents: stakeCents,
    limitPriceCents: divInt(placed.priceMicro, MICRO_PER_CENT, "up"),
    clientOrderId: rfqId,
    requested: placed.contracts,
    combo: { rfqId, amount: desk.get(member, rfqId)?.best?.amount ?? best.amount, price: placed.price, picks },
  });
  let recorded = true;
  try {
    appendMemberBuy(MEMBER_BUYS_PATH, record);
  } catch (err) {
    recorded = false;
    void alerter({ kind: "ledger_write_failed", message: `could not append the member combo buy ${ticker} for ${member} to ${MEMBER_BUYS_PATH}: ${String(err instanceof Error ? err.message : err)}; the member's order stands (order ${record.orderId ?? "unknown"})` });
  }
  // the rule asked for with the buy, set on the ticket as bought; the buy stands whether or not it could be
  const ruled = ruleAsk ? await memberRuleAfterBuy(holder, ticker, ruleAsk, ownLedger) : {};
  sendJson(res, 200, {
    ok: true,
    at,
    ticker,
    ...(holder ? { holder } : {}),
    recorded,
    combo: true,
    ...ruled,
    partial: record.boughtContracts < record.requestedContracts,
    ...stillOpen,
    buy: {
      venue: MEMBER_VENUE,
      venueName: VN,
      league: record.league,
      side: record.side,
      event: record.event,
      eventTimeIso: record.eventTimeIso,
      picks: picks.map((x) => x.side),
      spendCents: stakeCents,
      requestedContracts: record.requestedContracts,
      boughtContracts: record.boughtContracts,
      price: placed.price,
      avgPriceCents: record.avgPriceCents,
      costCents: record.costCents,
      ...(record.feeCents !== undefined ? { feeCents: record.feeCents } : {}),
      payoutCents: record.payoutCents,
      orderId: record.orderId,
      status: record.status,
      note: outcome.note,
    },
  });
}

/**
 * The price competition in one line a holder can read: what each venue's book would have paid them
 * for the same protection, and which one the hedge went to. Null when fewer than two were priced.
 */
export function comparisonLineOf(r: HedgeRouting): string | null {
  const priced = r.routes.filter((x) => x.creditCents !== null);
  if (priced.length < 2) return null;
  const chosen = r.routes.find((x) => x.route === r.chosen) ?? null;
  const money = (c: number) => `${c < 0 ? "-" : ""}$${(Math.abs(c) / 100).toFixed(2)}`;
  const parts = [...priced].sort((a, b) => (b.creditCents as number) - (a.creditCents as number)).map((x) => `${VENUE_NAMES[x.hedgeVenue]} ${money(x.creditCents as number)}`);
  const tail = chosen ? `hedged on ${VENUE_NAMES[chosen.hedgeVenue]}` : "no route passed";
  return `${parts.join(" vs ")}, ${tail}`;
}

/**
 * The routing as a holder reads it: where their position lives, where the hedge went and why, what
 * each route cost all in, and the tails in their venue's words. The rule cells' sources stay on the
 * record (the receipt links the venue's text; the holder's page says the treatment).
 */
/**
 * The rule the result will be judged under, as the holder's receipt shows it: which venue's text was
 * pinned, where it is published, when it was read, its fingerprint, and (after settlement) whether the
 * second read matched. The text itself stays on the record; the venue's page has the current words.
 */
function ruleViewOf(p: Pick<ShadowPosition, "rule" | "ruleCheck">) {
  if (!p.rule) return null;
  return {
    venue: p.rule.venue,
    venueName: VENUE_NAMES[p.rule.venue],
    /** "market": the market's own text read live at the pin; "rules": the venue's published league rules as read on readAtIso */
    basis: p.rule.basis ?? "market",
    sourceUrl: p.rule.sourceUrl,
    readAtIso: p.rule.readAtIso,
    sha256: p.rule.sha256,
    // "terms kept at open" until settlement reads again; then "terms held" or "venue edited its rules"
    state: ruleStateLabel(p.ruleCheck),
    ...(p.ruleCheck ? { checkedAtIso: p.ruleCheck.readAtIso, unchanged: p.ruleCheck.unchanged } : {}),
  };
}

function routingViewOf(r: HedgeRouting | undefined) {
  if (!r) return null;
  const chosen = r.routes.find((x) => x.route === r.chosen) ?? null;
  return {
    holderVenue: r.holderVenue,
    holderVenueName: VENUE_NAMES[r.holderVenue],
    hedgeVenue: chosen?.hedgeVenue ?? null,
    hedgeVenueName: chosen ? VENUE_NAMES[chosen.hedgeVenue] : null,
    reason: r.reason,
    /** the competition as the holder reads it: each venue's credit for the same protection, the winner named */
    comparison: comparisonLineOf(r),
    evCostBps: chosen?.evCostBps ?? null,
    tailChargeBps: chosen?.tailChargeBps ?? null,
    allInBps: chosen?.allInBps ?? null,
    compatible: chosen?.compatible ?? null,
    routes: r.routes.map((x) => ({
      route: x.route,
      hedgeVenue: x.hedgeVenue,
      hedgeVenueName: VENUE_NAMES[x.hedgeVenue],
      ok: x.ok,
      evCostBps: x.evCostBps,
      tailChargeBps: x.tailChargeBps,
      allInBps: x.allInBps,
      creditCents: x.creditCents,
      terms: x.terms,
      compatible: x.compatible,
      ...(x.gates.detail ? { gate: x.gates.detail } : {}),
      ...(x.refusal ? { refusal: x.refusal } : {}),
      mismatches: x.mismatches.map((m) => ({ branch: m.branch, holder: m.holder, hedge: m.hedge, confirmed: m.confirmed, chargeCents: m.chargeCents, note: m.note })),
    })),
    tails: r.tails,
    rules: Object.fromEntries(Object.entries(r.holderRules).map(([b, c]) => [b, { treatment: c.treatment, ...(c.windowHours !== undefined ? { windowHours: c.windowHours } : {}), confirmed: c.confirmed, source: c.source, asOf: c.asOf }])),
    probabilities: r.probabilities,
  };
}
let lastScanAt: string | null = null;
let lastScanOkMs: number | null = null;
let lastSettleAt: string | null = null;
let lastScanError: string | null = null;
let lastSettleError: string | null = null;
let consecutiveScanFailures = 0;
let scanFailingRaised = false;
let settleFailuresLastTick = 0;
let settleDueLastTick = 0;
let lastCloseAt: string | null = null;
let lastCloseError: string | null = null;
let closeDueLastTick = 0;

/** Every position on the record: the scan's showcase positions and the holders' locks. */
const allPositions = () => [...loadShadowPositions(LEDGER_PATH), ...allLocks().map((l) => l.p)];
/** The scan's ledger and every lock ledger: what the settle, re-read and hold loops walk. */
const ledgerPaths = () => [LEDGER_PATH, ...lockLedgerPaths()];

/** Append with the failure surfaced: a ledger that cannot be written is the one fault that must page. */
function appendOrAlert(record: Parameters<typeof appendShadowRecord>[1], path: string = LEDGER_PATH): boolean {
  try {
    appendShadowRecord(path, record);
    return true;
  } catch (err) {
    void alerter({
      kind: "ledger_write_failed",
      message: `could not append ${record.type} for ${record.ticker} to ${path}: ${String(err instanceof Error ? err.message : err)}`,
    });
    return false;
  }
}

/** The scan's hedges are recorded at the walked book and never sent, whatever the live rails arm. */
const PAPER_EXECUTOR = new BookHedgeExecutor();
const SCAN_PAPER_REASON = "scan: the board's positions are paper; no order placed";

/**
 * Fill the hedge leg through the configured executor and keep the receipt.
 * The position is already on the ledger; a hedge failure is recorded, never
 * allowed to lose the record or stop the scan. `paper` (the scan) fills at the
 * walked book and sends nothing: the live rails exist for a holder's tap, and
 * `EVENT_HEDGE_LIVE_TICKERS=*` must not turn every board row into an order.
 */
type HedgeBooks = { pmNoBook?: PmBook; noAsks?: NoAskLevel[]; pxNoBook?: PmBook; references?: ReferenceBook[] };

/** The order a quoted hedge leg becomes: the walk's prices from the books it was quoted on, armed by the game's Kalshi ticker. */
function hedgeIntentFor(ticker: string, hedge: HedgeLeg, books: HedgeBooks): HedgeIntent {
  const best =
    hedge.venue === "kalshi"
      ? books.noAsks?.[0]
        ? books.noAsks[0].priceCents * 10
        : hedge.avgPriceCents * 10
      : hedge.venue === "prophetx"
        ? (books.pxNoBook ? foldProphetXFee(books.pxNoBook, prophetxFeeForTicker(ticker)).asks[0]?.priceMilli : undefined) ?? hedge.avgPriceMilli
        : hedge.venue === "novig"
          ? novigRouteOf(books.references)?.noBook.asks[0]?.priceMilli ?? hedge.avgPriceMilli
          : books.pmNoBook?.asks[0]?.priceMilli ?? hedge.avgPriceMilli;
  // a leg on another venue is armed by the game's Kalshi ticker (the live allowlist's key)
  const armKey = hedge.venue === "kalshi" ? undefined : ticker;
  return intentFromHedge(hedge, best, armKey);
}

async function fillHedge(ref: string, hedge: HedgeLeg, books: HedgeBooks, opts: { paper?: boolean; hold?: ExposureAdd } = {}): Promise<HedgeReceipt | null> {
  const ticker = ref.split("@")[0];
  if (opts.hold) exposureHolds.add(opts.hold);
  try {
    const intent = hedgeIntentFor(ticker, hedge, books);
    const paper = Boolean(opts.paper) && hedgeChoice.strategy !== "book";
    const receipt = paper ? { ...(await PAPER_EXECUTOR.execute(intent, ref)), fallbackReason: SCAN_PAPER_REASON } : await hedgeChoice.executor.execute(intent, ref);
    appendHedgeReceipt(RECEIPTS_PATH, receipt);
    return receipt;
  } catch (err) {
    lastScanError = `hedge for ${ticker}: ${String(err instanceof Error ? err.message : err)}`;
    return null;
  } finally {
    // released in the same stretch that put the receipt on the trail: the fill is counted from the trail from here, never twice
    if (opts.hold) exposureHolds.delete(opts.hold);
  }
}

/**
 * THE EXPOSURE CAPS (exposureCaps.ts): what may be open at once on one game, on one hedge venue
 * and for one holder, in cents. Read once at start like the other live rails.
 */
let exposureCaps = exposureCapsFromEnv(process.env);

/** Amounts held for an order in flight that writes no pending line: the operator's resend of a hedge, and a request-for-quote hedge. */
const exposureHolds = new Set<ExposureAdd>();

/**
 * What is open right now, read from the ledgers at this moment: every lock ledger, the hedge
 * receipt trail, the pending trail, and the holds. Nothing is awaited: the caller that checks
 * a cap and then writes its own pending line (or takes a hold) does both before any other
 * request can run.
 */
function exposureNow(): OpenExposure {
  return openExposure({
    locks: allLocks(),
    receipts: loadHedgeReceipts(RECEIPTS_PATH),
    pending: loadPending(PENDING_PATH),
    holds: [...exposureHolds],
  });
}

/** The caps, and what is open against each, for the operator's status page. A ledger that cannot be read is said here; the page stays up. */
function exposureHealth(): Record<string, unknown> {
  try {
    const refused = capRefusals(loadPending(PENDING_PATH));
    return {
      ...exposureView(exposureNow(), exposureCaps, {
        venues: hedgeChoice.live?.venues ?? [],
        holders: HOLDER_KEYS.holders.map((h) => h.holder),
      }),
      refusals: {
        count: refused.count,
        last: refused.last ? { at: refused.last.at, ref: refused.last.ref, source: refused.last.source, detail: refused.last.detail } : null,
      },
    };
  } catch (err) {
    return { error: `the ledgers could not be read: ${String(err instanceof Error ? err.message : err)}; a real-money lock is refused while this stands` };
  }
}

/**
 * Would an order for this intent truly leave? Through the live executor when lockMode says so
 * (hedgeFirst.ts). Through the request-for-quote strategy when it holds a key that can accept a
 * quote on the venue: that strategy has no rails of its own, and a quote it accepts is real money.
 */
function couldSendReal(intent: HedgeIntent): boolean {
  return lockMode(hedgeChoice.live, intent).real || (hedgeChoice.strategy === "rfq" && hedgeChoice.rfqVenues.includes(intent.venue));
}

/**
 * A REAL-ONLY HOLDER'S REFUSAL: one line on the pending trail (who, which market, why), and the
 * operator's sentence back. Nothing was built, sent or written before this.
 */
function refuseNotReal(args: { ref: string; ticker: string; holder: string | null; source: "lock" | "leave"; why: NotRealWhy | "not_sold"; venue?: HedgeVenue; note?: string }): string {
  const at = new Date().toISOString();
  const reason = args.why === "not_sold" ? (args.note ?? "the sale went out and sold nothing") : notRealReason(args.why, args.venue);
  const detail = `${args.holder ?? "the caller"} is real-only and ${args.source === "lock" ? "the hedge would not truly be bought" : "the hedge could not truly be sold"}: ${reason}`;
  appendPendingOrAlert({ type: "not_real_refused", id: pendingId(args.ref, at), at, ref: args.ref, ticker: args.ticker, ...(args.holder ? { holder: args.holder } : {}), source: args.source, why: args.why, detail });
  return detail;
}

/** Why an order for this intent would not truly leave through the live executor; null when it would. */
function notRealWhy(intent: HedgeIntent | null): { why: NotRealWhy; venue?: HedgeVenue } | null {
  if (!intent) return { why: "no_intent" };
  const mode = lockMode(hedgeChoice.live, intent);
  return mode.real ? null : { why: mode.why, venue: intent.venue };
}

type CapVerdict = { ok: true } | { ok: false; status: number; code: string; message: string; detail?: string; caps?: CapRefusalLine[] };

/**
 * THE EXPOSURE GATE. What is open is read from the ledgers here and `add` is measured on top of
 * it. Over any cap: one cap_refused line on the pending trail, and the words for the caller.
 * Under every cap the caller goes on to write its pending line or take its hold with nothing
 * awaited in between, which is what makes the next caller see it. A ledger that cannot be read
 * is a refusal: room that cannot be shown is not room.
 */
function exposureGate(add: ExposureAdd, asked: Extract<PendingRecord, { type: "pending" }>, source: "lock" | "resend"): CapVerdict {
  let over: CapRefusalLine[];
  try {
    over = checkExposure(exposureNow(), add, exposureCaps);
  } catch (err) {
    void alerter({ kind: "ledger_read_failed", message: `could not read the ledgers to check the exposure caps for ${asked.ref}: ${String(err instanceof Error ? err.message : err)}. Nothing was sent.` });
    return { ok: false, status: 500, code: "exposure_unreadable", message: "The record could not be read; nothing was locked." };
  }
  if (over.length === 0) return { ok: true };
  const detail = capRefusalDetails(over);
  appendPendingOrAlert({ type: "cap_refused", id: asked.id, at: asked.at, ref: asked.ref, ticker: asked.ticker, ...(asked.holder ? { holder: asked.holder } : {}), source, terms: asked.terms, order: asked.order, caps: over, detail });
  return { ok: false, status: 200, ...capRefusalWords(over), detail, caps: over };
}

/** The most an order for this intent can cost, quoted fees on top: what a new hedge is counted at until it fills. */
const reserveFor = (intent: HedgeIntent, feesCents: number): number => hedgeReserveCents({ unitsMilli: intent.unitsMilli, maxCostCents: intent.maxCostCents, limitMilli: intent.book.worstPriceMilli }, feesCents);

/** Where the persistent disk is mounted (render-event-demos.yaml: /var/data); the pilot check's only setting. */
const DISK_MOUNT = (process.env.EVENT_SHADOW_DISK_MOUNT ?? "").trim() || "/var/data";

/**
 * THE PILOT SWITCH CHECK (pilotCheck.ts): the settings as this process read them at start and
 * what is on disk, handed to the pure check. Reads only; no key, token or address goes in.
 */
function pilotReport(): PilotReport {
  const rails = liveRailsFromEnv(process.env);
  return pilotCheck({
    strategy: hedgeChoice.strategy,
    rfqVenues: hedgeChoice.rfqVenues,
    killSwitch: hedgeChoice.killSwitch,
    realOnly: { everyone: REAL_ONLY.all, notRealOnly: notRealOnly(REAL_ONLY, HOLDER_KEYS.holders.map((h) => h.holder)), notes: REAL_ONLY.notes },
    live: hedgeChoice.live,
    orderRails: hedgeChoice.live ? { maxContractsPerOrder: hedgeChoice.live.maxContractsPerOrder, maxContractsPerDay: hedgeChoice.live.maxContractsPerDay } : { maxContractsPerOrder: rails.maxUnitsPerOrderMilli / 1000, maxContractsPerDay: rails.maxUnitsPerDayMilli / 1000 },
    exposureCaps,
    holderKeys: holderKeyCounts(process.env, adminAuth.token),
    operatorOpen: adminAuth.enabled && adminAuth.token === null,
    sharedOpenLocks: existsSync(LOCK_LEDGER_PATH) ? loadShadowPositions(LOCK_LEDGER_PATH).filter((p) => p.status === "open").length : 0,
    inPlay: { lock: lockInPlay, hours: inPlayMaxMsFromEnv(process.env) / 3_600_000, cutoffMinutes: protectCutoffMinutes, scan: SCAN_IN_PLAY, memberSale: memberInPlay },
    disk: readDiskFacts(
      DISK_MOUNT,
      [
        { what: "the simulated record", path: LEDGER_PATH },
        { what: "the lock ledgers", path: LOCK_LEDGER_PATH },
        { what: "the hedge receipts", path: RECEIPTS_PATH },
        { what: "the pending trail", path: PENDING_PATH },
        { what: "the parlay ledger", path: LASTLEG_PATH },
        { what: "the terms acceptances", path: TERMS_PATH },
        { what: "the members' buys", path: MEMBER_BUYS_PATH },
      ],
      [...new Set([tmpdir(), "/tmp", "/var/tmp"])],
    ),
    alerts: { telegram: Boolean(alertCfg.telegramBotToken && alertCfg.telegramChatId), webhook: Boolean(alertCfg.webhookUrl) },
    // the version in force and which holders with a key have accepted it (termsAcceptance.ts); null while no terms are in force
    termsOnRecord: termsOnRecordFor(TERMS, TERMS.required ? loadTermsAcceptances(TERMS_PATH) : [], HOLDER_KEYS.holders.map((h) => h.holder)),
    // not read from the deployed checkout: a merge that only changes documents or workflows does not restart this
    // service (its build filter), so a listing taken here could be older than the repository
    docs: null,
    workflows: null,
  });
}

/** A line on the pending trail; a trail that cannot be written pages like a ledger that cannot. */
function appendPendingOrAlert(record: PendingRecord): boolean {
  try {
    appendPending(PENDING_PATH, record);
    return true;
  } catch (err) {
    void alerter({ kind: "ledger_write_failed", message: `could not append ${record.type} ${record.id} to ${PENDING_PATH}: ${String(err instanceof Error ? err.message : err)}` });
    return false;
  }
}

/** The pending trail for the status page: how attempts ended, and what still wants the operator's eyes. */
function pendingHealth(): { path: string; counts: Record<string, number>; unresolved: string[]; strays: string[] } {
  const s = summarizePending(loadPending(PENDING_PATH));
  return { path: PENDING_PATH, counts: s.counts, unresolved: s.unresolved.map((p) => p.id), strays: [...s.strays.map((x) => x.pending.id), ...s.sales.map((x) => x.id)] };
}

/**
 * On boot: a pending line with no resolution means the process stopped between an order and its
 * record. Nothing is repaired here; the operator is told which order to look for on the venue.
 */
function alertUnresolvedPending(): void {
  const s = summarizePending(loadPending(PENDING_PATH));
  if (s.unresolved.length === 0 && s.strays.length === 0 && s.sales.length === 0) return;
  const lines = [
    ...s.unresolved.map((p) => `${p.id}: ${p.order.unitsMilli / 1000} on ${p.order.venue} ${p.order.instrument}, never resolved`),
    ...s.strays.map((x) => `${x.pending.id}: ${x.resolved.outcome}, ${x.resolved.detail}`),
    ...s.sales.map((x) => `${x.id}: a leave, ${x.outcome === "unconfirmed" ? "sale not confirmed" : "hedge left on the venue"}, ${x.detail}`),
  ];
  void alerter({ kind: "lock_pending_unresolved", message: `${lines.length} lock attempt(s) or leave(s) may have left hedge on a venue out of step with the record: ${lines.join(" | ")}. See /api/shadow/lock/pending; clear each once checked.` });
}

type HedgeFirstResult =
  | { ok: true; receipt: HedgeReceipt }
  | { ok: false; status: number; code: string; message: string; detail?: string };

/**
 * A REAL-MONEY LOCK: THE HEDGE IS BOUGHT, THEN THE LOCK IS WRITTEN (hedgeFirst.ts has the
 * sequence and each party's P&L per ending). Called only when lockMode says the order will truly
 * leave. First the exposure caps: read from the ledgers here, and the pending line that follows
 * carries what this attempt holds against them, with nothing awaited in between. `writeLock`
 * appends the open record, with the fill that bought its hedge, and says whether it landed; it
 * runs only behind a real fill of the whole hedge. Every other ending writes no lock and answers
 * a refusal the holder can act on; an ending that leaves, or may leave, hedge on a venue pages
 * the operator.
 */
async function hedgeThenLock(args: {
  ref: string;
  ticker: string;
  holder: string | null;
  intent: HedgeIntent;
  terms: { contracts: number; tier: string; floorCents: number; capCents: number; creditCents: number };
  /** the league on the record, for the game the lock is on */
  league: string;
  /** the venue fees quoted on the hedge, on top of the order's own limit */
  feesCents: number;
  writeLock: (fill: HedgeFillOnRecord) => boolean;
}): Promise<HedgeFirstResult> {
  const { ref, ticker, holder, terms } = args;
  const intent: HedgeIntent = { ...args.intent, allOrNone: true };
  const asked = pendingRecordFor(ref, ticker, holder, new Date().toISOString(), terms, intent);
  const add = proposedExposure({ ticker, league: args.league, holder, ...terms, venue: intent.venue, hedgeReserveCents: reserveFor(intent, args.feesCents) });
  const room = exposureGate(add, asked, "lock");
  if (!room.ok) return { ok: false, status: room.status, code: room.code, message: room.message, ...(room.detail ? { detail: room.detail } : {}) };
  const pending: typeof asked = { ...asked, reserve: { game: add.game, gameCents: add.gameCents, venueCents: add.venueCents, holderCents: add.holderCents } };
  // no trail, no order: an order that leaves with no line before it is the one thing a restart could not find
  if (!appendPendingOrAlert(pending)) {
    return { ok: false, status: 500, code: "ledger_write_failed", message: "The record could not be written; nothing was locked." };
  }
  let receipt: HedgeReceipt | null = null;
  let threw: string | null = null;
  try {
    receipt = await hedgeChoice.executor.execute(intent, ref);
  } catch (err) {
    threw = String(err instanceof Error ? err.message : err);
  }
  if (receipt) {
    try {
      appendHedgeReceipt(RECEIPTS_PATH, receipt);
    } catch (err) {
      void alerter({ kind: "ledger_write_failed", message: `could not append the hedge receipt for ${ref} to ${RECEIPTS_PATH}: ${String(err instanceof Error ? err.message : err)}` });
    }
  }
  const verdict = judgeHedge(intent, receipt);
  const resolve = (outcome: Extract<PendingRecord, { type: "resolved" }>["outcome"], detail: string, fill?: { unitsMilli: number; costCents: number; orderId: string | null }): void => {
    appendPendingOrAlert({
      type: "resolved",
      id: pending.id,
      at: new Date().toISOString(),
      outcome,
      detail,
      ...(fill && receipt ? { fill: { ...fill, receiptId: receipt.id } } : {}),
      ...(receipt ? { receiptId: receipt.id } : {}),
    });
  };
  const where = `${intent.venue} ${intent.instrument}`;
  if (verdict.kind === "filled") {
    const fill = { unitsMilli: verdict.unitsMilli, costCents: verdict.costCents, orderId: verdict.orderId };
    if (!args.writeLock({ venue: intent.venue, ...fill, receiptId: (receipt as HedgeReceipt).id })) {
      resolve("ledger_failed", "the hedge filled and the lock record could not be written", fill);
      void alerter({ kind: "hedge_stray", message: `${ref}: the hedge filled (${verdict.unitsMilli / 1000} on ${where}, ${verdict.costCents}c, order ${verdict.orderId ?? "?"}) and the lock record could not be written. No lock stands. Sell the hedge, then clear ${pending.id}.` });
      return { ok: false, status: 500, code: "ledger_write_failed", message: "The record could not be written; nothing was locked." };
    }
    resolve("locked", `the whole hedge filled: ${verdict.unitsMilli / 1000} for ${verdict.costCents}c`, fill);
    return { ok: true, receipt: receipt as HedgeReceipt };
  }
  const words = refusalWords(verdict);
  if (verdict.kind === "partial") {
    resolve("stray", `${verdict.unitsMilli / 1000} of ${verdict.wantedMilli / 1000} filled; no lock written`, { unitsMilli: verdict.unitsMilli, costCents: verdict.costCents, orderId: verdict.orderId });
    void alerter({ kind: "hedge_stray", message: `${ref}: ${verdict.unitsMilli / 1000} of ${verdict.wantedMilli / 1000} filled on ${where} for ${verdict.costCents}c (order ${verdict.orderId ?? "?"}). No lock was written. Sell the part that filled, then clear ${pending.id}.` });
  } else if (verdict.kind === "unconfirmed") {
    const detail = threw ?? verdict.detail;
    resolve("unconfirmed", detail);
    void alerter({ kind: "hedge_stray", message: `${ref}: the order for ${intent.unitsMilli / 1000} on ${where} went out and was not confirmed (${detail}). No lock was written. Look for client order ${receipt ? `atticus-${receipt.id}` : "(no receipt)"} on the venue; sell anything it bought, then clear ${pending.id}.` });
  } else {
    resolve("refused", verdict.detail);
  }
  return { ok: false, status: 200, code: words.code, message: words.message };
}

/**
 * SELL THE HEDGE BACK (an early close). The walked sale (earlyClose.hedgeSale) goes to the executor
 * as a sell intent behind the same rails as the buy: on a live, armed ticker it is a Kalshi `bid`
 * for Yes at 1 - the walked worst No bid, immediate or cancel; anywhere else it is simulated at
 * the walk and the line says the operator sells by hand. The receipt joins the trail under the
 * same ref as the buy. When the venue sold, the close is written at what the venue paid: the net
 * proceeds on the units sold, plus the walked worst bid on any remainder an IOC left behind (the
 * operator sells that by hand; the note says so). A Polymarket hedge has no sell rail yet.
 *
 * A ProphetX hedge is not sold: the venue takes no sell order. The sale is the OFFSET, a buy of
 * the holder's side's strike at or under 1 - the walked worst bid on the hedge strike, which pairs
 * with the hedge share for share and settles at the game (prophetxOrders.ts). The record carries
 * the proceeds that pair fetches; the cash lands at settlement, not today, and the note says so.
 * Without the offset strike on the record the offset is the operator's hand. A Novig hedge leaves
 * the same way: the offset buys the holder's own outcome on the venue's market (novigOrders.ts).
 */
/** The order that sells a lock's hedge back (on ProphetX and Novig, the offset that pairs with it), from the walked sale. */
function hedgeSaleIntent(ticker: string, lock: ShadowPosition, sale: NonNullable<EarlyCloseQuote["hedgeSale"]>): HedgeIntent {
  const unitsMilli = lock.hedgeUnitsMilli as number;
  return sale.venue === "prophetx"
    ? sellIntentForProphetX({ strikeId: sale.strikeId, offsetStrikeId: lock.hedgeOffsetStrikeId as string, armKey: ticker, unitsMilli, bestPriceMilli: sale.bestPriceMilli, avgPriceMilli: sale.avgPriceMilli, worstPriceMilli: sale.worstPriceMilli, grossCents: sale.grossCents })
    : sale.venue === "novig"
      ? sellIntentForNovig({ marketId: sale.marketId, outcomeId: sale.outcomeId, offsetOutcomeId: sale.offsetOutcomeId, armKey: ticker, unitsMilli, bestPriceMilli: sale.bestPriceMilli, avgPriceMilli: sale.avgPriceMilli, worstPriceMilli: sale.worstPriceMilli, grossCents: sale.grossCents })
      : sellIntentForKalshi({ ticker, unitsMilli, ...sale });
}

/**
 * Would the sale of this lock's hedge truly be sent? Null when it would. Otherwise why not: the
 * same reasons as a buy (lockMode), or that the order cannot be built from what is on the record
 * (a Polymarket hedge has no sell rail; a ProphetX or Novig hedge needs the offset's id).
 */
function saleNotRealWhy(ticker: string, lock: ShadowPosition, q: EarlyCloseQuote): { why: NotRealWhy; venue?: HedgeVenue } | null {
  if (!q.hedgeSale || !lock.hedgeUnitsMilli) return { why: "no_intent" };
  if (q.hedgeSale.venue === "prophetx" && !lock.hedgeOffsetStrikeId) return { why: "no_intent", venue: "prophetx" };
  if (q.hedgeSale.venue === "novig" && !lock.hedgeOffsetOutcomeId) return { why: "no_intent", venue: "novig" };
  let intent: HedgeIntent | null = null;
  try {
    intent = hedgeSaleIntent(ticker, lock, q.hedgeSale);
  } catch {
    intent = null;
  }
  return notRealWhy(intent);
}

/** The real buys behind a lock, summed: where they are, how many units, what they cost. Zero units when its hedge was never really bought. */
function realHedgeOf(lock: ShadowPosition, holder: string | null): { venue: HedgeVenue | null; unitsMilli: number; costCents: number } {
  const ref = hedgeRefFor(lock.ticker, holder);
  const fills = fillsBehind(lock, holder, loadHedgeReceipts(RECEIPTS_PATH).filter((r) => r.ref === ref), lockedAttempts(loadPending(PENDING_PATH)).filter((a) => a.ref === ref));
  return { venue: fills[0]?.venue ?? null, unitsMilli: fills.reduce((s, f) => s + f.unitsMilli, 0), costCents: fills.reduce((s, f) => s + f.costCents, 0) };
}

/** One sale_left line on the pending trail (hedgeFirst.SaleLeftRecord): a leave whose sale was not confirmed, or that closed with hedge still on the venue. */
function noteSaleLeft(args: {
  ref: string;
  ticker: string;
  holder: string | null;
  lock: ShadowPosition;
  bought: { venue: HedgeVenue | null };
  outcome: SaleLeftRecord["outcome"];
  unitsMilli: number;
  costCents: number;
  detail: string;
  receipt: HedgeReceipt | null;
}): SaleLeftRecord {
  const at = new Date().toISOString();
  const line: SaleLeftRecord = {
    type: "sale_left",
    id: `${pendingId(args.ref, at)}#leave`,
    at,
    ref: args.ref,
    ticker: args.ticker,
    ...(args.holder ? { holder: args.holder } : {}),
    game: gameKeyOf(args.ticker, args.lock.league),
    venue: args.receipt?.intent.venue ?? args.bought.venue ?? "kalshi",
    instrument: args.receipt?.intent.instrument ?? args.ticker,
    outcome: args.outcome,
    unitsMilli: args.unitsMilli,
    costCents: args.costCents,
    detail: args.detail.slice(0, 600),
    ...(args.receipt ? { receiptId: args.receipt.id } : {}),
  };
  appendPendingOrAlert(line);
  return line;
}

async function sellHedge(
  ticker: string,
  ref: string,
  lock: ShadowPosition,
  q: EarlyCloseQuote,
  /** the sale is of a real hedge and would truly leave: an ending that was not read is then `unconfirmed`, and the caller closes nothing */
  real = false,
): Promise<{ q: EarlyCloseQuote; sent: boolean; receipt: HedgeReceipt | null; note: string; unconfirmed?: string }> {
  if (!q.hedgeSale || !lock.hedgeUnitsMilli) {
    return { q, sent: false, receipt: null, note: "the hedge is on Polymarket; its sale is recorded at the book's price and the operator sells it by hand" };
  }
  if (q.hedgeSale.venue === "prophetx" && !lock.hedgeOffsetStrikeId) {
    return { q, sent: false, receipt: null, note: "the hedge is on ProphetX and the holder's side's strike is not on the record; the offset is recorded at the book's price and the operator buys it by hand" };
  }
  if (q.hedgeSale.venue === "novig" && !lock.hedgeOffsetOutcomeId) {
    return { q, sent: false, receipt: null, note: "the hedge is on Novig and the holder's own outcome is not on the record; the offset is recorded at the book's price and the operator buys it by hand" };
  }
  let intent: HedgeIntent;
  try {
    intent = hedgeSaleIntent(ticker, lock, q.hedgeSale);
  } catch (err) {
    lastScanError = `hedge sale for ${ticker}: ${String(err instanceof Error ? err.message : err)}`;
    return { q, sent: false, receipt: null, note: `the sale could not be attempted (${String(err instanceof Error ? err.message : err)}); recorded at the book's price, the operator sells by hand` };
  }
  let receipt: HedgeReceipt;
  try {
    receipt = await hedgeChoice.executor.execute(intent, ref);
  } catch (err) {
    const words = String(err instanceof Error ? err.message : err);
    lastScanError = `hedge sale for ${ticker}: ${words}`;
    // an executor that threw where the order would truly leave may have thrown after it left
    if (real) return { q, sent: false, receipt: null, note: `the sale went out and was not confirmed (${words})`, unconfirmed: words };
    return { q, sent: false, receipt: null, note: `the sale could not be attempted (${words}); recorded at the book's price, the operator sells by hand` };
  }
  try {
    appendHedgeReceipt(RECEIPTS_PATH, receipt);
  } catch (err) {
    void alerter({ kind: "ledger_write_failed", message: `could not append the hedge sale receipt for ${ref} to ${RECEIPTS_PATH}: ${String(err instanceof Error ? err.message : err)}` });
  }
  const fill = receipt.fill;
  // the order left and the venue's answer was not its final state: it may have sold (hedgeFirst.judgeHedge)
  const verdict = judgeHedge(intent, receipt);
  if (verdict.kind === "unconfirmed") {
    return { q, sent: false, receipt, note: `the sale went out and was not confirmed (${verdict.detail})`, unconfirmed: verdict.detail };
  }
  if (!fill || fill.simulated) {
    return { q, sent: false, receipt, note: `the hedge sale is recorded at the book's price and not sent (${receipt.fallbackReason ?? "simulated"}); the operator sells it by hand` };
  }
  // what the venue paid, plus the walked worst bid on whatever an IOC left unsold
  const leftMilli = Math.max(0, lock.hedgeUnitsMilli - fill.unitsMilli);
  const worstMilli = q.hedgeSale.venue === "kalshi" ? q.hedgeSale.worstPriceCents * 10 : q.hedgeSale.worstPriceMilli;
  const leftCents = Math.floor((leftMilli * worstMilli) / 10_000);
  const netCents = fill.costCents + leftCents;
  const delta = netCents - q.hedgeProceedsCents;
  const priced: EarlyCloseQuote = {
    ...q,
    hedgeProceedsCents: netCents,
    protectedAtCloseCents: q.protectedAtCloseCents + delta,
    unwindFrictionCents: q.unwindFrictionCents === null ? null : q.unwindFrictionCents - delta,
  };
  const via = fill.via === "aggregator" ? " via the aggregator's pod" : "";
  if (q.hedgeSale.venue === "prophetx") {
    const partial = leftMilli > 0 ? `; ${leftMilli / 1000} of ${lock.hedgeUnitsMilli / 1000} not offset, carried at the walked ${worstMilli} milli for the operator's hand` : "";
    return { q: priced, sent: true, receipt, note: `offset on ProphetX, order ${fill.ids.orderId ?? "?"}${via}: ${fill.unitsMilli / 1000} of the holder's side's strike bought against the hedge, ${fill.costCents}c net when the pair settles at the game${partial}` };
  }
  if (q.hedgeSale.venue === "novig") {
    const partial = leftMilli > 0 ? `; ${leftMilli / 1000} of ${lock.hedgeUnitsMilli / 1000} not offset, carried at the walked ${worstMilli} milli for the operator's hand` : "";
    return { q: priced, sent: true, receipt, note: `offset on Novig, order ${fill.ids.orderId ?? "?"}: ${fill.unitsMilli / 1000} of the holder's own outcome bought against the hedge, ${fill.costCents}c net when the pair settles at the game${partial}` };
  }
  const partial = leftMilli > 0 ? `; ${leftMilli / 1000} of ${lock.hedgeUnitsMilli / 1000} left unsold, carried at the walked ${q.hedgeSale.worstPriceCents}c for the operator to sell by hand` : "";
  return { q: priced, sent: true, receipt, note: `sold on Kalshi, order ${fill.ids.orderId ?? "?"}${via}: ${fill.unitsMilli / 1000} No at ${fill.avgPriceMilli} milli, ${fill.costCents}c net${partial}` };
}

/**
 * The holder's view of one hedge receipt: what was bought on the other side, where, at what, and
 * the ids that tie it to the venue and to our trail. Nothing about rails or strategy; the fallback
 * reason rides along for the operator's client. Shared by the lock answer and /api/shadow/receipt
 * so the receipt the holder sees a week later is the one they saw at the tap.
 */
function hedgeViewOf(receipt: HedgeReceipt) {
  const fill = receipt.fill;
  // where the other side was bought is the receipt's own fact: a lock quoted on one route may be hedged again on another
  const fillVenue = fill?.venue ?? receipt.intent.venue;
  const route: HedgeRoute = fillVenue === "polymarket" ? "polymarket" : fillVenue === "prophetx" ? "prophetx" : fillVenue === "novig" ? "novig" : "kalshi_self";
  return {
    at: receipt.at,
    /** "buy": the hedge bought at the lock; "sell": the hedge sold back at an early close (on ProphetX and Novig, the offset bought; the pair settles at the game) */
    action: receipt.intent.action ?? "buy",
    route,
    venue: HEDGE_VENUE_NAMES[route],
    ...((route === "prophetx" || route === "novig") && (receipt.intent.action ?? "buy") === "sell" ? { settlesAtGame: true } : {}),
    outcome: receipt.outcome,
    simulated: fill?.simulated ?? true,
    unitsMilli: fill?.unitsMilli ?? null,
    /** all in, fees included, milli dollars per contract */
    avgPriceMilli: fill?.avgPriceMilli ?? null,
    costCents: fill?.costCents ?? null,
    orderId: fill?.ids.orderId ?? null,
    /** how the order reached the venue: "direct" (our key), "aggregator" (the partner's pod), "book" (simulated, nothing sent) */
    via: fill && !fill.simulated ? (fill.via ?? "direct") : "book",
    fallbackReason: receipt.fallbackReason,
    receiptId: receipt.id,
  };
}

/** The locked terms an early close prices against, read off the position as written. */
function closeTermsOf(p: ShadowPosition): EarlyCloseTerms {
  // a member's own sale has no hedge leg to price; its leave is a buy-back on the member's venue (the unwind routes branch before this)
  if (p.route === "member_sale") throw new Error(`${p.ticker}: a direct lock is not priced by the early-close pricer`);
  return {
    contracts: p.contracts,
    floorCents: p.floorCents,
    capCents: p.capCents,
    creditCents: p.creditCents,
    takeCents: p.takeCents,
    hedgeUnitsMilli: hedgeUnitsOf(p),
    route: p.route,
    ...(p.hedgeStrikeId ? { hedgeStrikeId: p.hedgeStrikeId } : {}),
    ...(p.hedgeMarketId && p.hedgeOutcomeId && p.hedgeOffsetOutcomeId ? { novig: { marketId: p.hedgeMarketId, hedgeOutcomeId: p.hedgeOutcomeId, offsetOutcomeId: p.hedgeOffsetOutcomeId } } : {}),
  };
}

/** The priced lines of a close as the ledger records them; shared by the schedule and the holder's unwind. */
function closeLinesOf(q: EarlyCloseQuote) {
  return {
    yesMidCents: q.yesMidCents,
    yesFillCents: q.yesFillCents,
    positionProceedsCents: q.positionProceedsCents,
    hedgeProceedsCents: q.hedgeProceedsCents,
    feesCents: q.positionFeesCents + q.hedgeFeesCents,
    protectedAtCloseCents: q.protectedAtCloseCents,
    protectedAtMidCents: q.protectedAtMidCents,
    unwindFrictionCents: q.unwindFrictionCents,
  };
}

/**
 * The holder's view of an early-close quote: what their own sale fetches, what the protection
 * settles for between us, what they walk away with, against staying to the floor and the cap.
 * The same shape before the tap (the quote) and after it (the record), so the client paints one.
 */
function unwindViewOf(lock: ShadowPosition, q: EarlyCloseQuote) {
  return {
    contracts: lock.contracts,
    /** the holder's own sale: N Yes into the bids at this average, after the venue's fee */
    yesFillCents: q.yesFillCents,
    yesMidCents: q.yesMidCents,
    positionProceedsCents: q.positionProceedsCents,
    positionFeesCents: q.positionFeesCents,
    /** between the two parties: our hedge sale less the cap slice sold at the tap; positive is owed to the holder */
    hedgeProceedsCents: q.hedgeProceedsCents,
    fundingCents: q.fundingCents,
    closeNetCents: q.hedgeProceedsCents - q.fundingCents,
    creditCents: lock.creditCents,
    /** what the holder ends with: own sale + close net + credit */
    protectedAtCloseCents: q.protectedAtCloseCents,
    /** the same sale with no protection ever bought */
    nakedAtCloseCents: q.nakedAtCloseCents,
    /** the frictionless reference at the mid, and what crossing both books cost against it */
    protectedAtMidCents: q.protectedAtMidCents,
    unwindFrictionCents: q.unwindFrictionCents,
    /** staying: the two ends of the protected position at settlement */
    stayFloorCents: floorTotalCents(lock),
    stayCapCents: capTotalCents(lock),
  };
}

/**
 * A lock as the positions list and the receipt carry it: the terms, the tier, the result once
 * settled, the close once left. A member's own sale adds its facts and its whole-position totals,
 * which are what settlement pays (the per-contract figures are those divided down).
 */
function lockSummaryOf(L: ShadowPosition) {
  return {
    at: L.at,
    status: L.status,
    contracts: L.contracts,
    floorCents: L.floorCents,
    capCents: L.capCents,
    creditCents: L.creditCents,
    route: L.route,
    eventTimeIso: L.eventTimeIso,
    ...(L.generation ? { generation: L.generation } : {}),
    ...(L.tier ? { tier: L.tier } : {}),
    ...(L.holderVenue ? { holderVenue: L.holderVenue } : {}),
    ...(L.memberSale ? { memberSale: memberSaleViewOf(L.memberSale), floorTotalCents: L.memberSale.floorTotalCents, capTotalCents: L.memberSale.capTotalCents, compared: comparedViewOf(L.memberSale.compared) } : {}),
    // a rule the member had set placed the order (memberRules.ts): which rule, and the level it was set at
    ...(L.memberRule ? { memberRule: { kind: L.memberRule.kind, atCents: L.memberRule.atCents, ...(L.memberRule.atCashCents !== undefined ? { atCashCents: L.memberRule.atCashCents } : {}) } } : {}),
    ...(L.result ? { result: L.result, protectedCents: L.protectedCents, nakedCents: L.nakedCents, settledAt: L.settledAt } : {}),
    ...closedViewOf(L),
    ...(L.closeMemberBuyBack ? { memberBuyBack: L.closeMemberBuyBack } : {}),
  };
}

/** A lock's close, once it has one, as the receipt and the positions list carry it. */
function closedViewOf(lock: ShadowPosition) {
  if (lock.status !== "closed") return {};
  return {
    closedAt: lock.closedAt,
    protectedCents: lock.protectedCents,
    nakedCents: lock.nakedCents,
    closeNetCents: closeNetCents(lock),
    closeYesFillCents: lock.closeYesFillCents,
    closeYesMidCents: lock.closeYesMidCents,
    closeFeesCents: lock.closeFeesCents,
    closeUnwindFrictionCents: lock.closeUnwindFrictionCents,
    closeSource: lock.closeSource,
    closeHedgeSent: lock.closeHedgeSent,
  };
}

/**
 * Refuse an unwind the pricers would, before any book is read. Open positions only; on the hedged
 * routes the early-close margin before the lock (the same one the schedule keeps) is the holder's
 * last moment to leave. A member's sale has no such moment while in play is on: the leave is a
 * buy-back of their own contracts on their own venue, so it stands for as long as the venue trades
 * the market (a live game included); the venue's own close is the end of it.
 */
const leaveLastMsOf = (lock: ShadowPosition): number | null => (lock.route === "member_sale" && memberInPlay ? null : Date.parse(lock.eventTimeIso) - earlyCloseRule.marginMs);
function unwindRefusal(lock: ShadowPosition | undefined, ticker: string, nowMs: number): { status: number; body: Record<string, unknown> } | null {
  if (!lock) return { status: 404, body: { ok: false, error: "no_lock", message: ticker ? "This market is not on the record." : "?ticker= names the lock" } };
  if (lock.status !== "open") {
    const said = lock.status === "closed" ? "This position was already left early." : lock.status === "settled" ? "This position has settled; there is nothing to leave." : "This position was voided; there is nothing to leave.";
    return { status: 409, body: { ok: false, error: "not_open", status: lock.status, message: said } };
  }
  // a combination cashed out through the venue's firms has nothing to buy it back from: the lock stands to settlement
  if (lock.memberSale?.combo) return { status: 409, body: { ok: false, error: "combo_no_buyback", code: "combo_no_buyback", message: `A combo lock stays to settlement; ${VENUE_NAMES[MEMBER_VENUE]} has no offers to buy a combo back from.` } };
  const lastMs = leaveLastMsOf(lock);
  if (lastMs === null) return null;
  if (!Number.isFinite(lastMs) || nowMs > lastMs) {
    return {
      status: 409,
      body: { ok: false, error: "too_late", message: `Leaving early closes ${Math.round(earlyCloseRule.marginMs / 60_000)} minutes before the start; the lock runs to settlement now.`, lastIso: Number.isFinite(lastMs) ? new Date(lastMs).toISOString() : null },
    };
  }
  return null;
}

/**
 * The receipt that stands for a lock: the latest live fill on the trail for its ticker since the
 * lock was written; else the latest receipt since then; null when the trail has none (a lock
 * re-done after a reset never inherits the old lock's hedge).
 */
/** The hedge trail's ref for a lock: the ticker, suffixed with the holder when there is one, so two holders' hedges on one market stay apart. */
const hedgeRefFor = (ticker: string, holder: string | null): string => (holder ? `${ticker}@${holder}` : ticker);

function receiptForLock(ref: string, lockAtIso: string, action: "buy" | "sell" = "buy"): HedgeReceipt | null {
  const since = loadHedgeReceipts(RECEIPTS_PATH).filter((r) => r.ref === ref && r.at >= lockAtIso && (r.intent.action ?? "buy") === action);
  const live = since.filter((r) => r.fill && !r.fill.simulated);
  return live.at(-1) ?? since.at(-1) ?? null;
}

/**
 * The open record for one quoted candidate: the terms, the hedge as quoted, the counterfactuals
 * from the same books, the venue's rule pinned. Shared by the scan and the lock so a person's
 * position is written exactly as the scan would have written it, plus `source`.
 */
function openRecordFor(
  res: CandidateResult,
  q: Extract<CrossQuoteResult, { ok: true }>,
  evBps: number,
  scanAtIso: string,
  source?: "lock",
): Parameters<typeof appendShadowRecord>[1] {
  const route = res.route ?? "kalshi_self";
  // Same books, same instant: what every other rule would have written.
  let counterfactuals: ShadowCounterfactuals | undefined;
  try {
    counterfactuals = counterfactualsFor(
      {
        route,
        ticker: res.market.ticker,
        lockTimeIso: res.eventTimeIso,
        pair: res.pair,
        markCents: res.markCents,
        entryCents: res.position.entryCents,
        contracts: q.contracts,
        now: new Date(scanAtIso),
        // a lock taken in play is compared under the config it was quoted with (the lead-time gate set aside)
        config: res.inPlay ? inPlayConfig(searchConfig()) : searchConfig(),
        books: res.books,
        // the own sale and the better bid: the market's offer as this scan holds it, and the holder's venue as the routing judged it
        holderAskCents: res.market.yesAskCents,
        ...(res.routing ? { settlement: { holderVenue: res.routing.holderVenue, holderRules: res.routing.holderRules, probabilities: res.routing.probabilities } } : {}),
      },
      q,
    );
  } catch (err) {
    // The live record must never be lost to a counterfactual failure.
    lastScanError = `counterfactuals for ${res.market.ticker}: ${String(err instanceof Error ? err.message : err)}`;
  }
  return {
    type: "open",
    at: new Date().toISOString(),
    ticker: res.market.ticker,
    kind: res.kind,
    league: res.league,
    sideName: res.sideName,
    eventTitle: res.eventTitle,
    eventTimeIso: res.eventTimeIso,
    contracts: q.contracts,
    markCents: res.markCents,
    floorCents: q.floorCents,
    capCents: q.capCents,
    creditCents: q.creditCents,
    evCostBps: evBps,
    route,
    feesCents: q.feesCents,
    takeCents: q.takeCents,
    hedgeCostCents: q.hedge.costCents + q.feesCents,
    hedgeUnitsMilli: "sharesMilli" in q.hedge ? q.hedge.sharesMilli : q.hedge.contractsMilli,
    tier: q.tier,
    takeRule: q.takeRule,
    takeShareCents: q.takeShareCents,
    takeMinimumCents: q.takeMinimumCents,
    ...(counterfactuals ? { counterfactuals } : {}),
    ...(res.bookOrigins ? { bookOrigins: res.bookOrigins } : {}),
    ...(q.hedge.venue === "polymarket" ? { hedgeTokenId: q.hedge.tokenId } : {}),
    ...(q.hedge.venue === "prophetx" ? { hedgeStrikeId: q.hedge.strikeId, ...(q.hedge.offsetStrikeId ? { hedgeOffsetStrikeId: q.hedge.offsetStrikeId } : {}) } : {}),
    ...(q.hedge.venue === "novig" ? { hedgeMarketId: q.hedge.marketId, hedgeOutcomeId: q.hedge.outcomeId, hedgeOffsetOutcomeId: q.hedge.offsetOutcomeId } : {}),
    ...(res.routing ? { holderVenue: res.routing.holderVenue, routing: res.routing } : {}),
    // the rule the holder's payout will be judged under: the holder's venue's own text (for a
    // ProphetX or Novig holder its published league rules, with Kalshi's market text kept as the
    // reference the result is read from); for a Kalshi holder the market's text this second
    ...rulePinsFor(res),
    ...(source ? { source, entryCents: res.position.entryCents } : {}),
  };
}

/**
 * The pins an opening record carries. A Kalshi holder: `rule` is the market's own text as read now.
 * A holder elsewhere: `rule` is that venue's published rules for the league (the sentences the
 * routing priced the tails from, hashed, with the venue's page and the read date), and
 * `referenceRule` is the Kalshi market text, the market the result is read from at settlement.
 */
function rulePinsFor(res: CandidateResult): { rule: RuleEvidence | null; referenceRule?: RuleEvidence | null } {
  const kalshi = pinRule({
    venue: "kalshi",
    marketId: res.market.ticker,
    ruleText: kalshiRuleText(res.market),
    sourceUrl: kalshiRuleUrl(res.market.ticker, kalshiBase()),
    readAtIso: new Date().toISOString(),
  });
  const holder = res.routing?.holderVenue;
  if (!holder || holder === "kalshi" || !res.routing) return { rule: kalshi };
  return { rule: pinVenueRules({ venue: holder, marketId: res.market.ticker, cells: res.routing.holderRules }), referenceRule: kalshi };
}

/**
 * The text a pin is checked against at settlement: a market pin against the market's text as the
 * result read carries it; a venue-rules pin against the same venue's rules for the league as they
 * read now (the record's own table, so an edit to the sentences since the pin is said).
 */
function ruleTextNowFor(p: ShadowPosition, result: { rulesPrimary?: string | null; rulesSecondary?: string | null }): string {
  if (p.rule?.basis === "rules" && p.holderVenue) return venueRulesText(rulesFor(p.holderVenue, p.league));
  return kalshiRuleText(result);
}

/** The retail shape of a quoted game for the lock client: the event, the odds, the terms. Nothing about the hedge. */
function retailOneQuote(res: CandidateResult, evBps: number | null) {
  return {
    ticker: res.market.ticker,
    kind: res.kind,
    league: res.league,
    sideName: res.sideName,
    eventTitle: res.eventTitle,
    eventTimeIso: res.eventTimeIso,
    markCents: res.markCents,
    contracts: res.position.contracts,
    entryCents: res.position.entryCents,
    quote: retailCrossQuote(res.quote),
    evCostBps: evBps,
  };
}

/**
 * The same quote headed at another of its tiers, when the venues funded it: the top-level terms
 * become that tier's, the others ride along unchanged. A parlay at its last pick heads with the
 * highest floor (PARLAY_LAST_PICK_TIER); a single keeps the engine's default.
 */
function headedAt(res: CandidateResult, tier: ProtectionTier): CandidateResult {
  if (!res.quote.ok) return res;
  const terms = res.quote.tiers[tier];
  if (!terms || res.quote.tier === tier) return res;
  return { ...res, quote: { ...res.quote, ...terms, tier }, evBps: terms.evCostBps };
}

/**
 * The lock routes (gated by the lock key or the operator token; 404 when no key is configured):
 *   GET  /api/shadow/markets?league=   the games the engine can protect, and which are already on the record
 *   GET  /api/shadow/quote?ticker=&contracts=&entry=&venue=&parlay=   one position, priced now, retail shape (parlay=1:
 *        a ticket at its last pick, headed at the highest floor rather than the default tier), with
 *        `routing` (hedgeRouting.ts): the holder's venue (`venue`: kalshi, prophetx, novig; absent Kalshi), the
 *        hedge venue chosen against it and why, each route's cost all in (EV plus the tails priced), the tails
 *        in the holder's venue's words; with the operator token, also the engine's route verdicts and the pin
 *   GET  /api/shadow/picks?picks=SEA:CHI:Mon,BAL:JAX:Thu   a parlay's picks placed on the markets (open game
 *        markets and those settled in the last two weeks): each open, won or lost; whether the ticket is at its
 *        last pick and which market that is (parlayPicks.ts)
 *   POST /api/shadow/lock {ticker, contracts, entryCents?, tier?, venue?, parlay?}   quote again (the lock is at the tap),
 *        with `parlay` {picks, stakeCents, payoutCents} the position is a parlay at its last pick: the picks are
 *        read again here and the lock is refused (409 parlay_busted, parlay_not_last_pick, parlay_size…) unless
 *        every other pick hit, `ticker` is the one left and has not started, and the size is at most the payout;
 *        write the open record with source "lock" (holderVenue and routing on it), fill the hedge on the
 *        chosen venue, answer with the terms, the hedge receipt's outcome and the routing
 *   GET  /api/shadow/receipt?ticker=   the lock's terms, the hedge behind them and the routing, any time after
 *   GET  /api/shadow/unwind/quote?ticker=   leaving early, priced now from the live books (earlyClose.ts), nothing written
 *   POST /api/shadow/unwind {ticker}   quote again at the tap, write the close line (source "unwind"), answer with it
 */
async function handleLockRoutes(req: IncomingMessage, res: ServerResponse, url: URL, holder: string | null, operator = false, memberOnly = false): Promise<void> {
  // a cookie member (the hosted page) acts in the member venue's lane alone: never a venue account
  // of ours, never a quote or a lock that the protection would hedge with our capital
  const memberOnlyRefusal = () => sendJson(res, 403, { ok: false, error: "member_only", code: "member_only", message: `This session can only lock in positions in your own ${VENUE_NAMES[MEMBER_VENUE]} account.` });
  if (!quoteOneFn || !listGameMarketsFn) {
    sendJson(res, 503, { ok: false, error: "engine_not_ready", message: "the scanner is still loading" });
    return;
  }
  const atIso = new Date().toISOString();
  // this caller's own locks: what they see as Protected, what they may not lock twice
  const ownLedger = lockLedgerPathFor(holder);
  const realOnly = isRealOnly(REAL_ONLY, holder);
  // THE USER TERMS: where this caller stands on the version in force. The shared key and the
  // operator acting for nobody are not asked; a named holder is, on the quote and on the tap.
  const standing = termsStanding(TERMS, TERMS.required && holder !== null ? loadTermsAcceptances(TERMS_PATH) : [], holder);
  if (url.pathname === "/api/shadow/terms") {
    sendJson(res, 200, {
      ok: true,
      at: atIso,
      ...(holder ? { holder } : {}),
      required: TERMS.required,
      asked: standing.asked,
      ...(TERMS.terms ? { version: TERMS.terms.version, url: TERMS.terms.url } : {}),
      ...(standing.asked ? { accepted: standing.accepted, ...(standing.accepted ? { acceptedAt: standing.at, by: standing.by } : {}) } : {}),
    });
    return;
  }
  if (url.pathname === "/api/shadow/terms/accept") {
    if (req.method !== "POST") {
      sendJson(res, 405, { ok: false, error: "method_not_allowed", message: "POST a JSON body {version}" });
      return;
    }
    if (holder === null) {
      sendJson(res, 400, { ok: false, error: "no_holder", message: "An acceptance is recorded for a named holder: use the holder's own key, or the operator's token with holder= and how." });
      return;
    }
    // the holder's own tap, or the operator recording an acceptance received another way (which has to say how)
    const by = operator ? "operator" : "holder";
    const asked = parseAcceptRequest(await readJsonBody(req), TERMS, by);
    if (!asked.ok || !TERMS.terms) {
      sendJson(res, TERMS.required && TERMS.terms ? 400 : 409, { ok: false, error: "bad_request", message: asked.ok ? "the terms on this service cannot be accepted right now" : asked.error });
      return;
    }
    if (standing.asked && standing.accepted) {
      sendJson(res, 200, { ok: true, at: atIso, holder, already: true, version: standing.version, url: standing.url, acceptedAt: standing.at, by: standing.by });
      return;
    }
    const ua = String(req.headers["user-agent"] ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
    try {
      appendTermsAcceptance(TERMS_PATH, { type: "terms_accepted", at: atIso, holder, version: TERMS.terms.version, url: TERMS.terms.url, by, ...(asked.how ? { how: asked.how } : {}), ...(by === "holder" && ua ? { userAgent: ua } : {}) });
    } catch (err) {
      void alerter({ kind: "ledger_write_failed", message: `could not append the terms acceptance for ${holder} to ${TERMS_PATH}: ${String(err instanceof Error ? err.message : err)}` });
      sendJson(res, 500, { ok: false, error: "record_unwritable", message: "The acceptance could not be written; nothing changed. Try again." });
      return;
    }
    sendJson(res, 200, { ok: true, at: atIso, holder, already: false, version: TERMS.terms.version, url: TERMS.terms.url, acceptedAt: atIso, by });
    return;
  }
  if ((url.pathname === "/api/shadow/quote" || url.pathname === "/api/shadow/lock") && standing.asked && !standing.accepted) {
    // refused before anything is priced, written or sent; reading the record and leaving early are never behind this
    termsRefusals += 1;
    sendJson(res, 200, { ok: false, at: atIso, ...TERMS_NOT_ACCEPTED, message: termsRefusalMessage(standing.terms), ...(standing.terms ? { terms: standing.terms } : {}) });
    return;
  }
  if (url.pathname === "/api/shadow/markets") {
    // held: a lock this holder has on the market that is open, settled or void; one whose protection was removed frees the market
    const held = new Set(loadShadowPositions(ownLedger).filter((p) => p.status !== "closed").map((p) => p.ticker));
    const league = url.searchParams.get("league") ?? undefined;
    const markets = await listGameMarketsFn(league);
    sendJson(res, 200, {
      ok: true,
      at: atIso,
      ...(holder ? { holder } : {}),
      ext: extConfig(),
      // a market this holder already locked is on record, not protectable again
      markets: markets.map((m) => ({ ...m, onRecord: held.has(m.ticker), protectable: m.protectable && !held.has(m.ticker), ...(held.has(m.ticker) ? { notProtectable: "on_record" } : {}), live: tickerIsArmed(m.ticker) })),
    });
    return;
  }
  if (url.pathname === "/api/shadow/picks") {
    // a parlay's picks placed on the service's markets, each open, won or lost, and whether the
    // ticket is at its last pick (parlayPicks.ts): what the extension draws under a parlay card
    const queries = parsePickQueries(url.searchParams.get("picks"));
    if (!queries || queries.length < 2) {
      sendJson(res, 400, { ok: false, error: "bad_request", message: "picks must list two or more club codes, each as CODE[:OPP[:DAY]], comma separated" });
      return;
    }
    const view = await picksViewFor(queries);
    sendJson(res, 200, { ok: true, at: atIso, ...view });
    return;
  }
  if (url.pathname === "/api/shadow/ext-telemetry") {
    if (req.method !== "POST") {
      sendJson(res, 405, { ok: false, error: "method_not_allowed", message: "POST a JSON body {venue, page, version, counts}" });
      return;
    }
    const parsed = parseExtTelemetry(await readJsonBody(req), atIso);
    if (!parsed.ok) {
      sendJson(res, 400, { ok: false, error: "bad_request", message: parsed.error });
      return;
    }
    extTelemetry.add(parsed.row);
    sendJson(res, 200, { ok: true, at: atIso });
    return;
  }
  if (url.pathname.startsWith("/api/shadow/member")) {
    // THE MEMBER'S CONNECTION: state, the venue's authorize URL to open, or the disconnect; and
    // the page's reads beside it: account (handle, balance), games (what the venue lists that we
    // protect) and history (this member's own records). The member is this caller (their holder
    // alias; "shared" on the shared key). Never a token.
    const member = memberKeyOf(holder);
    if (!memberSessions) {
      sendJson(res, 404, { ok: false, error: "member_app_off", message: "The member app is not configured on this service.", ...(memberApp.notes.length ? { notes: memberApp.notes } : {}) });
      return;
    }
    if (url.pathname.startsWith("/api/shadow/member/combo/")) {
      // BUILDING A COMBINATION: POST .../combo/quote {legs: [tickers], stakeCents} asks the venue's firms,
      // nothing placed; GET .../combo/quote?rfq= reads the answer as it stands; POST .../combo/buy
      // {rfqId, amount} takes the price shown, or answers with the price now; POST .../combo/cancel {rfqId}.
      const VN = VENUE_NAMES[MEMBER_VENUE];
      const act = url.pathname.slice("/api/shadow/member/combo/".length);
      if (!comboBuildOn() || !["quote", "buy", "cancel"].includes(act)) {
        sendJson(res, 404, { ok: false, error: "combo_off", code: "combo_off", message: `Combos are not switched on here; build one on ${VN} and it lands in your portfolio.` });
        return;
      }
      if (act === "quote" && req.method === "GET") {
        const rfqId = url.searchParams.get("rfq");
        const open = isRfqId(rfqId) ? comboBuildOpen(member, rfqId) : null;
        if (!open) {
          sendJson(res, 200, { ok: false, at: atIso, code: "quote_lapsed", combo: true, message: `${VN}'s price lapsed. Ask again.` });
          return;
        }
        if (!comboDesk().liveBest(open.request)) await comboDesk().waitBest(member, open.request.rfqId, comboWaits.buyMs);
        sendJson(res, 200, { ok: true, at: atIso, ...(holder ? { holder } : {}), combo: comboBuildView(open.request, open.picks, null, open.holds) });
        return;
      }
      if (req.method !== "POST") {
        sendJson(res, 405, { ok: false, error: "method_not_allowed", message: "POST a JSON body" });
        return;
      }
      const body = ((await readJsonBody(req)) ?? {}) as Record<string, unknown>;
      if (act === "cancel") {
        if (isRfqId(body.rfqId) && comboBuilds.get(body.rfqId)?.member === member) {
          comboBuilds.delete(body.rfqId);
          await comboDesk().cancel(member, body.rfqId).catch(() => undefined);
        }
        sendJson(res, 200, { ok: true, at: atIso });
        return;
      }
      if (standing.asked && !standing.accepted) {
        // the same gate as the lock and the buy: refused before anything is asked of the venue
        termsRefusals += 1;
        sendJson(res, 200, { ok: false, at: atIso, ...TERMS_NOT_ACCEPTED, message: standing.terms ? "Read and accept the terms on Portfolio to buy here." : termsRefusalMessage(standing.terms), ...(standing.terms ? { terms: standing.terms } : {}) });
        return;
      }
      if (!memberSessions.state(member).connected) {
        sendJson(res, 409, { ok: false, error: "member_not_connected", code: "member_not_connected", message: `Connect your ${VN} account first.`, member: memberView(member) });
        return;
      }
      if (act === "quote") {
        const legs = Array.isArray(body.legs) ? body.legs : null;
        if (!legs || legs.length > COMBO_LEGS_CEILING || legs.some((t) => typeof t !== "string" || !t.trim() || t.length > 80)) {
          sendJson(res, 400, { ok: false, at: atIso, error: "bad_request", code: "bad_request", message: "legs is required: the tickers picked" });
          return;
        }
        const spend = parseSpendCents(body.stakeCents, memberBuy);
        if (!spend.ok) {
          sendJson(res, spend.code === "bad_request" ? 400 : 200, { ok: false, at: atIso, error: spend.code, code: spend.code, message: spend.message });
          return;
        }
        const r = await comboBuildAsk(member, (legs as string[]).map((t) => t.trim()), spend.spendCents);
        if (!r.ok) sendJson(res, r.status, { at: atIso, ...r.body });
        else sendJson(res, 200, { ok: true, at: atIso, ...(holder ? { holder } : {}), ...r.body });
        return;
      }
      if (!isRfqId(body.rfqId) || !isMoneyString(body.amount)) {
        sendJson(res, 400, { ok: false, at: atIso, error: "bad_request", code: "bad_request", message: "rfqId and amount are required: the request and the firm's amount the member was shown" });
        return;
      }
      // one combo buy at a time per member: a second tap while the first is at the venue is not a second order
      const flight = inFlightKey(holder, "combo-buy");
      if (lockInFlight.has(flight)) {
        sendJson(res, 409, { ok: false, at: atIso, error: "buy_in_flight", code: "buy_in_flight", message: "This buy is at the venue right now." });
        return;
      }
      lockInFlight.add(flight);
      try {
        await comboBuildBuy(res, holder, body.rfqId, body.amount, atIso, ruleAskWithBuy(body), ownLedger);
      } finally {
        lockInFlight.delete(flight);
      }
      return;
    }
    if (url.pathname === "/api/shadow/member/buy" || url.pathname === "/api/shadow/member/buy/quote") {
      // THE BUY TICKET (memberBuy.ts): GET .../buy/quote?ticker=&spend=<cents> prices it, nothing sent;
      // POST .../buy {ticker, spendCents, shown} sends the order shown, or answers with the new price.
      const VN = VENUE_NAMES[MEMBER_VENUE];
      if (!memberBuy.on) {
        sendJson(res, 404, { ok: false, error: "member_buy_off", code: "member_buy_off", message: `Buying is not switched on here; buy on ${VN} and it lands in your portfolio.` });
        return;
      }
      const quoteOnly = url.pathname === "/api/shadow/member/buy/quote";
      if (!quoteOnly && req.method !== "POST") {
        sendJson(res, 405, { ok: false, error: "method_not_allowed", message: "POST a JSON body {ticker, spendCents, shown}" });
        return;
      }
      const body = (quoteOnly ? {} : ((await readJsonBody(req)) ?? {})) as Record<string, unknown>;
      const ticker = String((quoteOnly ? url.searchParams.get("ticker") : body.ticker) ?? "").trim();
      if (!ticker || ticker.length > 80) {
        sendJson(res, 400, { ok: false, error: "bad_request", code: "bad_request", message: "ticker is required" });
        return;
      }
      if (standing.asked && !standing.accepted) {
        // the same gate as the lock: refused before anything is priced or sent
        termsRefusals += 1;
        sendJson(res, 200, { ok: false, at: atIso, ticker, ...TERMS_NOT_ACCEPTED, message: standing.terms ? "Read and accept the terms on Portfolio to buy here." : termsRefusalMessage(standing.terms), ...(standing.terms ? { terms: standing.terms } : {}) });
        return;
      }
      const spend = parseSpendCents(quoteOnly ? url.searchParams.get("spend") : body.spendCents, memberBuy);
      if (!spend.ok) {
        sendJson(res, spend.code === "bad_request" ? 400 : 200, { ok: false, at: atIso, ticker, error: spend.code, code: spend.code, message: spend.message });
        return;
      }
      if (quoteOnly) {
        const bp = await memberBuyPriced(member, ticker, spend.spendCents, false);
        if (!bp.ok) sendJson(res, bp.status, { at: atIso, ticker, ...bp.body });
        else sendJson(res, 200, { ok: true, at: atIso, ...(holder ? { holder } : {}), buy: memberBuyViewOf(bp.priced) });
        return;
      }
      const shown = parseBuyShown(body.shown);
      if (!shown) {
        sendJson(res, 400, { ok: false, at: atIso, ticker, error: "bad_request", code: "bad_request", message: "shown is required: the contracts and the limit price the member was shown" });
        return;
      }
      // one buy of a side at a time per member: a second tap while the first is at the venue is not a second order
      const flight = inFlightKey(holder, `buy:${ticker}`);
      if (lockInFlight.has(flight)) {
        sendJson(res, 409, { ok: false, at: atIso, ticker, error: "buy_in_flight", code: "buy_in_flight", message: "This buy is at the venue right now." });
        return;
      }
      lockInFlight.add(flight);
      try {
        await memberBuyNow(res, holder, ticker, spend.spendCents, shown, atIso, ruleAskWithBuy(body), ownLedger);
      } finally {
        lockInFlight.delete(flight);
      }
      return;
    }
    if (url.pathname === "/api/shadow/member/cover" || url.pathname === "/api/shadow/member/cover/quote") {
      // THE LAST PICK OF A COMBO (memberCover.ts): GET .../cover/quote?ticker=<the combo's>&spend=<cents> prices a buy of the
      // other club in the last game, nothing sent; POST .../cover {ticker, spendCents, shown} sends the order shown, or answers with the new price.
      if (!memberLastLegOn()) {
        sendJson(res, 404, { ok: false, error: "last_leg_off", code: "last_leg_off", message: "Keeping a combo open on its last pick is not switched on here." });
        return;
      }
      const quoteOnly = url.pathname === "/api/shadow/member/cover/quote";
      if (!quoteOnly && req.method !== "POST") {
        sendJson(res, 405, { ok: false, error: "method_not_allowed", message: "POST a JSON body {ticker, spendCents, shown}" });
        return;
      }
      const body = (quoteOnly ? {} : ((await readJsonBody(req)) ?? {})) as Record<string, unknown>;
      const ticker = String((quoteOnly ? url.searchParams.get("ticker") : body.ticker) ?? "").trim();
      if (!ticker || ticker.length > 80 || !isComboTicker(ticker)) {
        sendJson(res, 400, { ok: false, error: "bad_request", code: "bad_request", message: "ticker is required: the combo's" });
        return;
      }
      if (standing.asked && !standing.accepted) {
        // the same gate as the lock and the buy: refused before anything is priced or sent
        termsRefusals += 1;
        sendJson(res, 200, { ok: false, at: atIso, ticker, ...TERMS_NOT_ACCEPTED, message: standing.terms ? "Read and accept the terms on Portfolio first." : termsRefusalMessage(standing.terms), ...(standing.terms ? { terms: standing.terms } : {}) });
        return;
      }
      const spend = parseSpendCents(quoteOnly ? url.searchParams.get("spend") : body.spendCents, memberBuy);
      if (!spend.ok) {
        sendJson(res, spend.code === "bad_request" ? 400 : 200, { ok: false, at: atIso, ticker, error: spend.code, code: spend.code, message: spend.message });
        return;
      }
      if (quoteOnly) {
        const cp = await memberCoverPriced(member, ticker, spend.spendCents, false);
        if (!cp.ok) sendJson(res, cp.status, { at: atIso, ticker, ...cp.body });
        else sendJson(res, 200, { ok: true, at: atIso, ...(holder ? { holder } : {}), cover: memberCoverViewOf(cp.priced) });
        return;
      }
      const shown = parseBuyShown(body.shown);
      if (!shown) {
        sendJson(res, 400, { ok: false, at: atIso, ticker, error: "bad_request", code: "bad_request", message: "shown is required: the contracts and the limit price the member was shown" });
        return;
      }
      // one cover of a ticket at a time per member: a second tap while the first is at the venue is not a second order
      const flight = inFlightKey(holder, `cover:${ticker}`);
      if (lockInFlight.has(flight)) {
        sendJson(res, 409, { ok: false, at: atIso, ticker, error: "buy_in_flight", code: "buy_in_flight", message: "This order is at the venue right now." });
        return;
      }
      lockInFlight.add(flight);
      try {
        await memberCoverNow(res, holder, ticker, spend.spendCents, shown, atIso);
      } finally {
        lockInFlight.delete(flight);
      }
      return;
    }
    if (url.pathname === "/api/shadow/member/rule") {
      // A RULE on one position (memberRules.ts): stake back, a stop, both or neither
      if (!memberRulesOn()) {
        sendJson(res, 404, { ok: false, error: "rules_off", code: "rules_off", message: "Rules are not on here." });
        return;
      }
      if (req.method !== "POST") {
        sendJson(res, 405, { ok: false, error: "method_not_allowed", message: "POST a JSON body {ticker, stakeBack, stop}" });
        return;
      }
      if (standing.asked && !standing.accepted) {
        // the same gate as the lock: a rule places the member's order, so it is behind the terms too
        termsRefusals += 1;
        sendJson(res, 200, { ok: false, at: atIso, ...TERMS_NOT_ACCEPTED, message: standing.terms ? "Read and accept the terms on Portfolio first." : termsRefusalMessage(standing.terms), ...(standing.terms ? { terms: standing.terms } : {}) });
        return;
      }
      await memberRuleSet(res, holder, await readJsonBody(req), ownLedger, atIso);
      return;
    }
    if (url.pathname === "/api/shadow/member/account" || url.pathname === "/api/shadow/member/games") {
      if (!memberSessions.state(member).connected) {
        sendJson(res, 409, { ok: false, error: "member_not_connected", code: "member_not_connected", message: `Connect your ${VENUE_NAMES[MEMBER_VENUE]} account first.`, member: memberView(member) });
        return;
      }
      try {
        if (url.pathname === "/api/shadow/member/account") {
          const a = await memberAccount(member, url.searchParams.get("fresh") === "1");
          sendJson(res, 200, { ok: true, at: atIso, ...(holder ? { holder } : {}), member: memberView(member), ...a });
          return;
        }
        const held = new Set(currentShadowPositions(loadShadowPositions(ownLedger)).filter((p) => p.status !== "closed").map((p) => p.ticker));
        let positions: MemberHolderPosition[] = [];
        try {
          positions = await refreshMemberPositions(member, false);
        } catch {
          // the games list stands without the holdings; the rows say "in your portfolio" only when known
        }
        for (const p of positions) if (p.ticker) held.add(p.ticker);
        const g = await memberGames(member, held);
        // auto: with the buy ticket on, a look at the games is when the venue is asked whether it runs combos. The list waits
        // a moment for that answer (the join is one round trip, asked once per recheck window), so the first look carries it.
        if (memberBuy.on) await Promise.race([probeComboRfq(member), new Promise<void>((r) => setTimeout(r, COMBO_PROBE_WAIT_MS).unref())]);
        sendJson(res, 200, { ok: true, at: atIso, ...(holder ? { holder } : {}), cutoffMinutes: protectCutoffMinutes, inPlay: memberInPlay, venueUrl: MEMBER_APP_VENUE_URL, buy: memberBuyView(memberBuy), ...(comboBuildOn() ? { combo: { on: true, minLegs: COMBO_MIN_LEGS, maxLegs: memberComboMaxLegs } } : {}), ...g });
      } catch (err) {
        const r = memberRefusal(err);
        sendJson(res, r.status, { at: atIso, ...r.body });
      }
      return;
    }
    if (url.pathname === "/api/shadow/member/history") {
      // every lock this member ever made, newest first: open ones are on Portfolio, the rest is History;
      // beside them the member's own buys from the Games tab (memberBuy.ts), so History is everything this page did for them
      let buys: ReturnType<typeof memberBuysOf> = [];
      try {
        buys = memberBuysOf(loadMemberBuys(MEMBER_BUYS_PATH), member);
      } catch {
        // the locks stand without the buys; the file is the operator's count, not the member's position
      }
      const all = loadShadowPositions(ownLedger)
        .filter((L) => L.holderVenue === MEMBER_VENUE || L.route === "member_sale")
        .map((L) => ({ ticker: L.ticker, league: L.league, side: L.sideName, event: L.eventTitle, ...lockSummaryOf(L) }))
        .sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
      sendJson(res, 200, { ok: true, at: atIso, ...(holder ? { holder } : {}), records: all, buys });
      return;
    }
    if (url.pathname === "/api/shadow/member/connect") {
      const { url: authorize } = memberSessions.beginConnect(member);
      memberConnectOrigin.set(member, isMemberAppHost(req) && MEMBER_APP_ORIGIN ? MEMBER_APP_ORIGIN : "");
      sendJson(res, 200, { ok: true, at: atIso, ...(holder ? { holder } : {}), member: memberView(member), url: authorize });
      return;
    }
    if (url.pathname === "/api/shadow/member/disconnect") {
      if (req.method !== "POST") {
        sendJson(res, 405, { ok: false, error: "method_not_allowed", message: "POST to disconnect" });
        return;
      }
      // the member's combo socket goes with the grant
      comboDeskInst?.drop(member);
      // nothing of theirs is placed once the grant is gone: every rule they had set ends with it
      endMemberRulesOf(member, "disconnected");
      const had = await memberSessions.disconnect(member);
      memberPositionsCache.delete(member);
      sendJson(res, 200, { ok: true, at: atIso, ...(holder ? { holder } : {}), disconnected: had, member: memberView(member) });
      return;
    }
    sendJson(res, 200, { ok: true, at: atIso, ...(holder ? { holder } : {}), member: memberView(member) });
    return;
  }
  if (url.pathname === "/api/shadow/positions") {
    const member = memberKeyOf(holder);
    const mv = memberView(member);
    const memberOn = Boolean(mv && mv.connected);
    const ownVenue = memberOnly ? null : venueClient;
    if (!ownVenue && !memberOn) {
      sendJson(res, 200, { ok: true, at: atIso, configured: false, positions: [], ...(venueClientNote && !memberOnly ? { note: venueClientNote } : {}), ...(mv ? { member: mv } : {}) });
      return;
    }
    const fresh = url.searchParams.get("fresh") === "1";
    // the holder's venue account (read-only key) and their connected member account, side by side; each read fails on its own
    const notes: string[] = [];
    let venueRows: HolderPosition[] = [];
    let venueReadAt: number | null = null;
    if (ownVenue) {
      try {
        venueRows = await refreshPositions(fresh);
        venueReadAt = positionsCache?.at ?? null;
      } catch (err) {
        notes.push(`venue read failed: ${String(err instanceof Error ? err.message : err)}`);
      }
    }
    let memberRows: MemberHolderPosition[] = [];
    let memberReadAt: number | null = null;
    if (memberOn) {
      try {
        memberRows = await refreshMemberPositions(member, fresh);
        memberReadAt = memberPositionsCache.get(member)?.at ?? null;
      } catch (err) {
        notes.push(`${VENUE_NAMES[MEMBER_VENUE]} read failed: ${memberRefusal(err).body.message as string}`);
      }
    }
    if (venueReadAt === null && memberReadAt === null) {
      sendJson(res, 200, { ok: false, at: atIso, configured: true, error: "venue_read_failed", message: notes.join("; ") || "no read yet", ...(mv ? { member: mv } : {}) });
      return;
    }
    // what the record already holds for each matched market: the client shows Protected, not Lock in
    const locks = new Map(currentShadowPositions(loadShadowPositions(ownLedger)).map((p) => [p.ticker, p]));
    const lockOf = (ticker: string | null) => {
      const L = ticker ? locks.get(ticker) : undefined;
      return L ? lockSummaryOf(L) : null;
    };
    // the last pick of a combo (memberCover.ts): the other club's contracts a member bought to keep a ticket open are that
    // ticket's cover while both are held; they show on the ticket's row, not as a position of their own
    const covers = memberLastLegOn()
      ? heldCovers(coverBuysOf(memberBuysNow(), member), memberRows.filter(comboTicketLive).map((r) => r.marketId), new Map(memberRows.map((r) => [r.marketId, contractHundredths(r.contracts)])))
      : { byTicket: new Map<string, never>(), covered: new Map<string, number>() };
    const shownRows = memberRows.filter((r) => (covers.covered.get(r.marketId) ?? 0) < contractHundredths(r.contracts));
    sendJson(res, 200, {
      ok: true,
      at: atIso,
      configured: true,
      ...(holder ? { holder } : {}),
      readAt: new Date(Math.max(venueReadAt ?? 0, memberReadAt ?? 0)).toISOString(),
      cutoffMinutes: protectCutoffMinutes,
      inPlay: memberInPlay,
      ...(notes.length ? { note: notes.join("; ") } : {}),
      ...(mv ? { member: mv } : {}),
      positions: [
        ...venueRows.map((p) => ({ ...p, lock: lockOf(p.ticker) })),
        // the member's positions carry their venue, so a client on another venue's page leaves them alone.
        // A combination ticket the venue will price (MEMBER_APP_COMBO_RFQ) carries its synthetic ticker, so the page quotes and locks it like a single.
        // Each row also carries what the venue pays for it now (the top bid; the last trade when there is no bid, a combo), so the
        // page can say what the ticket is worth against what it cost without a quote.
        // A ticket with one pick left and the rest in carries that pick (lastLeg), and its ticker whether or not the venue prices
        // combos, so the page can offer to keep it open; one already covered carries what the cover pays (cover).
        ...shownRows.map((row) => {
          const { market: m, marketId: _id, ...p } = row;
          const lastLeg = coverableLeg(row);
          const cover = covers.byTicket.get(row.marketId);
          const ticker = comboLockable(row) || lastLeg || cover ? comboTickerOf(row.marketId) : p.ticker;
          const bids = m ? bidLevels(m) : [];
          const lastMicro = m ? decimalUnits(m.last_traded_price ?? m.price, 6, "nearest") : null;
          // per $1 of payout: the bid a cent down when it is finer than a cent (the page prices the ticket at it); the last trade is a mark, to the nearest
          const bidCents = bids[0] ? centsPerDollarOf(bids[0].priceMicro, row.maxPriceMicro, "down") : null;
          const lastCents = lastMicro !== null && lastMicro > 0 && lastMicro < row.maxPriceMicro ? centsPerDollarOf(lastMicro, row.maxPriceMicro, "nearest") : null;
          return {
            ...p,
            ticker,
            ...(ticker !== p.ticker ? { combo: true } : {}),
            ...(lastLeg ? { lastLeg: { side: lastLeg.side, ...(lastLeg.opponent ? { opponent: lastLeg.opponent } : {}), startsIso: lastLeg.startsIso, live: legStarted(lastLeg) } } : {}),
            ...(cover ? { cover } : {}),
            bidCents,
            lastCents,
            venue: MEMBER_VENUE,
            lock: lockOf(ticker),
            // what a rule could be set at on this position, and the one standing on it (memberRules.ts)
            ...memberRuleRowView(member, row, ticker, bids[0]?.priceMicro ?? null, Boolean(ticker && locks.has(ticker) && locks.get(ticker)!.status !== "closed")),
          };
        }),
      ],
      // the amounts a cover may be for are the buy ticket's own
      ...(memberLastLegOn() ? { cover: memberBuyView(memberBuy) } : {}),
      // rules on: whether a position's row offers them, and what any of this member's did while the page was closed
      ...(memberOn && memberRulesOn() ? { rules: { on: true, holdSec: Math.round(memberRuleSettings.holdMs / 1000), news: memberRuleNews(member) } } : {}),
      // auto, and the venue has not been asked yet: the answer is seconds away, so the page reads again shortly and does not leave a live combo marked as riding
      ...(comboRfqLive() ? { comboRfq: true } : memberComboRfq === "auto" && comboRfqPath.checkedAtMs === 0 && memberRows.some(comboTicketLive) ? { comboRfqPending: true } : {}),
    });
    // auto: a member holding a live combo is when the service finds out whether the venue runs them; the answer shows on a later read
    if (memberRows.some(comboTicketLive)) void probeComboRfq(member);
    return;
  }
  if (url.pathname === "/api/shadow/quote") {
    const parsed = parseLockRequest({
      ticker: url.searchParams.get("ticker") ?? "",
      contracts: url.searchParams.get("contracts") ?? "",
      ...(url.searchParams.get("entry") ? { entryCents: url.searchParams.get("entry") } : {}),
      ...(url.searchParams.get("venue") ? { venue: url.searchParams.get("venue") } : {}),
    });
    if (!parsed.ok) {
      sendJson(res, 400, { ok: false, error: "bad_request", message: parsed.error });
      return;
    }
    if (memberOnly && parsed.value.venue !== MEMBER_VENUE) {
      memberOnlyRefusal();
      return;
    }
    if (parsed.value.venue === MEMBER_VENUE) {
      // A MEMBER'S QUOTE: the three tiers from their venue's bids at their size, the comparison on
      // the hedge routes beside it (priced, nothing sent), the tails in their venue's words.
      const member = memberKeyOf(holder);
      // a combo: ?ask=1 lets this read open a cash out request at the venue (the page's first look, an open row); without it only a request already open is read
      const priced = await memberPriced(member, parsed.value.ticker, parsed.value.contracts, parsed.value.entryCents, url.searchParams.get("fresh") === "1", { ask: url.searchParams.get("ask") === "1", waitMs: comboWaits.quoteMs });
      if (!priced.ok) {
        sendJson(res, priced.status, { at: atIso, ticker: parsed.value.ticker, ...priced.body });
        return;
      }
      const P = priced.priced;
      const held = !lockable(loadShadowPositions(ownLedger), parsed.value.ticker);
      // each shape carries its own tails: the riding count the venue's rules speak of is that shape's
      const tiers = Object.fromEntries(
        Object.entries(P.tiers)
          .filter(([, t]) => t)
          .map(([k, t]) => {
            const v = saleTierView(t as SaleTierQuote, P.contracts, P.maxPriceMicro, P.game.markCents);
            return [k, { ...v, tails: memberRulesView(P.game.league, v.keptContracts, Boolean(P.combo)).tails }];
          }),
      );
      const dflt = P.tiers[searchConfig().defaultTier] ? searchConfig().defaultTier : (Object.keys(tiers)[0] as ProtectionTier);
      const head = tiers[dflt];
      // a combination has no Kalshi twin to compare against
      const cmp = P.combo ? { compared: undefined, result: null } : await memberComparison(parsed.value.ticker, P.contracts, P.entryCents, atIso, dflt);
      sendJson(res, 200, {
        ok: true,
        at: atIso,
        onRecord: held,
        ...(holder ? { holder } : {}),
        ticker: parsed.value.ticker,
        kind: "sports",
        ...P.game,
        contracts: P.contracts,
        entryCents: P.entryCents,
        route: "member_sale",
        live: P.live,
        ...(P.live ? { inPlayDelaySec: P.inPlayDelaySec } : {}),
        // a combination: the venue's firms' answer the lock was read from (the amount is sent back with the tap as its floor) and how long it stands
        ...(P.combo
          ? { combo: true, rfq: { id: P.combo.request.rfqId, amount: P.combo.best.amount, quantity: P.bidDepth, priceCents: P.bestBidCents, expiresAtIso: new Date(P.combo.best.expiresAtMs).toISOString(), untilIso: new Date(P.combo.request.expiresAtMs).toISOString(), legs: P.combo.legs } }
          : {}),
        quote: { ok: true, contracts: P.contracts, markCents: P.game.markCents, entryCents: P.entryCents, ...head, tier: dflt, tiers, quotedAt: atIso },
        evCostBps: head.evCostBps,
        member: { ...memberView(member), held: P.pos.contracts, bestBidCents: P.bestBidCents, bidDepth: P.bidDepth },
        ...memberRulesView(P.game.league, head.keptContracts, Boolean(P.combo)),
        compared: comparedViewOf(cmp.compared, cmp.result),
      });
      return;
    }
    const q = await quoteOneFn({
      ticker: parsed.value.ticker,
      contracts: parsed.value.contracts,
      entryCents: parsed.value.entryCents,
      route: lockRouteFor(parsed.value.ticker),
      holderVenue: parsed.value.venue ?? "kalshi",
      executable: executableFor(parsed.value.ticker),
    });
    if (!q.ok) {
      sendJson(res, 200, { ok: false, at: atIso, ticker: parsed.value.ticker, code: q.code, message: q.detail });
      return;
    }
    // a parlay at its last pick (parlay=1) heads with the highest floor; the other shapes ride along
    const result = url.searchParams.get("parlay") === "1" ? headedAt(q.result, PARLAY_LAST_PICK_TIER) : q.result;
    const held = !lockable(loadShadowPositions(ownLedger), parsed.value.ticker);
    // a real-only holder is not shown a lock that the tap would refuse: where the hedge would not
    // truly be bought, the quote says so (nothing is written for a quote; the tap writes the line)
    if (realOnly && result.quote.ok) {
      let headIntent: HedgeIntent | null = null;
      try {
        headIntent = hedgeIntentFor(parsed.value.ticker, result.quote.hedge, result.books);
      } catch {
        headIntent = null;
      }
      const paperOnly = notRealWhy(headIntent);
      if (paperOnly) {
        sendJson(res, 200, { ok: false, at: atIso, ticker: parsed.value.ticker, code: LOCK_NOT_OPEN.code, message: "Lock in is not open on this position right now.", ...(operator ? { detail: notRealReason(paperOnly.why, paperOnly.venue) } : {}) });
        return;
      }
    }
    // The operator also sees the routing: which hedge route funded this quote and what every route
    // said. On an armed ticker the lock is pinned to Kalshi's own No side, so the verdict there is
    // what the live hedge will do; on an unarmed one it is the engine's free choice at this size.
    // Every caller sees where the hedge would go and why (hedgeRouting.ts): the holder's venue, the
    // hedge venue, each route's cost all in, the tails in their venue's words. The operator also
    // sees the engine's own route verdicts and the pin.
    const view = routingViewOf(result.routing);
    const routing = {
      routing: operator
        ? {
            ...(view ?? {}),
            route: result.route,
            pinned: lockRouteFor(parsed.value.ticker) ?? null,
            ...(result.pinnedExecution ? { pinnedExecution: result.pinnedExecution } : {}),
            routesChecked: result.routesChecked.map((r) => ({ route: r.route, ok: r.ok, evCostBps: r.evCostBps, creditCents: r.creditCents, ...(r.detail ? { detail: r.detail } : {}) })),
          }
        : view,
    };
    sendJson(res, 200, { ok: true, at: atIso, onRecord: held, ...(holder ? { holder } : {}), ...(result.inPlay ? { inPlay: true } : {}), ...retailOneQuote(result, result.evBps), ...routing });
    return;
  }
  if (url.pathname === "/api/shadow/lock") {
    if (req.method !== "POST") {
      sendJson(res, 405, { ok: false, error: "method_not_allowed", message: "POST a JSON body {ticker, contracts, entryCents?, tier?, venue?}" });
      return;
    }
    const lockBody = await readJsonBody(req);
    const parsed = parseLockRequest(lockBody);
    if (!parsed.ok) {
      sendJson(res, 400, { ok: false, error: "bad_request", message: parsed.error });
      return;
    }
    const { ticker, contracts, entryCents, tier, venue, parlay } = parsed.value;
    if (memberOnly && venue !== MEMBER_VENUE) {
      memberOnlyRefusal();
      return;
    }
    const flight = inFlightKey(holder, ticker);
    if (lockInFlight.has(flight)) {
      sendJson(res, 409, { ok: false, error: "lock_in_flight", message: "This position is being locked right now." });
      return;
    }
    // set before anything is awaited: a second tap on the same position meets this, whatever the first is still reading
    lockInFlight.add(flight);
    try {
      if (!lockable(loadShadowPositions(ownLedger), ticker)) {
        sendJson(res, 409, { ok: false, error: "already_on_record", message: "This market is already locked; one lock per market." });
        return;
      }
      if (venue === MEMBER_VENUE) {
        if (parlay) {
          sendJson(res, 409, { ok: false, error: "parlay_unsupported", code: "parlay_unsupported", message: `A parlay is not locked on ${VENUE_NAMES[MEMBER_VENUE]}; a lock is on one position.` });
          return;
        }
        // a combo: what the page showed (the firm's amount) rides with the tap and is the least the lock takes
        await memberLock(res, holder, ticker, contracts, entryCents, tier, ownLedger, atIso, comboShownOf((lockBody as { shown?: unknown } | null)?.shown));
        return;
      }
      // a parlay is locked at its last pick only, on the service's own read of the picks: every other
      // pick hit, this market is the one left and has not started, the size is at most what it pays
      let parlayView: PicksView | null = null;
      if (parlay) {
        parlayView = await picksViewFor(parlay.picks);
        const check = verifyParlayLock(parlayView, ticker, contracts, parlay.stakeCents, parlay.payoutCents, { inPlay: lockInPlay });
        if (!check.ok) {
          sendJson(res, 409, { ok: false, error: check.code, code: check.code, message: check.message, picks: parlayView.picks });
          return;
        }
      }
      // the venue's own word on the holder's side: when their account is readable and it holds the
      // other club of this game and not this one, the card was misread; no lock, no wrong-way hedge
      const other = await heldOtherSideOf(ticker);
      if (other) {
        sendJson(res, 409, { ok: false, error: "wrong_side", code: "wrong_side", message: `Your pick on this game is ${other.side || "the other side"}; lock it in from that card.`, heldTicker: other.ticker });
        return;
      }
      // the card is the protection's own hedge for a lock held on another venue: not theirs to protect
      const ours = ownHedgeOn(ticker, venue ?? "kalshi", ownLedger);
      if (ours) {
        sendJson(res, 409, { ok: false, error: "own_hedge", code: "own_hedge", message: `This position is the lock's own hedge for your ${ours.sideName} on ${VENUE_NAMES[ours.holderVenue ?? "kalshi"]}.`, lockTicker: ours.ticker });
        return;
      }
      const q = await quoteOneFn({ ticker, contracts, entryCents, route: lockRouteFor(ticker), holderVenue: venue ?? "kalshi", executable: executableFor(ticker) });
      if (!q.ok) {
        sendJson(res, 200, { ok: false, at: atIso, ticker, code: q.code, message: q.detail });
        return;
      }
      const result = q.result;
      if (!result.quote.ok || result.evBps === null) {
        const retail = retailCrossQuote(result.quote);
        sendJson(res, 200, { ok: false, at: atIso, ticker, code: retail && !retail.ok ? retail.code : "unavailable", message: retail && !retail.ok ? retail.detail : "Lock in isn't available on this position right now." });
        return;
      }
      // the tier the holder chose, when the venues funded it; else a parlay's highest floor; else the quote's default
      const want = tier ?? (parlay ? PARLAY_LAST_PICK_TIER : undefined);
      const chosen = want && result.quote.tiers[want] ? { ...result.quote, ...result.quote.tiers[want], tier: want } : result.quote;
      const evBps = chosen.tier === result.quote.tier ? result.evBps : chosen.evCostBps;
      const base = openRecordFor(result, chosen, evBps, atIso, "lock");
      const record = parlay && parlayView ? { ...base, parlay: parlayRecordOf(parlayView, parlay.stakeCents, parlay.payoutCents) } : base;
      const writeLock = (hedgeFill?: HedgeFillOnRecord): boolean => appendOrAlert({ ...record, ...(holder ? { holder } : {}), ...(hedgeFill ? { hedgeFill } : {}) }, ownLedger);
      const ref = hedgeRefFor(ticker, holder);
      // would this hedge truly be sent? then it is bought before the lock is written (hedgeFirst.ts);
      // on paper the record is written and the fill simulated at the walk, as the shadow always has
      let intent: HedgeIntent | null = null;
      try {
        intent = hedgeIntentFor(ticker, chosen.hedge, result.books);
      } catch (err) {
        lastScanError = `hedge for ${ticker}: ${String(err instanceof Error ? err.message : err)}`;
      }
      // a real-only holder's lock exists only behind a real hedge: where the order would not truly
      // leave, the tap is refused here, before the record, the caps or any order
      const paperOnly = realOnly ? notRealWhy(intent) : null;
      if (paperOnly) {
        const detail = refuseNotReal({ ref, ticker, holder, source: "lock", ...paperOnly });
        sendJson(res, 200, { ok: false, at: atIso, ticker, ...LOCK_NOT_OPEN, ...(operator ? { detail } : {}) });
        return;
      }
      let receipt: HedgeReceipt | null;
      if (intent && lockMode(hedgeChoice.live, intent).real) {
        const done = await hedgeThenLock({
          ref,
          ticker,
          holder,
          intent,
          terms: { contracts: chosen.contracts, tier: chosen.tier, floorCents: chosen.floorCents, capCents: chosen.capCents, creditCents: chosen.creditCents },
          league: result.league,
          feesCents: chosen.feesCents,
          writeLock,
        });
        if (!done.ok) {
          // the operator also reads which cap and the sums behind it, venue named; a holder reads the plain reason only
          sendJson(res, done.status, { ok: false, at: atIso, ticker, code: done.code, ...(done.status === 500 ? { error: done.code } : {}), message: done.message, ...(operator && done.detail ? { detail: done.detail } : {}) });
          return;
        }
        receipt = done.receipt;
      } else {
        // the request-for-quote strategy writes the record and then may accept a real quote: the
        // same caps, before the record. It writes no pending line, so what it holds is held in
        // memory until its receipt is on the trail. Every other lock here is simulated and is not measured.
        let hold: ExposureAdd | undefined;
        if (intent && couldSendReal(intent)) {
          const terms = { contracts: chosen.contracts, tier: chosen.tier, floorCents: chosen.floorCents, capCents: chosen.capCents, creditCents: chosen.creditCents };
          hold = proposedExposure({ ticker, league: result.league, holder, ...terms, venue: intent.venue, hedgeReserveCents: reserveFor(intent, chosen.feesCents) });
          const room = exposureGate(hold, pendingRecordFor(ref, ticker, holder, new Date().toISOString(), terms, intent), "lock");
          if (!room.ok) {
            sendJson(res, room.status, { ok: false, at: atIso, ticker, code: room.code, ...(room.status === 500 ? { error: room.code } : {}), message: room.message, ...(operator && room.detail ? { detail: room.detail } : {}) });
            return;
          }
        }
        if (!writeLock()) {
          sendJson(res, 500, { ok: false, error: "ledger_write_failed", message: "The record could not be written; nothing was locked." });
          return;
        }
        receipt = await fillHedge(ref, chosen.hedge, result.books, { hold });
      }
      sendJson(res, 200, {
        ok: true,
        at: atIso,
        ticker,
        ...(holder ? { holder } : {}),
        sideName: result.sideName,
        eventTitle: result.eventTitle,
        eventTimeIso: result.eventTimeIso,
        // the game was under way at the tap
        ...(result.inPlay ? { inPlay: true } : {}),
        contracts: chosen.contracts,
        tier: chosen.tier,
        floorCents: chosen.floorCents,
        capCents: chosen.capCents,
        creditCents: chosen.creditCents,
        hedge: receipt ? hedgeViewOf(receipt) : null,
        routing: routingViewOf(result.routing),
        // the rule pinned with the record, so the receipt the tap opens says so without a second read
        rule: record.type === "open" ? ruleViewOf(record) : null,
        ...(record.parlay ? { parlay: record.parlay } : {}),
      });
    } finally {
      lockInFlight.delete(flight);
    }
    return;
  }
  if (url.pathname === "/api/shadow/unwind/quote") {
    // LEAVE EARLY, PRICED: the holder's open lock sold into the live books on both legs, at this
    // moment, nothing written. The same pricer the schedule uses (earlyClose.ts); the margin before
    // the start that the schedule keeps is the holder's last moment too. A member's sale is bought
    // back from their venue's offers instead, during the game as well when in play is on.
    const ticker = (url.searchParams.get("ticker") ?? "").trim().toUpperCase();
    const lock = ticker ? loadShadowPositions(ownLedger).find((p) => p.ticker === ticker) : undefined;
    const refusal = unwindRefusal(lock, ticker, Date.now());
    if (refusal || !lock) {
      sendJson(res, refusal?.status ?? 404, { at: atIso, ticker, ...refusal?.body });
      return;
    }
    const lastMs = leaveLastMsOf(lock);
    const lastIso = lastMs === null ? null : new Date(lastMs).toISOString();
    if (lock.route === "member_sale") {
      // a member's leave is a buy-back of the contracts they sold, priced from their venue's offers now
      const bp = await memberBuyBackPriced(holder, lock);
      if (!bp.ok) {
        sendJson(res, bp.status, { at: atIso, ticker, ...bp.body });
        return;
      }
      sendJson(res, 200, { ok: true, at: atIso, ticker, ...(holder ? { holder } : {}), lastIso, unwind: memberUnwindViewOf(lock, bp.sale, bp.bb, bp.maxPriceMicro, bp.midCents) });
      return;
    }
    const q = quoteEarlyClose(closeTermsOf(lock), await closeBooksFn(lock));
    if (!q.ok) {
      sendJson(res, 200, { ok: false, at: atIso, ticker, code: q.code, leg: q.leg, message: `${q.leg === "position" ? "Your side's" : "The hedge's"} book cannot take the size right now: ${q.detail}.` });
      return;
    }
    // a real-only holder is not shown a leave that the tap would refuse (nothing is written for a quote)
    const unsendable = realOnly && lock.hedgeFill ? saleNotRealWhy(ticker, lock, q) : null;
    if (unsendable) {
      sendJson(res, 200, { ok: false, at: atIso, ticker, ...LEAVE_NOT_OPEN, ...(operator ? { detail: notRealReason(unsendable.why, unsendable.venue) } : {}) });
      return;
    }
    sendJson(res, 200, { ok: true, at: atIso, ticker, ...(holder ? { holder } : {}), lastIso, unwind: unwindViewOf(lock, q) });
    return;
  }
  if (url.pathname === "/api/shadow/unwind") {
    // LEAVE EARLY, DONE: quote again at the tap (the books moved since the holder read them), sell
    // the hedge back through the executor (sellHedge: live on an armed ticker, simulated elsewhere),
    // write the close line with source "unwind" at what the sale fetched, answer with what was written.
    if (req.method !== "POST") {
      sendJson(res, 405, { ok: false, error: "method_not_allowed", message: "POST a JSON body {ticker}" });
      return;
    }
    const body = (await readJsonBody(req)) as Record<string, unknown> | null;
    const ticker = String(body?.ticker ?? "").trim().toUpperCase();
    if (!ticker) {
      sendJson(res, 400, { ok: false, error: "bad_request", message: "ticker names the lock" });
      return;
    }
    const flight = inFlightKey(holder, ticker);
    if (lockInFlight.has(flight)) {
      sendJson(res, 409, { ok: false, error: "lock_in_flight", message: "This position is being written right now." });
      return;
    }
    lockInFlight.add(flight);
    try {
      const lock = loadShadowPositions(ownLedger).find((p) => p.ticker === ticker);
      const refusal = unwindRefusal(lock, ticker, Date.now());
      if (refusal || !lock) {
        sendJson(res, refusal?.status ?? 404, { at: atIso, ticker, ...refusal?.body });
        return;
      }
      if (lock.route === "member_sale") {
        await memberUnwind(res, holder, lock, ownLedger, atIso);
        return;
      }
      // an earlier sale of this lock's hedge went out and its end was never read: it may have sold,
      // so no second sale is sent until the operator has looked at the venue and cleared the line
      const leaveRef = hedgeRefFor(ticker, holder);
      const checking = summarizePending(loadPending(PENDING_PATH)).sales.find((s) => s.ref === leaveRef && s.outcome === "unconfirmed" && s.at >= lock.at);
      if (checking) {
        sendJson(res, 200, { ok: false, at: atIso, ticker, ...LEAVE_BEING_CHECKED, ...(operator ? { detail: `${checking.id}: ${checking.detail}` } : {}) });
        return;
      }
      const q = quoteEarlyClose(closeTermsOf(lock), await closeBooksFn(lock));
      const at = new Date().toISOString();
      if (!q.ok) {
        // the attempt is on the record, as the schedule's are; the position stays open and the holder may try again
        appendOrAlert({ type: "close", at, ticker, priced: false, reason: `${q.leg} leg: ${q.detail}`, source: "unwind" }, ownLedger);
        sendJson(res, 200, { ok: false, at, ticker, code: q.code, leg: q.leg, message: `${q.leg === "position" ? "Your side's" : "The hedge's"} book cannot take the size right now: ${q.detail}. Nothing was closed.` });
        return;
      }
      // a real-only holder's lock that holds a real hedge is closed only behind a real sale of it:
      // refused before the order when the sale would not truly be sent, and nothing is closed
      // when it went out and the venue sold nothing. The lock stands as it was either way.
      const realHedge = realOnly && Boolean(lock.hedgeFill);
      const unsendable = realHedge ? saleNotRealWhy(ticker, lock, q) : null;
      if (unsendable) {
        const detail = refuseNotReal({ ref: hedgeRefFor(ticker, holder), ticker, holder, source: "leave", ...unsendable });
        sendJson(res, 200, { ok: false, at, ticker, ...LEAVE_NOT_OPEN, ...(operator ? { detail } : {}) });
        return;
      }
      // the real buys behind this lock (exposureCaps.fillsBehind): what is on a venue for it, and what it cost
      const bought = realHedgeOf(lock, holder);
      const sale = await sellHedge(ticker, leaveRef, lock, q, bought.unitsMilli > 0 && saleNotRealWhy(ticker, lock, q) === null);
      if (sale.unconfirmed) {
        const line = noteSaleLeft({ ref: leaveRef, ticker, holder, lock, bought, outcome: "unconfirmed", unitsMilli: bought.unitsMilli, costCents: bought.costCents, detail: sale.unconfirmed, receipt: sale.receipt });
        void alerter({
          kind: "hedge_stray",
          message: `${leaveRef}: the sale of the hedge behind this lock (${bought.unitsMilli / 1000} on ${line.venue} ${line.instrument}) went out and was not confirmed (${sale.unconfirmed}). Nothing was closed; the lock stands and no second sale will be sent. Look for client order ${sale.receipt ? `atticus-${sale.receipt.id}` : "(no receipt)"} on the venue: if it sold, buy the same size back so the lock is hedged again; then clear ${line.id} and the holder may leave again.`,
        });
        sendJson(res, 200, { ok: false, at, ticker, ...LEAVE_UNCONFIRMED, ...(operator ? { detail: sale.unconfirmed } : {}) });
        return;
      }
      if (realHedge && !sale.sent) {
        const detail = refuseNotReal({ ref: hedgeRefFor(ticker, holder), ticker, holder, source: "leave", why: "not_sold", note: sale.note });
        sendJson(res, 200, { ok: false, at, ticker, ...LEAVE_NOT_SOLD, ...(operator ? { detail } : {}) });
        return;
      }
      if (!appendOrAlert({ type: "close", at, ticker, priced: true, source: "unwind", hedgeSent: sale.sent, ...closeLinesOf(sale.q) }, ownLedger)) {
        sendJson(res, 500, { ok: false, error: "ledger_write_failed", message: `The record could not be written; nothing was closed on the record${sale.sent ? ", though the hedge sale went to the venue" : ""}.` });
        return;
      }
      // closed on the record with real hedge still on the venue (the sale filled in part, sold
      // nothing, or was not sent): the operator is told, and it stays counted until they clear it
      const soldMilli = sale.sent ? (sale.receipt?.fill?.unitsMilli ?? 0) : 0;
      const leftMilli = Math.max(0, Math.min(bought.unitsMilli, lock.hedgeUnitsMilli ?? bought.unitsMilli) - soldMilli);
      if (leftMilli > 0) {
        const leftCents = Math.ceil((bought.costCents * leftMilli) / bought.unitsMilli);
        const line = noteSaleLeft({ ref: leaveRef, ticker, holder, lock, bought, outcome: "left_over", unitsMilli: leftMilli, costCents: leftCents, detail: `closed on the record with ${leftMilli / 1000} of ${bought.unitsMilli / 1000} still on the venue: ${sale.note}`, receipt: sale.receipt });
        void alerter({
          kind: "hedge_stray",
          message: `${leaveRef}: the lock was closed on the record and ${leftMilli / 1000} of its hedge (${line.venue} ${line.instrument}, ${leftCents}c at cost) is still on the venue: ${sale.note}. Sell it by hand, then clear ${line.id}; it counts against the caps until then.`,
        });
      }
      const closed = loadShadowPositions(ownLedger).find((p) => p.ticker === ticker)!;
      sendJson(res, 200, {
        ok: true,
        at,
        ticker,
        ...(holder ? { holder } : {}),
        status: closed.status,
        unwind: unwindViewOf(lock, sale.q),
        hedge: { sent: sale.sent, note: sale.note, ...(sale.receipt ? { sale: hedgeViewOf(sale.receipt) } : {}) },
        cash: cashDue(closed),
      });
    } finally {
      lockInFlight.delete(flight);
    }
    return;
  }
  if (url.pathname === "/api/shadow/receipt") {
    // The holder's receipt for one lock, any time after the tap: the terms as written and the
    // hedge that stands behind them (hedgeViewOf). The client opens this under "receipt".
    const ticker = (url.searchParams.get("ticker") ?? "").trim().toUpperCase();
    const lock = ticker ? loadShadowPositions(ownLedger).find((p) => p.ticker === ticker) : undefined;
    if (!lock) {
      sendJson(res, 404, { ok: false, error: "no_lock", message: ticker ? "This market is not on the record." : "?ticker= names the lock" });
      return;
    }
    if (lock.route === "member_sale" && lock.memberSale) {
      // a member's receipt: the sale as the venue filled it, the comparison priced beside it (nothing
      // sent), the tails in their venue's words, the venue's own settlement line once it has one
      const s = lock.memberSale;
      sendJson(res, 200, {
        ok: true,
        at: atIso,
        ticker,
        ...(holder ? { holder } : {}),
        route: "member_sale",
        lock: lockSummaryOf(lock),
        memberSale: memberSaleViewOf(s),
        compared: comparedViewOf(s.compared),
        ...(s.combo ? { combo: true } : {}),
        ...memberRulesView(lock.league, s.keptContracts, Boolean(s.combo)),
        ...(lock.closeMemberBuyBack ? { memberBuyBack: lock.closeMemberBuyBack } : {}),
        venueSettlement: await memberSettlementOf(holder, s),
        hedge: null,
        hedgeSale: null,
        routing: null,
        rule: ruleViewOf(lock),
        cash: [],
      });
      return;
    }
    const receipt = receiptForLock(hedgeRefFor(ticker, holder), lock.at);
    const sale = lock.status === "closed" && lock.closeSource === "unwind" ? receiptForLock(hedgeRefFor(ticker, holder), lock.at, "sell") : null;
    sendJson(res, 200, {
      ok: true,
      at: atIso,
      ticker,
      ...(holder ? { holder } : {}),
      lock: lockSummaryOf(lock),
      hedge: receipt ? hedgeViewOf(receipt) : null,
      // the hedge sold back when the holder left early: the sale's receipt (sent or simulated); null otherwise
      hedgeSale: sale ? hedgeViewOf(sale) : null,
      // where the hedge went against the holder's venue and why, with the tails in the venue's words; null on locks before routing was judged
      routing: routingViewOf(lock.routing),
      // the rule text pinned at the lock and, once settled, whether the venue's text still matched
      rule: ruleViewOf(lock),
      // what the lock owes and what has been paid, leg by leg; the payments' references stay in the ledger
      cash: cashDue(lock),
    });
    return;
  }
  sendJson(res, 404, { ok: false, error: "not found" });
}

/** What the Kalshi account still needs before a pod can trade a subaccount of ours, as plain sentences. */
function kalshiAccountAdvice(s: KalshiAccountSnapshot, keys: KalshiApiKeyInfo[]): string[] {
  const out: string[] = [];
  const numbered = [...new Set(s.subaccounts.filter((b) => b.subaccount > 0).map((b) => b.subaccount))].sort((a, b) => a - b);
  if (!s.tier.canCreateSubaccounts) {
    out.push(`tier is ${s.tier.usageTier}: creating a subaccount needs Advanced. /api/shadow/kalshi/account/upgrade?confirm=yes grants it for good once one of the account's last 100 orders was placed through the API (a live hedge counts)`);
  }
  if (numbered.length === 0) {
    out.push("no numbered subaccount yet. /api/shadow/kalshi/subaccounts?confirm=yes&shard=0 creates subaccount 1 on the default shard; again with shard=3 provisions the same number for basketball");
  }
  for (const n of numbered) {
    for (const shard of [0, 3]) {
      const here = s.subaccounts.find((b) => b.subaccount === n && b.exchangeIndex === shard);
      if (!here || here.cents <= 0) {
        const primary = s.byShard.find((b) => b.exchangeIndex === shard)?.cents ?? 0;
        out.push(
          primary > 0
            ? `subaccount ${n} holds nothing on shard ${shard} (${KALSHI_SHARDS[shard]}); the primary has ${primary}c there. /api/shadow/kalshi/subaccounts/transfer?confirm=yes&from=0&to=${n}&cents=…&shard=${shard}`
            : `subaccount ${n} and the primary both hold nothing on shard ${shard} (${KALSHI_SHARDS[shard]}). /api/shadow/kalshi/shards/transfer?confirm=yes&fromShard=0&toShard=${shard}&cents=… first, then fund the subaccount`,
        );
      }
    }
  }
  if (numbered.length > 0) {
    const n = numbered[0];
    const restricted = keys.find((k) => k.subaccount === n);
    if (!restricted) {
      out.push(`no API key is restricted to subaccount ${n}. /api/shadow/kalshi/keys?confirm=yes&name=parlayx-pod&subaccount=${n} mints one (private key shown once); that key id and private key are what the pod connects Kalshi with`);
    } else if (out.length === 0) {
      out.push(`subaccount ${n} is funded on shards 0 and 3 and key "${restricted.name}" (…${restricted.apiKeyId.slice(-6)}) is restricted to it. Give that key id and its private key to the pod when connecting Kalshi; the pod then trades only that cash`);
    }
  }
  return out;
}

/**
 * The Kalshi account routes (operator): the account the hedge key signs for, as the pod will use it.
 *   /api/shadow/kalshi/account                 tier and grants, cash per shard, every subaccount's cash per shard, the API keys, what to do next
 *   /api/shadow/kalshi/account/upgrade         ask Kalshi for the permanent Advanced grant (403 from Kalshi = no API order among the last 100)
 *   /api/shadow/kalshi/subaccounts             shard=0        create the next numbered subaccount on that shard (again with another shard provisions it there)
 *   /api/shadow/kalshi/subaccounts/transfer    from, to, cents, shard?       cash between subaccounts on one shard
 *   /api/shadow/kalshi/shards/transfer         fromShard, toShard, cents     the primary's cash from one shard to another
 *   /api/shadow/kalshi/keys                    (read) the API keys; (write) name, subaccount?, keyType?   mint a key, restricted to a subaccount when given
 *   /api/shadow/kalshi/keys/delete             id                            revoke a key
 * A write is a POST with a JSON body, or — so the operator can act from a browser tab — a GET with
 * `confirm=yes` and the same fields in the query. Every write answers with a fresh snapshot; a minted
 * key's private half is in that one answer and nowhere else. Nothing here places an order.
 */
async function handleKalshiAccount(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
  if (!kalshiAccount) {
    sendJson(res, 503, { ok: false, error: "no_kalshi_key", message: "KALSHI_API_KEY_ID / KALSHI_PRIVATE_KEY_PEM are not set in the service env; the account routes need the account owner's key" });
    return;
  }
  const at = new Date().toISOString();
  const snapshotBody = async (extra: Record<string, unknown> = {}) => {
    const [s, keysRead] = await Promise.all([kalshiAccount.snapshot(), kalshiAccount.listApiKeys().then((k) => ({ ok: true as const, keys: k })).catch((err: unknown) => ({ ok: false as const, error: String(err instanceof Error ? err.message : err) }))]);
    const keys = keysRead.ok ? keysRead.keys : [];
    return {
      ok: true,
      at,
      ...extra,
      tier: s.tier,
      balanceCents: s.balanceCents,
      byShard: s.byShard.map((b) => ({ ...b, name: KALSHI_SHARDS[b.exchangeIndex] ?? "unlisted" })),
      subaccounts: s.subaccounts.map((b) => ({ ...b, shard: KALSHI_SHARDS[b.exchangeIndex] ?? "unlisted" })),
      shards: KALSHI_SHARDS,
      apiKeys: keysRead.ok ? keys.map((k) => ({ ...k, thisService: k.apiKeyId === kalshiAccountCreds?.apiKeyId })) : { error: keysRead.error },
      next: kalshiAccountAdvice(s, keys),
    };
  };
  const venueError = (err: unknown) => {
    if (err instanceof KalshiApiError) {
      sendJson(res, 502, { ok: false, error: "kalshi_refused", status: err.status, message: err.message });
      return;
    }
    sendJson(res, 502, { ok: false, error: "kalshi_unreachable", message: String(err instanceof Error ? err.message : err) });
  };
  // a write: POST with a JSON body, or GET ...&confirm=yes with the fields in the query
  const isPost = req.method === "POST";
  const body = isPost ? (((await readJsonBody(req)) ?? {}) as Record<string, unknown>) : {};
  const confirmed = isPost || url.searchParams.get("confirm") === "yes";
  const field = (k: string): unknown => (body[k] !== undefined ? body[k] : url.searchParams.has(k) ? url.searchParams.get(k) : undefined);
  const int = (k: string): number | null => {
    const raw = field(k);
    const v = typeof raw === "number" ? raw : Number(raw);
    return raw !== undefined && raw !== "" && Number.isInteger(v) ? v : null;
  };
  const str = (k: string): string => String(field(k) ?? "").trim();
  const mustConfirm = (fields: string): boolean => {
    if (confirmed) return true;
    const query = fields
      .split(", ")
      .filter(Boolean)
      .map((f) => `&${f.replace(/\?$/, "")}=…`)
      .join("");
    sendJson(res, 405, {
      ok: false,
      error: "confirm_required",
      message: `this writes to the Kalshi account. POST ${url.pathname} with a JSON body {${fields}}, or GET ${url.pathname}?confirm=yes${query} with the operator token`,
    });
    return false;
  };
  try {
    if (url.pathname === "/api/shadow/kalshi/account") {
      sendJson(res, 200, await snapshotBody());
      return;
    }
    if (url.pathname === "/api/shadow/kalshi/account/upgrade") {
      if (!mustConfirm("")) return;
      const r = await kalshiAccount.upgradeToAdvanced();
      sendJson(res, r.ok ? 200 : 409, { ok: r.ok, at, upgrade: r.ok ? { status: r.status, granted: "advanced", permanent: true } : { status: r.status, reason: r.reason }, tier: r.tier });
      return;
    }
    if (url.pathname === "/api/shadow/kalshi/subaccounts") {
      if (!mustConfirm("shard")) return;
      const shard = field("shard") === undefined ? 0 : int("shard");
      if (shard === null || shard < 0 || shard > 100) {
        sendJson(res, 400, { ok: false, error: "bad_request", message: "shard must be a whole number (0 default/NFL, 3 basketball)" });
        return;
      }
      const created = await kalshiAccount.createSubaccount(shard);
      sendJson(res, 201, await snapshotBody({ created: { ...created, shard: KALSHI_SHARDS[shard] ?? "unlisted" } }));
      return;
    }
    if (url.pathname === "/api/shadow/kalshi/subaccounts/transfer") {
      if (!mustConfirm("from, to, cents, shard?")) return;
      const from = int("from");
      const to = int("to");
      const cents = int("cents");
      const shard = field("shard") === undefined ? 0 : int("shard");
      if (from === null || to === null || cents === null || shard === null || cents <= 0 || from < 0 || to < 0 || from > 63 || to > 63 || from === to) {
        sendJson(res, 400, { ok: false, error: "bad_request", message: "from and to are subaccount numbers 0-63 (0 = primary), different; cents a positive whole number; shard optional (default 0)" });
        return;
      }
      const t = await kalshiAccount.transferBetweenSubaccounts({ from, to, cents, exchangeIndex: shard });
      sendJson(res, 200, await snapshotBody({ transfer: { from, to, cents, shard, name: KALSHI_SHARDS[shard] ?? "unlisted", ...t } }));
      return;
    }
    if (url.pathname === "/api/shadow/kalshi/shards/transfer") {
      if (!mustConfirm("fromShard, toShard, cents")) return;
      const fromShard = int("fromShard");
      const toShard = int("toShard");
      const cents = int("cents");
      if (fromShard === null || toShard === null || cents === null || cents <= 0 || fromShard < 0 || toShard < 0 || fromShard === toShard) {
        sendJson(res, 400, { ok: false, error: "bad_request", message: "fromShard and toShard are shard numbers (0 default/NFL, 3 basketball), different; cents a positive whole number" });
        return;
      }
      const t = await kalshiAccount.transferBetweenShards({ fromShard, toShard, cents });
      // Kalshi applies it asynchronously; the snapshot may still show the old split for a moment
      sendJson(res, 202, await snapshotBody({ transfer: { fromShard, toShard, cents, ...t, note: "applied asynchronously by the venue; read /api/shadow/kalshi/account again" } }));
      return;
    }
    if (url.pathname === "/api/shadow/kalshi/keys") {
      if (!confirmed) {
        // the read: every key, which subaccount each is locked to, which one is this service's
        const keys = await kalshiAccount.listApiKeys();
        sendJson(res, 200, {
          ok: true,
          at,
          apiKeys: keys.map((k) => ({ ...k, thisService: k.apiKeyId === kalshiAccountCreds?.apiKeyId })),
          mint: "POST /api/shadow/kalshi/keys {name, subaccount?, keyType?} or GET …/keys?confirm=yes&name=parlayx-pod&subaccount=1; the private key is shown once",
        });
        return;
      }
      const name = str("name");
      const subaccount = field("subaccount") === undefined || field("subaccount") === "" ? undefined : int("subaccount");
      const keyTypeRaw = str("keyType").toLowerCase();
      const keyType = keyTypeRaw === "ed25519" ? "ed25519" : keyTypeRaw === "" || keyTypeRaw === "rsa" ? "rsa" : null;
      if (!name || name.length > 64 || subaccount === null || (subaccount !== undefined && (subaccount < 0 || subaccount > 63)) || keyType === null) {
        sendJson(res, 400, { ok: false, error: "bad_request", message: "name (1-64 chars) is required; subaccount optional 0-63 (restricts the key to that subaccount); keyType optional rsa (default) or ed25519" });
        return;
      }
      const minted = await kalshiAccount.generateApiKey({ name, subaccount, keyType });
      const { privateKeyPem, ...info } = minted;
      sendJson(
        res,
        201,
        await snapshotBody({
          minted: {
            ...info,
            privateKeyPem,
            shownOnce: "Kalshi does not store this private key and neither do we. Copy the key id and the private key into the pod's Kalshi connection now; this answer cannot be fetched again",
            restricted: subaccount !== undefined ? `this key can read and trade subaccount ${subaccount} only; it cannot move cash or touch other subaccounts` : "this key is unrestricted: the whole account",
          },
        }),
      );
      return;
    }
    if (url.pathname === "/api/shadow/kalshi/keys/delete") {
      if (!mustConfirm("id")) return;
      const id = str("id");
      if (!id) {
        sendJson(res, 400, { ok: false, error: "bad_request", message: "id names the key to revoke" });
        return;
      }
      if (id === kalshiAccountCreds?.apiKeyId) {
        sendJson(res, 409, { ok: false, error: "own_key", message: "that is the key this service signs with; revoke it from Kalshi's own page if you mean to" });
        return;
      }
      await kalshiAccount.deleteApiKey(id);
      sendJson(res, 200, await snapshotBody({ revoked: { apiKeyId: id } }));
      return;
    }
    sendJson(res, 404, { ok: false, error: "not_found" });
  } catch (err) {
    venueError(err);
  }
}

/**
 * GET /api/shadow/hedges/pod (operator): the aggregator's side of the live hedge, read with the
 * TRADE key: who the key is (pod, capabilities), the pod's Kalshi cash, the positions the pod
 * holds, and the receipts on our trail that went this way. ?ticker= narrows the positions. The
 * second book a hedge is on, read from the second book.
 */
async function handlePod(res: ServerResponse, url: URL): Promise<void> {
  const at = new Date().toISOString();
  const client = hedgeChoice.aggregatorOrders;
  const receipts = loadHedgeReceipts(RECEIPTS_PATH).filter((r) => r.fill?.via === "aggregator");
  if (!client) {
    sendJson(res, 200, {
      ok: true,
      at,
      configured: false,
      via: hedgeChoice.live?.via ?? null,
      message:
        hedgeChoice.strategy !== "live"
          ? "not in live mode"
          : hedgeChoice.live?.via !== "aggregator"
            ? "EVENT_HEDGE_LIVE_VIA is not aggregator; orders go direct"
            : "EVENT_HEDGE_LIVE_VIA=aggregator but no AGGREGATOR_TRADE_KEY_ID / AGGREGATOR_TRADE_PRIVATE_KEY_HEX",
      receipts: { viaAggregator: receipts.length },
    });
    return;
  }
  const ticker = (url.searchParams.get("ticker") ?? "").trim().toUpperCase() || undefined;
  const settle = async <T>(p: Promise<T>): Promise<{ ok: true; value: T } | { ok: false; error: string; status?: number; code?: string }> =>
    p.then((value) => ({ ok: true as const, value })).catch((err: unknown) => (err instanceof AggregatorApiError ? { ok: false as const, error: err.message, status: err.status, code: err.code } : { ok: false as const, error: String(err instanceof Error ? err.message : err) }));
  const [identity, available, positions] = await Promise.all([settle(client.whoami()), settle(client.availableCents()), settle(client.positions(ticker))]);
  const canTrade = identity.ok ? identity.value.capabilities.includes("trade") : null;
  sendJson(res, 200, {
    ok: true,
    at,
    configured: true,
    via: "aggregator",
    key: { id: `…${client.keyId.slice(-4)}`, publicKeyHex: client.publicKeyHex },
    identity: identity.ok ? { podId: identity.value.podId, scope: identity.value.scope, capabilities: identity.value.capabilities, canTrade } : { error: identity.error, status: identity.status, code: identity.code },
    balance: available.ok ? { availableCents: available.value } : { error: available.error, status: available.status, code: available.code },
    positions: positions.ok ? positions.value.map((p) => ({ ...p, shard: shardForTicker(p.ticker) })) : { error: positions.error, status: positions.status, code: positions.code },
    receipts: { viaAggregator: receipts.length, recent: receipts.slice(-20).reverse() },
    live: hedgeChoice.live,
  });
}

/**
 * POST /api/shadow/cash (operator): record that money moved on a lock. Body {ticker, leg, cents,
 * method?, ref?, note?, at?}. The leg must be one the lock owes in its current state: the credit
 * from the tap; the floor once the side has settled lost; the handback once it has settled won.
 * A payment past what is outstanding is refused, so the record cannot say more was paid than
 * was owed. Appends one line to the lock ledger; the holder's receipt reads it from there.
 */
async function handleCash(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (req.method !== "POST") {
    sendJson(res, 405, { ok: false, error: "method_not_allowed", message: "POST /api/shadow/cash {ticker, holder?, leg, cents, method?, ref?, note?, at?} with the operator token" });
    return;
  }
  const body = (await readJsonBody(req)) as Record<string, unknown> | null;
  if (!body || typeof body !== "object") {
    sendJson(res, 400, { ok: false, error: "bad_request", message: "a JSON body is required" });
    return;
  }
  const ticker = String(body.ticker ?? "").trim().toUpperCase();
  const leg = String(body.leg ?? "").trim().toLowerCase() as CashLeg;
  const cents = typeof body.cents === "number" ? body.cents : Number(body.cents);
  const at = body.at === undefined ? new Date().toISOString() : String(body.at);
  if (!ticker) {
    sendJson(res, 400, { ok: false, error: "bad_request", message: "ticker names the lock" });
    return;
  }
  if (!CASH_LEGS.includes(leg)) {
    sendJson(res, 400, { ok: false, error: "bad_request", message: `leg must be one of ${CASH_LEGS.join(", ")}` });
    return;
  }
  if (!Number.isInteger(cents) || cents <= 0) {
    sendJson(res, 400, { ok: false, error: "bad_request", message: "cents must be a positive whole number" });
    return;
  }
  if (!Number.isFinite(Date.parse(at))) {
    sendJson(res, 400, { ok: false, error: "bad_request", message: "at must be an ISO time" });
    return;
  }
  // whose lock: `holder` an alias, "" or "shared" for the shared ledger, absent when only one person locked it
  const holderArg = body.holder === undefined || body.holder === null ? undefined : String(body.holder).trim().toLowerCase();
  const found = findLock(ticker, holderArg === undefined ? undefined : holderArg === "" || holderArg === "shared" ? null : holderArg);
  if (!found.ok) {
    sendJson(res, found.status, { ok: false, error: found.error, message: found.message, ...(found.holders ? { holders: found.holders } : {}) });
    return;
  }
  const { lock, path: lockPath, holder } = found;
  const due = cashDue(lock);
  const owed = due.find((d) => d.leg === leg);
  if (!owed) {
    sendJson(res, 409, { ok: false, error: "leg_not_owed", message: `${ticker} owes no ${leg} in its current state (${lock.status}${lock.result ? `, ${lock.result}` : ""})`, cash: due });
    return;
  }
  if (cents > owed.outstandingCents) {
    sendJson(res, 409, { ok: false, error: "overpaid", message: `${leg} has ${owed.outstandingCents} cents outstanding; ${cents} would pay more than is owed`, cash: due });
    return;
  }
  const strOpt = (k: string) => {
    const v = body[k];
    return typeof v === "string" && v.trim() ? { [k]: v.trim().slice(0, 200) } : {};
  };
  const line = { type: "cash" as const, at, ticker, leg, cents, ...strOpt("method"), ...strOpt("ref"), ...strOpt("note") };
  if (!appendOrAlert(line, lockPath)) {
    sendJson(res, 500, { ok: false, error: "ledger_write_failed" });
    return;
  }
  const updated = loadShadowPositions(lockPath).find((p) => p.ticker === ticker)!;
  sendJson(res, 200, { ok: true, at: new Date().toISOString(), ticker, ...(holder ? { holder } : {}), recorded: { at, leg, cents, ...strOpt("method") }, cash: cashDue(updated) });
}

const IN_FULL_METHOD = "settled in full, operator's statement";
const IN_FULL_NOTE = "recorded in one pass: the operator states that every payment on this lock was made in full";

/**
 * What POST /api/shadow/cash/in-full would write: one payment per leg still outstanding on each
 * real lock that has ended (settled, or left early with the hedge sold). A lock that is not the
 * current one on its market is left for the single route, since a line lands on the current lock.
 */
function inFullPlan(): { lines: Array<{ path: string; holder: string | null; ticker: string; leg: CashLeg; to: "holder" | "writer"; cents: number }>; left: Array<{ ticker: string; holder: string | null; why: string }> } {
  const ended = new Set(realizedBook().locks.filter((l) => l.state === "settled" || l.state === "closed").map((l) => l.key));
  const lines: ReturnType<typeof inFullPlan>["lines"] = [];
  const left: ReturnType<typeof inFullPlan>["left"] = [];
  const current = new Set<string>();
  for (const { p, path, holder } of allLocks()) {
    const isCurrent = !current.has(`${path}|${p.ticker}`);
    current.add(`${path}|${p.ticker}`);
    if (!ended.has(lockKeyOf(p.ticker, holder, p.generation ?? 1))) continue;
    const owed = cashDue(p).filter((d) => d.outstandingCents > 0);
    if (owed.length === 0) continue;
    if (!isCurrent) {
      left.push({ ticker: p.ticker, holder, why: "an earlier lock on a market that was locked again; record it with POST /api/shadow/cash" });
      continue;
    }
    for (const d of owed) lines.push({ path, holder, ticker: p.ticker, leg: d.leg, to: d.to, cents: d.outstandingCents });
  }
  return { lines, left };
}

/**
 * POST /api/shadow/cash/in-full (operator): record every outstanding payment on the real locks
 * that have ended as made in full, each at the amount the lock's terms owe. For locks the
 * operator settled outside any payment rail. One line per leg, as the single route writes them;
 * pressing it again writes nothing, since nothing is outstanding.
 */
function handleCashInFull(req: IncomingMessage, res: ServerResponse): void {
  if (req.method !== "POST") {
    sendJson(res, 405, { ok: false, error: "method_not_allowed", message: "POST /api/shadow/cash/in-full as the operator; GET /api/shadow/holders shows what it would write under inFull" });
    return;
  }
  const at = new Date().toISOString();
  const plan = inFullPlan();
  const written: Array<{ ticker: string; holder: string | null; leg: CashLeg; to: "holder" | "writer"; cents: number }> = [];
  for (const l of plan.lines) {
    if (!appendOrAlert({ type: "cash" as const, at, ticker: l.ticker, leg: l.leg, cents: l.cents, method: IN_FULL_METHOD, note: IN_FULL_NOTE }, l.path)) {
      sendJson(res, 500, { ok: false, error: "ledger_write_failed", written });
      return;
    }
    written.push({ ticker: l.ticker, holder: l.holder, leg: l.leg, to: l.to, cents: l.cents });
  }
  if (wantsHtml(req.headers)) {
    res.writeHead(303, { location: "/holders", "cache-control": "no-store" });
    res.end();
    return;
  }
  const sum = (to: "holder" | "writer") => written.filter((w) => w.to === to).reduce((s, w) => s + w.cents, 0);
  sendJson(res, 200, { ok: true, at, lines: written.length, toHoldersCents: sum("holder"), fromHoldersCents: sum("writer"), written, left: plan.left });
}

/**
 * USAGE OF THE HOSTED PAGE (memberUsage.ts), for the operator: who came, what they did, what it
 * came to. A read of what is already kept for other reasons (each member's own ledger, the buys
 * file, the terms acceptances, the connections as they stand); nothing is collected for it and
 * nothing is written, so the page's privacy notice stands. Members are the page's aliases.
 */
function usageSummary(fromDay: string | null, exclude: string[]): MemberUsage {
  return memberUsage({
    nowIso: new Date().toISOString(),
    fromDay,
    exclude,
    locks: allLocks().flatMap(({ p, holder }) =>
      holder && p.route === "member_sale" && p.memberSale
        ? [
            {
              holder,
              at: p.at,
              ticker: p.ticker,
              league: p.league,
              eventTimeIso: p.eventTimeIso,
              status: p.status,
              ...(p.tier ? { tier: p.tier } : {}),
              ...(p.entryCents !== undefined ? { entryCents: p.entryCents } : {}),
              ...(p.result ? { result: p.result } : {}),
              ...(p.protectedCents !== undefined ? { protectedCents: p.protectedCents } : {}),
              ...(p.nakedCents !== undefined ? { nakedCents: p.nakedCents } : {}),
              ...(p.closedAt ? { closedAt: p.closedAt } : {}),
              closeNetCents: closeNetCents(p),
              combo: Boolean(p.memberSale.combo),
              lockedContracts: p.memberSale.soldContracts,
              ridingContracts: p.memberSale.keptContracts,
              requestedContracts: p.memberSale.requestedContracts,
              cashNowCents: p.memberSale.cashNowCents,
              ...(p.memberSale.feeCents !== undefined ? { feeCents: p.memberSale.feeCents } : {}),
              ...(p.closeMemberBuyBack ? { backCostCents: p.closeMemberBuyBack.costCents, ...(p.closeMemberBuyBack.feeCents !== undefined ? { backFeeCents: p.closeMemberBuyBack.feeCents } : {}) } : {}),
            },
          ]
        : [],
    ),
    buys: loadMemberBuys(MEMBER_BUYS_PATH),
    terms: loadTermsAcceptances(TERMS_PATH),
    connected: memberSessions ? memberSessions.summary().map((c) => ({ member: c.member, since: c.since })) : [],
  });
}

/**
 * GET /api/shadow/holders (operator): every holder with locks on the record (the shared ledger is
 * "(shared)"), each lock's cash legs, and the totals outstanding each way: what the writer still
 * owes the person (credit at the tap, floor on a loss) and what the person owes the writer (the
 * handback on a capped win). The page the operator settles from before a pay run.
 */
function holdersSummary() {
  const byHolder = new Map<string, Array<{ p: ShadowPosition; path: string }>>();
  for (const { p, path, holder } of allLocks()) {
    const k = holder ?? "(shared)";
    if (!byHolder.has(k)) byHolder.set(k, []);
    byHolder.get(k)!.push({ p, path });
  }
  for (const h of HOLDER_KEYS.holders) if (!byHolder.has(h.holder)) byHolder.set(h.holder, []);
  if (LOCK_KEY && !byHolder.has("(shared)")) byHolder.set("(shared)", []);
  const holders = [...byHolder.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([holder, locks]) => {
      let toHolderCents = 0;
      let toWriterCents = 0;
      const rows = locks
        .sort((a, b) => b.p.at.localeCompare(a.p.at))
        .map(({ p, path }) => {
          const cash = cashDue(p);
          for (const c of cash) {
            if (c.to === "holder") toHolderCents += c.outstandingCents;
            else toWriterCents += c.outstandingCents;
          }
          return {
            ticker: p.ticker,
            at: p.at,
            status: p.status,
            ...(p.result ? { result: p.result } : {}),
            eventTitle: p.eventTitle,
            sideName: p.sideName,
            eventTimeIso: p.eventTimeIso,
            contracts: p.contracts,
            entryCents: p.entryCents ?? null,
            floorCents: p.floorCents,
            capCents: p.capCents,
            creditCents: p.creditCents,
            route: p.route,
            cash,
            ledger: path,
          };
        });
      return {
        holder,
        configured: holder === "(shared)" ? Boolean(LOCK_KEY) : HOLDER_KEYS.holders.some((h) => h.holder === holder),
        locks: rows.length,
        open: rows.filter((r) => r.status === "open").length,
        settled: rows.filter((r) => r.status === "settled").length,
        // net of both directions, positive: the writer pays the person this much to be square
        outstanding: { toHolderCents, toWriterCents, netToHolderCents: toHolderCents - toWriterCents },
        positions: rows,
      };
    });
  const plan = inFullPlan();
  return {
    ok: true,
    at: new Date().toISOString(),
    holders,
    // what POST /api/shadow/cash/in-full would write now
    inFull: {
      lines: plan.lines.length,
      toHoldersCents: plan.lines.filter((l) => l.to === "holder").reduce((t, l) => t + l.cents, 0),
      fromHoldersCents: plan.lines.filter((l) => l.to === "writer").reduce((t, l) => t + l.cents, 0),
      left: plan.left.length,
    },
    totals: holders.reduce(
      (t, h) => ({ locks: t.locks + h.locks, toHolderCents: t.toHolderCents + h.outstanding.toHolderCents, toWriterCents: t.toWriterCents + h.outstanding.toWriterCents }),
      { locks: 0, toHolderCents: 0, toWriterCents: 0 },
    ),
  };
}

/**
 * POST /api/shadow/lock/reset?ticker=&holder= (operator): take one holder's lock off the record so the
 * market can be locked again. The lock's lines move to an archive file beside the ledger (never
 * deleted; the operator export still reaches them), other holders' locks stand, the hedge trail
 * is untouched. The venue position behind the old lock is the operator's to settle by hand.
 */
function handleLockReset(req: IncomingMessage, res: ServerResponse, url: URL): void {
  if (req.method !== "POST") {
    sendJson(res, 405, { ok: false, error: "method_not_allowed", message: "POST /api/shadow/lock/reset?ticker=KX...&holder= with the operator token" });
    return;
  }
  const ticker = (url.searchParams.get("ticker") ?? "").trim().toUpperCase();
  if (!ticker) {
    sendJson(res, 404, { ok: false, error: "no_lock", message: "?ticker= names the lock" });
    return;
  }
  const found = findLock(ticker, holderParam(url));
  if (!found.ok) {
    sendJson(res, found.status, { ok: false, error: found.error, message: found.message, ...(found.holders ? { holders: found.holders } : {}) });
    return;
  }
  const { lock, path: lockPath, holder } = found;
  if (lockInFlight.has(inFlightKey(holder, ticker))) {
    sendJson(res, 409, { ok: false, error: "lock_in_flight", message: "This position is being locked right now." });
    return;
  }
  const atIso = new Date().toISOString();
  fingerprintRestart(lockPath, `lock reset: the lines of ${ticker} were moved to an archive beside the ledger`, atIso, archiveLinesPathFor(lockPath, ticker, atIso));
  const archived = archiveLedgerLines(lockPath, (rec) => rec.ticker === ticker, ticker, atIso);
  const ref = hedgeRefFor(ticker, holder);
  const liveFills = loadHedgeReceipts(RECEIPTS_PATH)
    .filter((r) => r.ref === ref && r.at >= lock.at && r.fill && !r.fill.simulated)
    .map((r) => ({ receiptId: r.id, at: r.at, orderId: r.fill?.ids.orderId ?? null, unitsMilli: r.fill?.unitsMilli ?? 0, costCents: r.fill?.costCents ?? 0 }));
  sendJson(res, 200, {
    ok: true,
    at: atIso,
    ticker,
    ...(holder ? { holder } : {}),
    archived: { to: archived.archivedTo, records: archived.moved, kept: archived.kept },
    lock: { at: lock.at, status: lock.status, contracts: lock.contracts, floorCents: lock.floorCents, capCents: lock.capCents, creditCents: lock.creditCents },
    // what the venue still holds for the lock just taken off the record: the operator's to sell or keep
    liveFills,
    message: liveFills.length
      ? `lock archived; the market can be locked again. ${liveFills.length} live fill(s) remain at the venue for the old lock.`
      : "lock archived; the market can be locked again.",
  });
}

/**
 * POST /api/shadow/hedges/resend?ticker=&holder= (operator): a lock whose hedge never reached the venue
 * (the trail shows a simulated fill, e.g. the venue refused the order) is hedged again. The same
 * position is priced now as a tap would be (pinned to the one live venue, or the live venues
 * competed behind the executable gate) and sent through the executor and its rails; one more
 * receipt lands on the trail under the same ref. `?route=kalshi|prophetx|novig` names the venue
 * instead, for a venue that keeps refusing; a venue the executor cannot send to on this ticker is
 * refused. The lock's terms do not move: the record is as quoted at the tap. Refused while a live
 * fill is already on the trail for it unless ?force=1.
 */
async function handleHedgeResend(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
  if (req.method !== "POST") {
    sendJson(res, 405, { ok: false, error: "method_not_allowed", message: "POST /api/shadow/hedges/resend?ticker=KX... with the operator token; nothing is sent on GET" });
    return;
  }
  if (!quoteOneFn) {
    sendJson(res, 503, { ok: false, error: "engine_not_ready", message: "the scanner is still loading" });
    return;
  }
  const ticker = (url.searchParams.get("ticker") ?? "").trim().toUpperCase();
  if (!ticker) {
    sendJson(res, 404, { ok: false, error: "no_lock", message: "?ticker= names the lock" });
    return;
  }
  const found = findLock(ticker, holderParam(url));
  if (!found.ok) {
    sendJson(res, found.status, { ok: false, error: found.error, message: found.message, ...(found.holders ? { holders: found.holders } : {}) });
    return;
  }
  const { lock, holder } = found;
  if (lock.status !== "open") {
    sendJson(res, 409, { ok: false, error: "not_open", message: `the lock on ${ticker} is ${lock.status}; only an open lock is hedged again` });
    return;
  }
  const ref = hedgeRefFor(ticker, holder);
  const prior = loadHedgeReceipts(RECEIPTS_PATH).filter((r) => r.ref === ref);
  const liveFills = prior
    .filter((r) => r.fill && !r.fill.simulated)
    .map((r) => ({ receiptId: r.id, at: r.at, orderId: r.fill?.ids.orderId ?? null, unitsMilli: r.fill?.unitsMilli ?? 0, costCents: r.fill?.costCents ?? 0 }));
  if (liveFills.length > 0 && url.searchParams.get("force") !== "1") {
    sendJson(res, 409, { ok: false, error: "already_live", message: `the venue already holds a fill for ${ticker}; ?force=1 to send another`, liveFills });
    return;
  }
  const routeWord = (url.searchParams.get("route") ?? "").trim();
  const executable = executableFor(ticker);
  let route: HedgeRoute | undefined = lockRouteFor(ticker);
  if (routeWord) {
    const named = hedgeVenuesFromEnv({ EVENT_HEDGE_VENUES: routeWord }).routes[0];
    if (!named) {
      sendJson(res, 400, { ok: false, error: "bad_request", message: `?route= is one of kalshi, prophetx, novig, polymarket; "${routeWord}" is none of them` });
      return;
    }
    if (!executable[named]) {
      sendJson(res, 409, { ok: false, error: "route_not_executable", message: `${VENUE_NAMES[hedgeVenueOf(named)]} cannot be sent to on ${ticker}: no live client for it`, executable });
      return;
    }
    route = named;
  }
  const flight = inFlightKey(holder, ticker);
  if (lockInFlight.has(flight)) {
    sendJson(res, 409, { ok: false, error: "lock_in_flight", message: "This position is being locked right now." });
    return;
  }
  lockInFlight.add(flight);
  try {
    const atIso = new Date().toISOString();
    const q = await quoteOneFn({ ticker, contracts: lock.contracts, entryCents: lock.entryCents, route, holderVenue: lock.holderVenue ?? "kalshi", executable });
    if (!q.ok) {
      sendJson(res, 200, { ok: false, at: atIso, ticker, code: q.code, message: q.detail });
      return;
    }
    const result = q.result;
    if (!result.quote.ok) {
      sendJson(res, 200, { ok: false, at: atIso, ticker, code: result.quote.code, message: result.quote.detail });
      return;
    }
    const chosen = lock.tier && result.quote.tiers[lock.tier] ? { ...result.quote, ...result.quote.tiers[lock.tier], tier: lock.tier } : result.quote;
    // a send that would truly leave passes the exposure caps first, as a lock does. A lock whose
    // hedge was simulated becomes a real-money lock here and is measured whole; one that already
    // has a real fill behind it adds the cost of this buy only (its floor and its holder's sum
    // are counted already).
    let hold: ExposureAdd | undefined;
    let intent: HedgeIntent | null = null;
    try {
      intent = hedgeIntentFor(ticker, chosen.hedge, result.books);
    } catch {
      // fillHedge meets the same fault and records it
    }
    if (intent && couldSendReal(intent)) {
      const asked = pendingRecordFor(ref, ticker, holder, atIso, { contracts: lock.contracts, tier: lock.tier ?? chosen.tier, floorCents: lock.floorCents, capCents: lock.capCents, creditCents: lock.creditCents }, intent);
      const reserve = reserveFor(intent, chosen.feesCents);
      const alreadyReal = fillsBehind(lock, holder, prior, lockedAttempts(loadPending(PENDING_PATH))).length > 0;
      hold = {
        game: gameKeyOf(ticker, lock.league),
        venue: intent.venue,
        holder: holderKeyOf(holder),
        gameCents: alreadyReal ? reserve : gameCentsOf(lock, reserve),
        venueCents: reserve,
        holderCents: alreadyReal ? 0 : holderCentsOf(lock),
      };
      const room = exposureGate(hold, asked, "resend");
      if (!room.ok) {
        sendJson(res, room.status === 200 ? 409 : room.status, { ok: false, at: atIso, ticker, error: room.code, code: room.code, message: room.detail ? `nothing was sent: ${room.detail}` : room.message, ...(room.caps ? { caps: room.caps } : {}) });
        return;
      }
    }
    // nothing is awaited between the check above and the hold fillHedge takes as it starts
    const receipt = await fillHedge(ref, chosen.hedge, result.books, { hold });
    sendJson(res, receipt ? 200 : 502, {
      ok: Boolean(receipt),
      at: atIso,
      ticker,
      ...(holder ? { holder } : {}),
      allowlisted: tickerIsArmed(ticker),
      // the route this send was held to: the operator's ?route=, else the one live venue; null when the live venues competed
      pinned: route ?? null,
      lock: {
        at: lock.at,
        contracts: lock.contracts,
        entryCents: lock.entryCents ?? null,
        tier: lock.tier ?? null,
        floorCents: lock.floorCents,
        capCents: lock.capCents,
        creditCents: lock.creditCents,
        hedgeUnitsMilli: lock.hedgeUnitsMilli ?? null,
        hedgeCostCents: lock.hedgeCostCents,
      },
      // the same position on this moment's book: what the hedge is sized and priced at now
      repriced: {
        tier: chosen.tier,
        floorCents: chosen.floorCents,
        capCents: chosen.capCents,
        creditCents: chosen.creditCents,
        hedgeUnitsMilli: "sharesMilli" in chosen.hedge ? chosen.hedge.sharesMilli : chosen.hedge.contractsMilli,
        hedgeCostCents: chosen.hedge.costCents + chosen.feesCents,
      },
      priorReceipts: prior.length,
      hedge: receipt
        ? {
            route: result.route,
            outcome: receipt.outcome,
            simulated: receipt.fill?.simulated ?? true,
            unitsMilli: receipt.fill?.unitsMilli ?? null,
            costCents: receipt.fill?.costCents ?? null,
            orderId: receipt.fill?.ids.orderId ?? null,
            via: receipt.fill && !receipt.fill.simulated ? (receipt.fill.via ?? "direct") : "book",
            fallbackReason: receipt.fallbackReason,
            receiptId: receipt.id,
            attempts: receipt.attempts.map((a) => ({ step: a.step, ok: a.ok, detail: a.detail })),
          }
        : null,
      ...(receipt ? {} : { error: "hedge_failed", message: lastScanError }),
    });
  } finally {
    lockInFlight.delete(flight);
  }
}

/** Open one simulated position for every quotable board row we have not seen. */
async function scanTick(): Promise<void> {
  if (!scan) return;
  try {
    const book = loadShadowPositions(LEDGER_PATH);
    const seen = new Set(book.map((p) => p.ticker));
    // Tickers armed for a live hedge belong to the tap, not the scan; a market a holder locked stays theirs.
    for (const t of hedgeChoice.live?.allowlist ?? []) seen.add(t);
    for (const { p } of allLocks()) seen.add(p.ticker);
    // Step over what the book already holds so each scan reaches the next games in the ranking.
    const state = await scan({ skipTickers: seen, inPlay: SCAN_IN_PLAY });
    const opened: Array<{ kind: "sports" | "crypto"; at: string }> = book.map((p) => ({ kind: p.kind, at: p.at }));
    let cryptoSkipped = 0;
    for (const { res, evBps } of state.rows) {
      const q = res.quote;
      if (!q.ok || seen.has(res.market.ticker)) continue;
      if (res.kind === "crypto" && !cryptoOpenAllowed(opened, Date.now(), openMix).allowed) {
        // Quotable, just enough of its kind in the window; not a refusal, not recorded.
        cryptoSkipped += 1;
        continue;
      }
      appendOrAlert(openRecordFor(res, q, evBps, state.atIso));
      seen.add(res.market.ticker);
      opened.push({ kind: res.kind, at: new Date().toISOString() });
      await fillHedge(res.market.ticker, q.hedge, res.books, { paper: true });
    }
    // the candidates the engine priced and declined this scan, kept so the record can say how often it says no
    if (state.refused && state.refused.length > 0) saveRefusals(REFUSALS_PATH, recordScanRefusals(loadRefusals(REFUSALS_PATH), state.refused, state.atIso));
    cryptoSkippedLastScan = cryptoSkipped;
    lastScanAt = new Date().toISOString();
    lastScanOkMs = Date.now();
    lastScanError = null;
    consecutiveScanFailures = 0;
  } catch (err) {
    // a failed scan skips one tick; the next one retries from scratch
    lastScanError = String(err instanceof Error ? err.message : err);
    consecutiveScanFailures += 1;
  }
  await healthTick();
}

/**
 * A combination ticket sold through the member's venue has no Kalshi market to read: the result
 * is the venue's own word on the combo market, read with the member's connection (the holder's
 * when the record names one), the pinned text checked against the market's description as it
 * reads now. Voided like any record when no word comes in time.
 */
async function settleComboRecord(p: ShadowPosition, path: string, now: number): Promise<void> {
  const eventMs = Date.parse(p.eventTimeIso);
  const marketId = p.memberSale?.marketId;
  if (!memberSessions || !marketId) throw new Error(`${p.ticker}: the member app is off; the combo's result cannot be read`);
  const member = memberKeyOf(p.holder ?? null);
  if (!memberSessions.state(member).connected) throw new Error(`${p.ticker}: the member's ${VENUE_NAMES[MEMBER_VENUE]} connection is not open; the combo's result waits`);
  const m = (await memberSessions.client(member).markets([marketId]))[0];
  const word = m ? marketResultWord(m) : null;
  if (word) {
    const at = new Date().toISOString();
    const ruleCheck = checkRule(p.rule, m ? comboRuleText(m) : null, at);
    if (ruleCheck.unchanged === false) {
      void alerter({ kind: "rule_changed", message: `${p.ticker} (${p.eventTitle}) settled ${word} under a combo text that changed since open: ${p.rule?.sha256.slice(0, 12)} -> ${ruleCheck.sha256?.slice(0, 12)}` });
    }
    appendOrAlert({ type: "settle", at, ticker: p.ticker, result: word, ruleCheck }, path);
  } else if (now > eventMs + VOID_AFTER_MS) {
    const reason = `no result on the venue's combo market ${Math.round(VOID_AFTER_MS / 3_600_000)}h after the last leg`;
    if (appendOrAlert({ type: "void", at: new Date().toISOString(), ticker: p.ticker, reason }, path)) {
      void alerter({ kind: "position_voided", message: `${p.ticker} (${p.eventTitle}) voided: ${reason}` });
    }
  }
}

/** Mark past events against their official results; void the unresolvable. */
async function settleTick(): Promise<void> {
  const now = Date.now();
  let due = 0;
  let failed = 0;
  const onBoth = ledgerPaths().flatMap((path) => loadShadowPositions(path).map((p) => ({ p, path })));
  for (const { p, path } of onBoth) {
    if (p.status !== "open") continue;
    const eventMs = Date.parse(p.eventTimeIso);
    if (!Number.isFinite(eventMs) || now < eventMs + SETTLE_GRACE_MS) continue;
    due += 1;
    try {
      if (p.memberSale?.combo) {
        await settleComboRecord(p, path, now);
        continue;
      }
      const r = await getMarketResult(p.ticker);
      if (r.result === "yes" || r.result === "no") {
        const at = new Date().toISOString();
        // the same read that carries the result carries the rule; compared to the pin, said either way
        const ruleCheck = checkRule(p.rule, ruleTextNowFor(p, r), at);
        if (ruleCheck.unchanged === false) {
          void alerter({ kind: "rule_changed", message: `${p.ticker} (${p.eventTitle}) settled ${r.result} under a rule text that changed since open: ${p.rule?.sha256.slice(0, 12)} -> ${ruleCheck.sha256?.slice(0, 12)}` });
        }
        const referenceRuleCheck = p.referenceRule ? checkRule(p.referenceRule, kalshiRuleText(r), at) : undefined;
        if (referenceRuleCheck?.unchanged === false) {
          void alerter({ kind: "rule_changed", message: `${p.ticker} (${p.eventTitle}) settled ${r.result}; the Kalshi reference market's text changed since open: ${p.referenceRule?.sha256.slice(0, 12)} -> ${referenceRuleCheck.sha256?.slice(0, 12)}` });
        }
        appendOrAlert(
          {
            type: "settle",
            at,
            ticker: p.ticker,
            result: r.result,
            ruleCheck,
            ...(referenceRuleCheck ? { referenceRuleCheck } : {}),
          },
          path,
        );
      } else if (now > eventMs + VOID_AFTER_MS) {
        const reason = `no official result ${Math.round(VOID_AFTER_MS / 3_600_000)}h after the event`;
        if (appendOrAlert({ type: "void", at: new Date().toISOString(), ticker: p.ticker, reason }, path)) {
          // A void is rare and worth a human look (postponement, ticker change, result feed gap).
          void alerter({ kind: "position_voided", message: `${p.ticker} (${p.eventTitle}) voided: ${reason}` });
        }
      }
    } catch (err) {
      // venue unreachable for this ticker; retried next tick
      failed += 1;
      lastSettleError = String(err instanceof Error ? err.message : err);
    }
  }
  if (failed === 0) lastSettleError = null;
  settleDueLastTick = due;
  settleFailuresLastTick = failed;
  lastSettleAt = new Date().toISOString();
  await healthTick();
}

/**
 * Close the positions whose scheduled exit has come: both legs sold into the live bids that
 * second, recorded priced or unpriced. One attempt per position; an unpriced leg leaves the
 * position open to settle as usual, and the record counts the attempt.
 */
async function closeTick(): Promise<void> {
  const now = Date.now();
  let due = 0;
  let failed = 0;
  for (const p of loadShadowPositions(LEDGER_PATH)) {
    if (p.status !== "open" || p.closeUnpriced) continue;
    const sched = earlyCloseSchedule(p.ticker, p.at, p.eventTimeIso, earlyCloseRule);
    if (!sched.selected || sched.closeAtMs === null || now < sched.closeAtMs) continue;
    // Past the margin the pricers refuse anyway; a close that missed its window is not forced.
    if (now > Date.parse(p.eventTimeIso) - earlyCloseRule.marginMs) continue;
    due += 1;
    try {
      const q = quoteEarlyClose(closeTermsOf(p), await closeBooksFn(p));
      const at = new Date().toISOString();
      if (!q.ok) {
        appendOrAlert({ type: "close", at, ticker: p.ticker, priced: false, reason: `${q.leg} leg: ${q.detail}` });
        continue;
      }
      appendOrAlert({ type: "close", at, ticker: p.ticker, priced: true, ...closeLinesOf(q) });
    } catch (err) {
      // venue unreachable; the schedule is still due next tick
      failed += 1;
      lastCloseError = String(err instanceof Error ? err.message : err);
    }
  }
  if (failed === 0) lastCloseError = null;
  closeDueLastTick = due;
  lastCloseAt = new Date().toISOString();
}

/**
 * Price every open game that is inside the pre-lock window and has no pre-lock read yet: the
 * engine's own quote path (fresh books from the feed, then the venues, plus every reference),
 * then both routes and each reference re-priced at the position's size. The read is appended to
 * the position's own ledger. A read the engine refuses for a reason that will not change before
 * the lock (the market closed, the odds out of range) is written as `unread` so it is not asked
 * again; a venue that is unreachable is retried next tick.
 */
async function rereadTick(): Promise<void> {
  if (!quoteOneFn || REREAD_HOURS <= 0 || rereadInFlight) return;
  rereadInFlight = true;
  const now = Date.now();
  let due = 0;
  let written = 0;
  let failed = 0;
  try {
    const onBoth = ledgerPaths().flatMap((path) => loadShadowPositions(path).map((p) => ({ p, path })));
    for (const { p, path } of onBoth) {
      // a member's own sale has no hedge route to re-read; its comparison was written with the sale
      if (p.status !== "open" || p.kind !== "sports" || p.prelock || p.route === "member_sale") continue;
      const eventMs = Date.parse(p.eventTimeIso);
      if (!Number.isFinite(eventMs) || eventMs <= now || eventMs - now > REREAD_HOURS * 3_600_000) continue;
      due += 1;
      if (written + failed >= REREAD_MAX_PER_TICK) continue;
      try {
        const q = await quoteOneFn({ ticker: p.ticker, contracts: p.contracts, entryCents: p.entryCents });
        const at = new Date().toISOString();
        const hoursToLock = Math.round(((eventMs - Date.parse(at)) / 3_600_000) * 10) / 10;
        if (!q.ok) {
          // a structural refusal (the engine checks the market and the window before any book): final for this position
          if (appendOrAlert({ type: "reread", at, ticker: p.ticker, phase: "prelock", hoursToLock, unread: q.code }, path)) written += 1;
          continue;
        }
        const res = q.result;
        const { routes, references } = rereadQuotesFor({
          route: p.route,
          ticker: p.ticker,
          lockTimeIso: p.eventTimeIso,
          pair: res.pair,
          markCents: res.markCents,
          entryCents: p.entryCents ?? res.markCents,
          contracts: p.contracts,
          now: new Date(at),
          config: searchConfig(),
          books: res.books,
        });
        const ok = appendOrAlert(
          {
            type: "reread",
            at,
            ticker: p.ticker,
            phase: "prelock",
            hoursToLock,
            markCents: res.markCents,
            routes,
            ...(references ? { references } : {}),
            ...(res.bookOrigins ? { bookOrigins: res.bookOrigins } : {}),
          },
          path,
        );
        if (ok) written += 1;
      } catch (err) {
        // the venues unreachable for this one; due again next tick
        failed += 1;
        lastRereadError = `${p.ticker}: ${String(err instanceof Error ? err.message : err)}`;
      }
    }
    if (failed === 0) lastRereadError = null;
  } finally {
    rereadInFlight = false;
    rereadDueLastTick = due;
    rereadWrittenLastTick = written;
    lastRereadAt = new Date().toISOString();
  }
}

/**
 * Price every open game that is inside its in-game minute and has no in-game read yet: the
 * engine's own quote path with the window set aside (quoteOne's inGame), then both routes and
 * each reference re-priced at the position's size, written to the position's own ledger as an
 * `in_game` re-read with the minutes into the game and the protected market's own spread. A read
 * the engine refuses for a reason that will not change (the market closed, the odds out of range)
 * is written as `unread`; a venue that is unreachable is retried next tick, within the late margin.
 */
async function inGameTick(): Promise<void> {
  if (!quoteOneFn || IN_GAME_MINUTES <= 0 || inGameInFlight) return;
  inGameInFlight = true;
  const now = Date.now();
  let due = 0;
  let written = 0;
  let failed = 0;
  try {
    const onBoth = ledgerPaths().flatMap((path) => loadShadowPositions(path).map((p) => ({ p, path })));
    for (const { p, path } of onBoth) {
      if (p.status !== "open" || p.kind !== "sports" || p.inGame || p.route === "member_sale") continue;
      const eventMs = Date.parse(p.eventTimeIso);
      if (!Number.isFinite(eventMs)) continue;
      const minutesIn = (now - eventMs) / 60_000;
      if (minutesIn < IN_GAME_MINUTES || minutesIn > IN_GAME_MINUTES + IN_GAME_LATE_MINUTES) continue;
      due += 1;
      if (written + failed >= REREAD_MAX_PER_TICK) continue;
      try {
        const q = await quoteOneFn({ ticker: p.ticker, contracts: p.contracts, entryCents: p.entryCents, inGame: true });
        const at = new Date().toISOString();
        const sinceStartMs = Date.parse(at) - eventMs;
        const stamp = { hoursToLock: -Math.round((sinceStartMs / 3_600_000) * 10) / 10, minutesIn: Math.round((sinceStartMs / 60_000) * 10) / 10 };
        if (!q.ok) {
          // the pairing's start is later than the record's (a delayed start): not in play yet, asked again next tick
          if (q.code === "not_started") continue;
          // a structural refusal (the market closed on the result, the odds out of range): final for this position
          if (appendOrAlert({ type: "reread", at, ticker: p.ticker, phase: "in_game", ...stamp, unread: q.code }, path)) written += 1;
          continue;
        }
        const res = q.result;
        const { routes, references } = rereadQuotesFor({
          route: p.route,
          ticker: p.ticker,
          lockTimeIso: p.eventTimeIso,
          pair: res.pair,
          markCents: res.markCents,
          entryCents: p.entryCents ?? res.markCents,
          contracts: p.contracts,
          now: new Date(at),
          config: inPlayConfig(searchConfig()),
          books: res.books,
        });
        const ok = appendOrAlert(
          {
            type: "reread",
            at,
            ticker: p.ticker,
            phase: "in_game",
            ...stamp,
            markCents: res.markCents,
            protectedBook: { yesBidCents: res.market.yesBidCents, yesAskCents: res.market.yesAskCents },
            routes,
            ...(references ? { references } : {}),
            ...(res.bookOrigins ? { bookOrigins: res.bookOrigins } : {}),
          },
          path,
        );
        if (ok) written += 1;
      } catch (err) {
        // the venues unreachable for this one; due again next tick while inside the late margin
        failed += 1;
        lastInGameError = `${p.ticker}: ${String(err instanceof Error ? err.message : err)}`;
      }
    }
    if (failed === 0) lastInGameError = null;
  } finally {
    inGameInFlight = false;
    inGameDueLastTick = due;
    inGameWrittenLastTick = written;
    lastInGameAt = new Date().toISOString();
  }
}

/** The hold key for one game's reference venue, and back. */
const holdKey = (ticker: string, id: ReferenceBookId) => `${ticker}|${id}`;
const splitHoldKey = (key: string): { ticker: string; id: ReferenceBookId } => {
  const i = key.lastIndexOf("|");
  return { ticker: key.slice(0, i), id: key.slice(i + 1) as ReferenceBookId };
};

/** The stream's open event lands in the queue; pricing it reads the venues, which happens off the stream's thread. */
function onHeldBookOpen(ev: HeldBookOpen): void {
  openQueue.push({ ev, attempts: 0 });
  void drainOpens();
}

const releaseHolds = (ticker: string) => {
  const h = holdsByTicker.get(ticker);
  if (!h) return;
  for (const k of h.keys) heldBooksConn?.release(k);
  holdsByTicker.delete(ticker);
};

/**
 * Price every open the stream reported, in order: the engine's own quote path at the position's
 * size, then both routes and every reference re-priced, written as a `book_open` re-read with
 * which venue opened and how. A structural refusal is written as `unread`; venues unreachable
 * are tried again next tick, a few times. Either way the game's holds are then released: one
 * open per position is the measure.
 */
async function drainOpens(): Promise<void> {
  if (openDraining || !quoteOneFn) return;
  openDraining = true;
  try {
    const retry: typeof openQueue = [];
    while (openQueue.length) {
      const item = openQueue.shift()!;
      const { ticker, id } = splitHoldKey(item.ev.key);
      const hold = holdsByTicker.get(ticker);
      const pos = hold ? loadShadowPositions(hold.path).find((p) => p.ticker === ticker) : undefined;
      if (!hold || !pos || pos.bookOpen || pos.status !== "open" || pos.route === "member_sale") {
        releaseHolds(ticker);
        continue;
      }
      const asks = [...item.ev.book.asks].sort((a, b) => a.price - b.price);
      const bids = [...item.ev.book.bids].sort((a, b) => b.price - a.price);
      const opened: ShadowBookOpened = {
        venue: id,
        caught: item.ev.caught,
        heldSinceIso: item.ev.sinceIso,
        bestAskCents: asks[0] ? Math.round(asks[0].price * 100) : null,
        bestBidCents: bids[0] ? Math.round(bids[0].price * 100) : null,
        depthShares: Math.floor(asks.reduce((s, l) => s + l.size, 0)),
      };
      const eventMs = Date.parse(pos.eventTimeIso);
      try {
        const q = await quoteOneFn({ ticker, contracts: pos.contracts, entryCents: pos.entryCents });
        const at = new Date().toISOString();
        const hoursToLock = Math.round(((eventMs - Date.parse(at)) / 3_600_000) * 10) / 10;
        if (!q.ok) {
          if (appendOrAlert({ type: "reread", at, ticker, phase: "book_open", hoursToLock, unread: q.code, opened }, hold.path)) bookOpensWritten += 1;
        } else {
          const res = q.result;
          const { routes, references } = rereadQuotesFor({
            route: pos.route,
            ticker,
            lockTimeIso: pos.eventTimeIso,
            pair: res.pair,
            markCents: res.markCents,
            entryCents: pos.entryCents ?? res.markCents,
            contracts: pos.contracts,
            now: new Date(at),
            config: searchConfig(),
            books: res.books,
          });
          const ok = appendOrAlert(
            {
              type: "reread",
              at,
              ticker,
              phase: "book_open",
              hoursToLock,
              markCents: res.markCents,
              routes,
              ...(references ? { references } : {}),
              ...(res.bookOrigins ? { bookOrigins: res.bookOrigins } : {}),
              opened,
            },
            hold.path,
          );
          if (ok) bookOpensWritten += 1;
        }
        releaseHolds(ticker);
      } catch (err) {
        lastHoldError = `${ticker} open: ${String(err instanceof Error ? err.message : err)}`;
        if (item.attempts + 1 < BOOK_OPEN_MAX_ATTEMPTS) retry.push({ ev: item.ev, attempts: item.attempts + 1 });
        else releaseHolds(ticker);
      }
    }
    openQueue.push(...retry);
  } finally {
    openDraining = false;
  }
}

/**
 * Reconcile the holds with the ledgers: every open game inside the hold window that has no
 * book-open read yet is held (one subscription per reference venue the feed lists for its
 * opposing outcome); a game that left the window, settled, or has its read is released. A game
 * the feed has no reference listing for yet is asked about again next tick, through the source's
 * cached lookup. Then any opens waiting are priced.
 */
async function holdTick(): Promise<void> {
  if (!heldSource || HOLD_HOURS <= 0 || !quoteOneFn) return;
  if (!heldBooksConn) heldBooksConn = heldSource.heldBooks({ onOpen: onHeldBookOpen, onLog: (l) => console.log(`[event-shadow] ${l}`) });
  const now = Date.now();
  const wanted = new Map<string, { path: string; p: ShadowPosition }>();
  let notMapped = 0;
  lastHoldError = null;
  try {
    for (const path of ledgerPaths()) {
      for (const p of loadShadowPositions(path)) {
        if (p.status !== "open" || p.kind !== "sports" || p.bookOpen) continue;
        const eventMs = Date.parse(p.eventTimeIso);
        if (!Number.isFinite(eventMs) || eventMs <= now || eventMs - now > HOLD_HOURS * 3_600_000) continue;
        wanted.set(p.ticker, { path, p });
      }
    }
    for (const ticker of [...holdsByTicker.keys()]) if (!wanted.has(ticker)) releaseHolds(ticker);
    let looked = 0;
    for (const [ticker, { path }] of wanted) {
      if (holdsByTicker.has(ticker)) continue;
      if (looked >= HOLD_MAX_NEW_PER_TICK) break;
      looked += 1;
      const streams = await heldSource.referenceStreams(ticker);
      if (!streams || streams.length === 0) {
        notMapped += 1;
        continue;
      }
      const keys: string[] = [];
      for (const s of streams) {
        const key = holdKey(ticker, s.id);
        const r = heldBooksConn.hold(key, s.stream);
        if (r === "held" || r === "already") keys.push(key);
        else lastHoldError = `${ticker}: hold ${r}`;
      }
      if (keys.length) holdsByTicker.set(ticker, { path, keys, sinceIso: new Date().toISOString() });
    }
    await drainOpens();
    const st = heldBooksConn.status();
    if (st.lastError && !lastHoldError) lastHoldError = st.lastError;
  } catch (err) {
    lastHoldError = String(err instanceof Error ? err.message : err);
  } finally {
    holdWantedLastTick = wanted.size;
    holdNotMappedLastTick = notMapped;
    lastHoldAt = new Date().toISOString();
  }
}

/**
 * The last-leg shadow's router: the engine's own quote (quoteOne), exactly as the lock path calls
 * it for a parlay at its last pick — every hedge venue offered tonight read, the route pinned or
 * competed as the live executor allows for this ticker, the terms headed at the parlay tier — so a
 * simulated ticket's moment is priced where a real one's lock would be sent. Null until the engine
 * is wired (main()); the tick then quotes nothing rather than quoting off one book.
 */
export function lastLegRouter(): LastLegRouter | null {
  const quote = quoteOneFn;
  const markets = listGameMarketsFn;
  if (!quote || !markets) return null;
  return {
    markets: () => markets(),
    quote: async ({ ticker, contracts, entryCents }): Promise<RoutedQuote> => {
      const q = await quote({ ticker, contracts, entryCents, route: lockRouteFor(ticker), holderVenue: "kalshi", executable: executableFor(ticker) });
      if (!q.ok) return { ok: false, code: q.code, detail: q.detail };
      const r = headedAt(q.result, PARLAY_LAST_PICK_TIER);
      if (!r.quote.ok) return { ok: false, code: r.quote.code, detail: r.quote.detail };
      const h = r.quote.hedge;
      const route: HedgeRoute = r.route ?? (h.venue === "kalshi" ? "kalshi_self" : h.venue);
      return {
        ok: true,
        markCents: r.markCents,
        route,
        terms: r.quote,
        hedgeUnitsMilli: "sharesMilli" in h ? h.sharesMilli : h.contractsMilli,
        hedgeCostCents: h.costCents,
        ...(h.venue === "polymarket" ? { hedgeTokenId: h.tokenId } : {}),
      };
    },
  };
}

/** Resolve legs, quote the moment, build tickets: one pass of the last-leg shadow. */
async function lastLegTick(): Promise<void> {
  if (!lastLegCfg.enabled) return;
  const router = lastLegRouter();
  if (!router) return; // the engine is not wired yet: no tickets built, no moment priced off one book
  try {
    lastLastLegReport = await runLastLegTick(
      {
        nowMs: () => Date.now(),
        catalog: () => getComboMarkets({ maxPages: lastLegCfg.catalogPages }),
        legStatus: (slug) => getComboLegStatus(slug),
        noBook: (tokenId) => getPmBook(tokenId),
        load: () => loadLastLegTickets(LASTLEG_PATH),
        append: (record) => appendLastLegRecord(LASTLEG_PATH, record),
        router,
      },
      lastLegCfg,
      searchConfig(),
    );
    lastLastLegError = lastLastLegReport.errors.length ? lastLastLegReport.errors[lastLastLegReport.errors.length - 1] : null;
  } catch (err) {
    lastLastLegError = String(err instanceof Error ? err.message : err);
  }
  lastLastLegAt = new Date().toISOString();
}

/** Evaluate the counters against the alert thresholds; runs after every tick. */
async function healthTick(): Promise<void> {
  const alerts = evaluateShadowHealth(
    {
      nowMs: Date.now(),
      scanMs: SCAN_MS,
      lastScanOkMs,
      bootMs: BOOT_MS,
      consecutiveScanFailures,
      lastScanError,
      settleFailuresLastTick,
      settleDueLastTick,
      scanFailingRaised,
    },
    alertCfg,
  );
  for (const a of alerts) {
    if (a.kind === "scan_failing") scanFailingRaised = true;
    if (a.kind === "scan_recovered") scanFailingRaised = false;
    await alerter(a);
  }
}

/** Our own real fills, replayed from the hedge trail, the pending trail and every lock ledger (realizedBook.ts). */
function realizedBook(): RealizedBook {
  return buildRealizedBook({
    receipts: loadHedgeReceipts(RECEIPTS_PATH),
    pending: loadPending(PENDING_PATH),
    locks: allLocks().map(({ p, holder }) => ({ p, holder })),
  });
}

/** One UTC day checked against the venues, now: every venue is asked once, and one that cannot be read says so. */
async function checkDay(day: string): Promise<DayRecon> {
  const book = realizedBook();
  const reads = await readVenueFills(day, book.fills, book.notCounted, fillReaders.readers, fillReadOpts);
  return reconcileDay({ day, fills: book.fills, notCounted: book.notCounted, reads });
}

let reconRunning = false;
/** days the timer has tried in this process: a day is tried once, whatever came of it */
const reconTried = new Set<string>();
let lastReconTickAt: string | null = null;
let lastReconError: string | null = null;

/** Check a day and keep the result: one line appended, and the alert when a venue differs. */
async function keepDayCheck(day: string, trigger: ReconRunRecord["trigger"]): Promise<ReconRunRecord> {
  const record = reconRunOf(await checkDay(day), new Date().toISOString(), trigger, fillReaders.view);
  try {
    appendReconRun(RECON_PATH, record);
    lastReconError = null;
  } catch (err) {
    lastReconError = `the check for ${day} ran and could not be kept: ${String(err instanceof Error ? err.message : err)}`;
    void alerter({ kind: "ledger_write_failed", message: `could not append the daily check for ${day} to ${RECON_PATH}: ${String(err instanceof Error ? err.message : err)}` });
  }
  const differs = differsAlertText(record);
  if (differs) void alerter({ kind: "venue_fills_differ", message: differs });
  return record;
}

/**
 * The timer's run: the UTC day that ended last, once. A day with a kept line is not run again, a
 * day this process already tried is not tried again, and nothing here retries a venue.
 */
async function reconTick(now = new Date()): Promise<ReconRunRecord | null> {
  if (!RECON_DAILY || reconRunning) return null;
  lastReconTickAt = now.toISOString();
  let day: string | null = null;
  try {
    day = dailyCheckDue(now, RECON_AFTER_MIN * 60_000, new Set(loadReconRuns(RECON_PATH).map((r) => r.day)), reconTried);
    if (!day) return null;
    reconTried.add(day);
    reconRunning = true;
    return await keepDayCheck(day, "daily");
  } catch (err) {
    lastReconError = `the check${day ? ` for ${day}` : ""} did not run: ${String(err instanceof Error ? err.message : err)}`;
    return null;
  } finally {
    reconRunning = false;
  }
}

/** The daily check for the operator's health body: on or off, which key reads what, the last kept day and the last one that differed. */
function reconHealth(): Record<string, unknown> {
  const runs = latestRunPerDay(loadReconRuns(RECON_PATH));
  const differing = runs.find((r) => r.verdict === "differs");
  return {
    daily: RECON_DAILY,
    afterMinutesUtc: RECON_AFTER_MIN,
    path: RECON_PATH,
    ...ledgerStats(RECON_PATH),
    readers: fillReaders.view,
    running: reconRunning,
    lastTickAt: lastReconTickAt,
    lastError: lastReconError,
    lastRun: runs[0] ? reconRunView(runs[0]) : null,
    // the newest day whose kept check differs, until a later check of that day says otherwise
    lastDiffers: differing ? reconRunView(differing) : null,
  };
}

/**
 * The public liveness body: is it up, is it scanning, how many positions. Paths on disk, hedge
 * strategy and venues, error text and failure counters are operator information (healthBody).
 */
function publicHealthBody(): Record<string, unknown> {
  const mismatch = recordFingerprints()?.mismatch ?? null;
  return {
    ok: true,
    service: "event-protect-shadow",
    positions: allPositions().length,
    lastScanAt,
    lastSettleAt,
    // present only while the record's ledger does not hash to a fingerprint that was published for it
    ...(mismatch ? { ledgerFingerprint: { ok: false, day: mismatch.day, message: mismatchWords(mismatch.day) } } : {}),
  };
}

function healthBody(): Record<string, unknown> {
  const stats = ledgerStats(LEDGER_PATH);
  const recordFp = recordFingerprints();
  const lockFps = lockFingerprints();
  return {
    ok: true,
    service: "event-protect-shadow",
    startedAt: STARTED_AT,
    positions: allPositions().length,
    // the operator's sign-in (operatorSession.ts): /operator sets a cookie for this long; whether a token in an address is still read
    operatorSignIn: { page: OPERATOR_SIGN_IN_PATH, hours: OP_SESSION.ttlMs / 3_600_000, tokenInAddress: OP_SESSION.queryToken ? "read, and a page opened that way is sent on without it" : "not read", ...(OP_SESSION.notes.length > 0 ? { notes: OP_SESSION.notes } : {}) },
    ledger: { path: LEDGER_PATH, ...stats },
    // the daily fingerprints of every ledger: `mismatches` must read zero
    ledgerFingerprints: recordFp
      ? {
          on: true,
          checkEveryMs: FINGERPRINT_CHECK_MS,
          mismatches: [recordFp, ...lockFps.map((l) => l.status)].filter((s) => s.mismatch).length,
          record: fingerprintSummary(LEDGER_PATH, recordFp),
          locks: lockFps.map((l) => ({ holder: l.holder ?? "(shared)", ...fingerprintSummary(l.path, l.status) })),
        }
      : { on: false, off: "EVENT_SHADOW_FINGERPRINTS=0" },
    lastScanAt,
    lastSettleAt,
    lastScanError,
    lastSettleError,
    consecutiveScanFailures,
    settleFailuresLastTick,
    settleDueLastTick,
    earlyClose: { ...earlyCloseRule, everyMs: CLOSE_MS, lastCloseAt, lastCloseError, closeDueLastTick },
    // the pre-lock read: on or off, how far before the lock, the last tick's counters
    reread: { hours: REREAD_HOURS, everyMs: REREAD_MS, lastAt: lastRereadAt, lastError: lastRereadError, dueLastTick: rereadDueLastTick, writtenLastTick: rereadWrittenLastTick },
    inGame: { minutes: IN_GAME_MINUTES, lateMinutes: IN_GAME_LATE_MINUTES, everyMs: REREAD_MS, lastAt: lastInGameAt, lastError: lastInGameError, dueLastTick: inGameDueLastTick, writtenLastTick: inGameWrittenLastTick },
    // the held books: on or off (and why), the window, what is held and in which state, opens written
    heldBooks: {
      hours: HOLD_HOURS,
      everyMs: HOLD_MS,
      on: Boolean(heldSource) && HOLD_HOURS > 0,
      ...(!heldSource ? { off: "aggregator key not set" } : HOLD_HOURS <= 0 ? { off: "EVENT_SHADOW_HOLD_HOURS=0" } : {}),
      lastAt: lastHoldAt,
      lastError: lastHoldError,
      wantedLastTick: holdWantedLastTick,
      notMappedLastTick: holdNotMappedLastTick,
      holding: holdsByTicker.size,
      queued: openQueue.length,
      bookOpensWritten,
      stream: heldBooksConn ? heldBooksConn.status() : null,
    },
    openMix: { ...openMix, cryptoSkippedLastScan },
    lastLeg: {
      ...lastLegCfg,
      ledger: { path: LASTLEG_PATH, ...ledgerStats(LASTLEG_PATH) },
      lastTickAt: lastLastLegAt,
      lastError: lastLastLegError,
      lastReport: lastLastLegReport,
    },
    // Each slate with the link to send: the slate page on its own derived key (opens that one slate
    // and no other) and the demo in the venue's brand. Operator body only; the public health body
    // does not list prospects.
    slates: {
      keyConfigured: Boolean((SLATE_KEY ?? "").trim()),
      configured: venueSlates.map((s) => {
        const link = slateLinkKey(SLATE_KEY, s.slug);
        return {
          slug: s.slug,
          name: s.name,
          leagues: s.leagues,
          shareUrl: link ? `${RECORD_URL}/slate/${s.slug}?k=${link}` : null,
          demoUrl: `${DEMO_URL}/?brand=${encodeURIComponent(s.name)}${link ? `&k=${link}` : ""}`,
        };
      }),
    },
    alertsConfigured: Boolean((alertCfg.telegramBotToken && alertCfg.telegramChatId) || alertCfg.webhookUrl),
    // real money open right now against its caps (exposureCaps.ts): per game (the largest few), per hedge venue, per holder; open, cap, room left, in cents
    exposure: exposureHealth(),
    // our own real fills (realizedBook.ts) and the daily check of them against the venues' own (realizedRecon.ts)
    realized: (() => {
      try {
        const book = realizedBook();
        const t = book.totals;
        return {
          realFills: t.realFills,
          realLocks: t.realLocks,
          open: t.open,
          settled: t.settled,
          closed: t.closed,
          unresolved: t.unresolved,
          unattachedFills: t.unattachedFills,
          notCounted: book.notCounted.length,
          cashPaidCents: t.cashPaidCents,
          realizedCents: t.realizedCents,
          dailyCheck: reconHealth(),
        };
      } catch (err) {
        // the service is up whether or not the book can be replayed
        return { error: String(err instanceof Error ? err.message : err) };
      }
    })(),
    lock: {
      enabled: LOCK_ROUTES_ON,
      sharedKey: Boolean(LOCK_KEY),
      reservedTickers: hedgeChoice.live?.allowlist ?? [],
      anyTicker: hedgeChoice.live?.anyTicker ?? false,
      positions: allLocks().length,
      ledger: { path: LOCK_LEDGER_PATH, ...ledgerStats(LOCK_LEDGER_PATH) },
      // real-money locks buy the hedge first (hedgeFirst.ts): attempts by ending, and the two counts that must read zero
      hedgeFirst: pendingHealth(),
      // who may lock (aliases only, never keys), each with their ledger and how many locks stand on it
      holders: HOLDER_KEYS.holders.map((h) => {
        const path = lockLedgerPathFor(h.holder);
        return { holder: h.holder, positions: loadShadowPositions(path).length, ledger: { path, ...ledgerStats(path) } };
      }),
      ...(HOLDER_KEYS.notes.length ? { holderNotes: HOLDER_KEYS.notes } : {}),
      // whose lock must have a real hedge behind it or be refused (realOnlyHolders.ts): everyone, or the aliases named;
      // the holders with a key who are not named, for whom a tap can still write a lock with nothing bought; the refusals so far
      realOnly: (() => {
        const refused = notRealRefusals(loadPending(PENDING_PATH));
        return {
          everyone: REAL_ONLY.all,
          holders: REAL_ONLY.holders,
          notRealOnly: notRealOnly(REAL_ONLY, HOLDER_KEYS.holders.map((h) => h.holder)),
          sharedKeyRealOnly: isRealOnly(REAL_ONLY, null),
          ...(REAL_ONLY.notes.length ? { notes: REAL_ONLY.notes } : {}),
          refusals: { count: refused.count, last: refused.last ? { at: refused.last.at, ref: refused.last.ref, source: refused.last.source, detail: refused.last.detail } : null },
        };
      })(),
      // the user terms (termsAcceptance.ts): the version in force, how many acceptances of it are on the file, and
      // the holders with a key who have none (each is refused at the quote and the tap until they accept)
      terms: (() => {
        const on = termsOnRecordFor(TERMS, TERMS.required ? loadTermsAcceptances(TERMS_PATH) : [], HOLDER_KEYS.holders.map((h) => h.holder));
        return {
          required: TERMS.required,
          ...(TERMS.terms ? { version: TERMS.terms.version, url: TERMS.terms.url } : {}),
          ...(TERMS.notes.length ? { notes: TERMS.notes } : {}),
          ...(on ? { accepted: on.holders, notAccepted: on.missing } : {}),
          file: { path: TERMS_PATH, ...ledgerStats(TERMS_PATH) },
          refusals: termsRefusals,
        };
      })(),
      // the holder's venue account, read-only: configured or not, never the key
      holderPositions: { configured: Boolean(venueClient), ...(venueClient ? { api: venueClient.kind } : {}), ...(venueClientNote ? { note: venueClientNote } : {}), lastReadAt: positionsCache ? new Date(positionsCache.at).toISOString() : null },
      // the member app (memberApp.ts): on or off and why, where the store is, who is connected by alias and venue id; never a token, a code or the secret
      member: {
        configured: Boolean(memberSessions),
        venue: MEMBER_VENUE,
        // the hosted page's access code (accessGate.ts): on or off, the codes by name, how often each was entered since start; never a code
        access: memberAccessTally.summary(),
        ...(memberSessions
          ? {
              host: memberSessions.cfg.host,
              redirectUri: memberSessions.cfg.redirectUri,
              page: `${RECORD_URL}${MEMBER_APP_PATH}`,
              ...(MEMBER_APP_VENUE_URL ? { venueUrl: MEMBER_APP_VENUE_URL } : {}),
              scopes: memberSessions.cfg.scopes,
              tokensPath: memberSessions.cfg.storePath,
              orderWaitMs: memberOrderOpts.waitMs ?? 3000,
              inPlay: memberInPlay,
              // the page calls itself a demo: paper money on the venue's demo (MEMBER_APP_DEMO, else read from the venue's host)
              demo: memberDemo,
              // a member's rules (memberRules.ts): on or off, the beat, the stop's hold, and how many are standing; never whose
              rules: { on: memberRulesOn(), tickMs: memberRuleSettings.tickMs, holdSec: Math.round(memberRuleSettings.holdMs / 1000), ...(memberRulesOn() ? { watching: memberRuleStore().watching().length } : {}) },
              // combos through the venue's negotiation (memberCombo.ts): the mode, in auto what its combo topic has answered, and the desk's counts (never a member's)
              comboRfq: {
                mode: memberComboRfq,
                live: comboRfqLive(),
                maxLegs: memberComboMaxLegs,
                ...(memberComboRfq === "auto" ? { path: comboRfqPath.state, checkedAt: comboRfqPath.checkedAtMs ? new Date(comboRfqPath.checkedAtMs).toISOString() : null, ...(comboRfqPath.why ? { why: comboRfqPath.why } : {}) } : {}),
                ...(comboDeskInst ? { desk: comboDeskInst.stats() } : {}),
              },
              compareWaitMs: MEMBER_COMPARE_WAIT_MS,
              // the buy ticket on the Games tab (memberBuy.ts): on or off and the most one order may spend; the totals are the operator's (/api/shadow/member/buys)
              buy: { on: memberBuy.on, maxOrderUsd: memberBuy.maxOrderCents / 100, ...(memberBuy.notes.length ? { notes: memberBuy.notes } : {}) },
              // the last pick of a combo, with the ticket left open (memberCover.ts): on with the buy ticket unless MEMBER_APP_LAST_LEG says off
              lastLeg: { on: memberLastLegOn() },
              members: memberSessions.summary(),
              ...(MEMBER_APP_HOSTNAME ? { hostname: MEMBER_APP_HOSTNAME } : {}),
              ...(memberCatalogSample.size ? { catalogue: Object.fromEntries(memberCatalogSample) } : {}),
            }
          : {}),
        ...(memberApp.notes.length ? { notes: memberApp.notes } : {}),
      },
    },
    hedge: {
      strategy: hedgeChoice.strategy,
      // EVENT_HEDGE_KILL_SWITCH as read at start: on, no hedge order and no quote request leaves, in any strategy
      killSwitch: hedgeChoice.killSwitch,
      // the venues every quote competes tonight (EVENT_HEDGE_VENUES), and any word in it the reader did not know
      offeredVenues: HEDGE_VENUES.routes.map((r) => HEDGE_VENUE_NAMES[r] ?? r),
      offeredVenuesSource: HEDGE_VENUES.source,
      ...(HEDGE_VENUES.unknown.length ? { offeredVenuesUnknown: HEDGE_VENUES.unknown } : {}),
      prophetxFeeBps: PROPHETX_FEE_BPS,
      // the leagues ProphetX charges per share at the trade instead, and that rate
      prophetxTakerLeagues: prophetxTakerLeaguesFromEnv(process.env),
      prophetxTakerBps: prophetxTakerBpsFromEnv(process.env),
      rfqVenues: hedgeChoice.rfqVenues,
      polymarketBuilderCode: hedgeChoice.polymarketBuilderCode,
      live: hedgeChoice.live,
      notes: hedgeChoice.notes,
      // the Kalshi account routes (tier, subaccounts, shard cash) need the account owner's key; on or off, never the key
      kalshiAccountRoutes: Boolean(kalshiAccount),
      // the aggregator's pod as a sending path: configured when the TRADE key is set and via=aggregator
      aggregatorPod: Boolean(hedgeChoice.aggregatorOrders),
      receipts: { path: RECEIPTS_PATH, ...ledgerStats(RECEIPTS_PATH) },
      // the books the quote is priced from: the aggregator's feed first when its key is set, the venues directly behind it
      pricingSource: pricingSourceStatusFn ? pricingSourceStatusFn() : { aggregator: { configured: false }, notes: ["engine not loaded yet"] },
      // other regulated exchanges read as price references on each open: which dialects, never the keys
      referenceBooks,
      // an exchange that publishes only yesterday's tape, read the same way: on or off
      referencePrints,
    },
  };
}

function pageData(): { atIso: string; positions: ShadowPosition[] } {
  return { atIso: new Date().toISOString(), positions: allPositions() };
}

/** Settled most recent first, open next to lock first, closed most recent first. */
function splitPositions(positions: ShadowPosition[]): { settled: ShadowPosition[]; open: ShadowPosition[]; closed: ShadowPosition[] } {
  return {
    settled: positions.filter((p) => p.status === "settled").sort((a, b) => (b.settledAt ?? "").localeCompare(a.settledAt ?? "")),
    open: positions.filter((p) => p.status === "open").sort((a, b) => a.eventTimeIso.localeCompare(b.eventTimeIso)),
    closed: positions.filter((p) => p.status === "closed").sort((a, b) => (b.closedAt ?? "").localeCompare(a.closedAt ?? "")),
  };
}

/**
 * The public JSON carries the live book's outcomes. The rule books (what each
 * alternative would have done) stay with the operator; only their existence
 * is public.
 */
function publicSummary(s: ShadowSummary): Omit<ShadowSummary, "counterfactuals"> & {
  counterfactuals: { recordedSince: string | null; positionsWithCounterfactuals: number };
} {
  const { counterfactuals, ...rest } = s;
  return {
    ...rest,
    counterfactuals: {
      recordedSince: counterfactuals.recordedSince,
      positionsWithCounterfactuals: counterfactuals.positionsWithCounterfactuals,
    },
  };
}

/**
 * EVERY FILE THIS SERVICE KEEPS (keptFiles.ts): the files it is set to write, and everything
 * beside them that is one of theirs (a holder's ledger, a ledger's daily fingerprints, what a
 * reset archived). GET /api/shadow/export/files lists them; GET /api/shadow/export?file=<name>
 * is one of them byte for byte. The nightly backup copies the whole list. The members' sealed
 * connections are listed and never exported.
 */
function keptFilesList(): KeptFilesList {
  const bases: KeptBase[] = [
    { key: "record", role: "the record's ledger", path: LEDGER_PATH },
    { key: "lock", role: "lock ledger", path: LOCK_LEDGER_PATH },
    { key: "pending", role: "real-money lock attempts (the pending trail)", path: PENDING_PATH },
    { key: "receipts", role: "hedge receipts", path: RECEIPTS_PATH },
    { key: "parlay", role: "parlay ledger", path: LASTLEG_PATH },
    { key: "recon", role: "daily check against the venues' fills", path: RECON_PATH },
    { key: "terms", role: "terms acceptances", path: TERMS_PATH },
    { key: "member-buys", role: "members' buys placed from the hosted page", path: MEMBER_BUYS_PATH },
    { key: "refusals", role: "scan refusal counts", path: REFUSALS_PATH },
  ];
  // listed whether or not the member page is switched on now: a store left on the disk from when it was is still never exported
  const memberStore = memberSessions?.cfg.storePath ?? join(dirname(LOCK_LEDGER_PATH), "member-tokens.json");
  bases.push({ key: "combo-legs", role: "where members' combination picks were placed", path: join(dirname(memberStore), "member-combo-legs.json") });
  bases.push({ key: "member-connections", role: "members' sealed venue connections", path: memberStore, notCopied: "credentials: kept on the disk only; a member whose connection is lost connects again" });
  return keptFiles(bases);
}

/** One file, byte for byte, as it stood when the request arrived: lines appended while it is sent are not part of this copy. */
function streamFileAsItStands(res: ServerResponse, path: string, downloadName: string, contentType: string): void {
  const size = existsSync(path) ? statSync(path).size : 0;
  res.writeHead(200, {
    "content-type": contentType,
    "content-length": size,
    ...(size > 0 ? { "content-disposition": `attachment; filename="${downloadName}"` } : {}),
    "cache-control": "no-store",
  });
  if (size === 0) {
    res.end();
    return;
  }
  createReadStream(path, { start: 0, end: size - 1 }).pipe(res);
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end(JSON.stringify(body));
}

/** The paths that are the operator's alone: the session cookie counts there without being asked for. */
const isOperatorOnlyPath = (pathname: string): boolean => OPERATOR_PATHS.has(pathname) || pathname.startsWith("/api/shadow/kalshi/");
const SIGN_IN_DEPS: SignInDeps = {
  auth: adminAuth,
  cfg: OP_SESSION,
  service: "Earn & Protect event record",
  links: [
    { href: "/pilot-check", label: "Pilot check" },
    { href: "/holders", label: "Holders" },
    { href: "/usage", label: "Usage" },
    { href: "/capital", label: "Capital" },
    { href: "/venues", label: "Venues" },
    { href: "/report", label: "Rule comparison" },
    { href: "/scoreboard?as=operator", label: "Scoreboard, venues named" },
    { href: "/healthz?as=operator", label: "Status" },
  ],
  // per caller, and across all callers: the caller's address is read from a header a caller can write
  allowAttempt: (who, nowMs) => signInAttempts.allow(who, nowMs) && signInAttemptsAll.allow("all", nowMs),
  operatorOnlyPath: isOperatorOnlyPath,
};

const server = createServer((req: IncomingMessage, res: ServerResponse) => {
  // an address that is not a path is refused here; read loosely it threw, and that ended the process
  const url = requestUrl(req.url, PORT);
  if (!url) return refuseBadAddress(res);
  try {
    answer(req, res, url);
  } catch (err) {
    // nothing a request can send ends the process: what a route does not catch is a 500
    if (!res.headersSent) sendJson(res, 500, { ok: false, error: String(err instanceof Error ? err.message : err) });
    else res.end();
  }
});

function answer(req: IncomingMessage, res: ServerResponse, url: URL): void {
  // THE OPERATOR'S SIGN-IN (operatorSession.ts): the sign-in page, the sign-out, and an old link
  // with the token in its address, which signs the browser in and goes on without it. The member
  // page's own host has no operator views; it is left to its redirect below.
  const signInRoute = url.pathname === OPERATOR_SIGN_IN_PATH || url.pathname === OPERATOR_SIGN_OUT_PATH || (req.method === "GET" && url.searchParams.has("token"));
  if (signInRoute && !isMemberAppHost(req)) {
    void handleOperatorSignIn(req, res, url, SIGN_IN_DEPS)
      .then((answered) => {
        if (!answered) route(req, res, url);
      })
      .catch((err: unknown) => {
        if (!res.headersSent) sendJson(res, 500, { ok: false, error: String(err instanceof Error ? err.message : err) });
        else res.end();
      });
    return;
  }
  route(req, res, url);
}

function route(req: IncomingMessage, res: ServerResponse, url: URL): void {
  const askedPath = url.pathname;
  const opCheck = operatorCheck({ auth: adminAuth, cfg: OP_SESSION, headers: req.headers, method: req.method ?? "GET", url, operatorOnlyPath: isOperatorOnlyPath(url.pathname), nowMs: Date.now() });
  const operator = opCheck.operator;
  try {
    if (isMemberAppHost(req)) {
      // the page's own host: the root is the page; the page's files, the member callback and the
      // API stay; everything else lives on the record URL
      if (url.pathname === "/") url.pathname = MEMBER_APP_PATH;
      else if (url.pathname === "/privacy") url.pathname = `${MEMBER_APP_PATH}/privacy`;
      else if (!(url.pathname.startsWith(MEMBER_APP_PATH) || url.pathname.startsWith("/api/") || url.pathname === "/healthz")) {
        res.writeHead(302, { location: `${RECORD_URL}${url.pathname}${url.search}`, "cache-control": "no-store" });
        res.end();
        return;
      }
    }
    if (isOperatorOnlyPath(url.pathname) && !operator) {
      // a browser asking for an operator page is sent to the sign-in and back; a script gets the 403 it always got
      if (adminAuth.enabled && req.method === "GET" && wantsHtml(req.headers) && isPagePath(url.pathname) && !(OP_SESSION.queryToken && url.searchParams.has("token"))) {
        res.writeHead(303, { location: signInLocation(url), "cache-control": "no-store" });
        res.end();
        return;
      }
      sendJson(res, 403, {
        ok: false,
        error: adminAuth.enabled ? "bad admin token" : "operator views disabled: set EVENT_X_ADMIN_TOKEN",
        // a session that was sent and did not count says why, so a refused write is not mistaken for a signed-out browser
        ...(opCheck.cookieIgnored === "cross_site" ? { message: "The sign-in on this browser does not cover an address that changes something when that address is typed, opened from a link elsewhere, or sent from another site. Open it from the box on /operator on this service, or send the token in the x-admin-token header." } : {}),
      });
      return;
    }
    if (url.pathname === "/healthz") {
      // always 200 (the host's health check reads it); a token that was sent and is not the operator's
      // is said, so a mistyped token is not mistaken for the operator's view having nothing in it
      const sentToken = Boolean(url.searchParams.get("token") || req.headers["x-admin-token"] || req.headers.authorization);
      if (sentToken && !operator && adminAuth.enabled && !OP_SESSION.queryToken && url.searchParams.get("token") && !req.headers["x-admin-token"] && !req.headers.authorization) {
        sendJson(res, 200, { ...publicHealthBody(), operator: false, note: "A token in the address is not read on this service (EVENT_X_ADMIN_QUERY_TOKEN is off). Sign in at /operator, or send it in the x-admin-token header. This is the public view." });
        return;
      }
      sendJson(res, 200, operator ? healthBody() : { ...publicHealthBody(), ...(sentToken ? { operator: false, note: adminAuth.enabled ? "The token sent was not accepted. This is the public view." : "Operator views are off on this service (no operator token is set). This is the public view." } : {}) });
      return;
    }
    if (url.pathname === MEMBER_CALLBACK_PATH) {
      // THE VENUE'S REDIRECT after the member allowed (or refused) the connection: keyless, since the
      // browser arrives from the venue; the one-time state the service issued is what is checked.
      // The code is exchanged server to server; the page says connected or not, nothing more.
      if (!memberSessions) {
        sendJson(res, 404, { ok: false, error: "not found" });
        return;
      }
      void memberSessions
        .finishConnect({ code: url.searchParams.get("code"), state: url.searchParams.get("state"), error: url.searchParams.get("error"), error_description: url.searchParams.get("error_description") })
        .then((r) => {
          if (r.member) memberPositionsCache.delete(r.member);
          if (r.member && isMemberAlias(r.member)) {
            // the hosted page's member: back to the page, which says connected (or why not) in place
            const origin = memberConnectOrigin.get(r.member) ?? "";
            memberConnectOrigin.delete(r.member);
            res.writeHead(302, { location: `${origin}${MEMBER_APP_PATH}` + (r.ok ? "?connected=1" : `?error=${encodeURIComponent(r.message)}`), "cache-control": "no-store" });
            res.end();
            return;
          }
          sendHtml(res, r.ok ? 200 : 400, memberCallbackHtml(r.ok, r.ok ? `Your ${VENUE_NAMES[MEMBER_VENUE]} account is connected. You can close this tab and go back to the game.` : r.message));
        })
        .catch((err: unknown) => sendHtml(res, 500, memberCallbackHtml(false, `Something failed on our side: ${String(err instanceof Error ? err.message : err)}`)));
      return;
    }
    if (url.pathname === `${MEMBER_APP_PATH}/privacy`) {
      sendHtml(res, 200, memberPrivacyHtml({ venueName: VENUE_NAMES[MEMBER_VENUE], recordUrl: RECORD_URL, appUrl: isMemberAppHost(req) ? "/" : MEMBER_APP_PATH, ...(MEMBER_APP_CONTACT ? { contact: MEMBER_APP_CONTACT } : {}), ...(MEMBER_ACCESS.on ? { accessDays: ACCESS_DAYS } : {}), buy: memberBuy.on, lastLeg: memberLastLegOn(), rules: memberRulesOn() }));
      return;
    }
    if (url.pathname === MEMBER_ACCESS_PATH) {
      // the access code's form (accessGate.ts); with no code set the path does not exist
      if (!MEMBER_ACCESS.on) {
        sendJson(res, 404, { ok: false, error: "not found" });
        return;
      }
      void handleAccessForm(req, res, memberAccessDeps(req)).catch((err: unknown) => {
        if (!res.headersSent) sendJson(res, 500, { ok: false, error: String(err instanceof Error ? err.message : err) });
        else res.end();
      });
      return;
    }
    if (url.pathname.startsWith(`${MEMBER_APP_PATH}/`) && url.pathname !== `${MEMBER_APP_PATH}/`) {
      // the page's own files: the marks, the home-screen icons and the manifest; nothing personal, cached long
      const file = MEMBER_APP_FILES[url.pathname.slice(MEMBER_APP_PATH.length + 1)];
      if (!file) {
        sendJson(res, 404, { ok: false, error: "not found" });
        return;
      }
      res.writeHead(200, { "content-type": file.type, "cache-control": "public, max-age=86400", "content-length": String(file.body.length) });
      res.end(file.body);
      return;
    }
    if (url.pathname === MEMBER_APP_PATH || url.pathname === `${MEMBER_APP_PATH}/`) {
      // THE HOSTED MEMBER PAGE: the session cookie is set here, once, and the page does the rest
      // against the routes below with it. No key is ever on the page. While an access code is set,
      // a browser that has not entered one gets the code's page here and no session cookie.
      if (MEMBER_ACCESS.on && !accessGranted(MEMBER_ACCESS, req.headers, Date.now())) {
        const shown = new URL(url.toString());
        if (askedPath === "/") shown.pathname = "/";
        answerAccessRequired(req, res, shown, memberAccessDeps(req), true);
        return;
      }
      const headers: Record<string, string> = { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex, nofollow" };
      if (memberSessions && !memberCookieValue(req)) headers["set-cookie"] = memberCookieHeader(randomBytes(32).toString("base64url"));
      res.writeHead(200, headers);
      res.end(memberAppHtml({ venueName: VENUE_NAMES[MEMBER_VENUE], configured: Boolean(memberSessions), recordUrl: RECORD_URL, ...(MEMBER_APP_VENUE_URL ? { venueUrl: MEMBER_APP_VENUE_URL } : {}), buy: memberBuy.on, demo: memberDemo, comboMaxLegs: memberComboMaxLegs, lastLeg: memberLastLegOn(), rules: memberRulesOn(), inPlay: memberInPlay }));
      return;
    }
    if (LOCK_PATHS.has(url.pathname)) {
      // No key configured: the routes do not exist. Wrong or missing key: 403, like the operator views.
      // A holder's key names the holder; the shared key and the operator act with no holder, and the
      // operator may act as one with ?holder= (a lock entered for a person by hand).
      const caller = lockCaller(LOCK_KEY, HOLDER_KEYS.holders, req.headers, url.searchParams.get("lock"));
      if (!operator && !caller) {
        // the hosted page's member: the cookie names them, and a POST must carry the page's own header
        const cookieHolder = memberCookieHolder(req);
        if (cookieHolder && (req.method === "GET" || req.headers["x-member-app"] === "1")) {
          // the page's session counts only on a browser that has come through the access code
          if (MEMBER_ACCESS.on && !accessGranted(MEMBER_ACCESS, req.headers, Date.now())) {
            answerAccessRequired(req, res, url, memberAccessDeps(req), false);
            return;
          }
          void handleLockRoutes(req, res, url, cookieHolder, false, true).catch((err: unknown) => sendJson(res, 500, { ok: false, error: String(err instanceof Error ? err.message : err) }));
          return;
        }
      }
      if (!LOCK_ROUTES_ON && !operator) {
        sendJson(res, 404, { ok: false, error: "not found" });
        return;
      }
      if (!operator && !caller) {
        sendJson(res, 403, { ok: false, error: "bad lock key" });
        return;
      }
      let holder: string | null = caller?.holder ?? null;
      if (operator && !caller) {
        const asked = holderParam(url);
        if (asked && !HOLDER_ALIAS_RE.test(asked)) {
          sendJson(res, 400, { ok: false, error: "bad_request", message: "holder must be an alias: 2-24 of a-z 0-9 _ -" });
          return;
        }
        holder = asked ?? null;
      }
      void handleLockRoutes(req, res, url, holder, operator).catch((err: unknown) => sendJson(res, 500, { ok: false, error: String(err instanceof Error ? err.message : err) }));
      return;
    }
    if (url.pathname === "/api/shadow/reset") {
      // FRESH START, ARCHIVE NOT DELETE: the ledger and the hedge receipts are renamed beside
      // themselves with a UTC stamp (still exportable, still append-only, now closed) and the next
      // scan opens a new book under the rules in force. Operator only; POST, or GET with confirm=reset.
      if (!(req.method === "POST" || (req.method === "GET" && url.searchParams.get("confirm") === "reset"))) {
        sendJson(res, 405, { ok: false, error: "method_not_allowed", message: "POST /api/shadow/reset with the operator token in the x-admin-token header, or GET with confirm=reset" });
        return;
      }
      const atIso = new Date().toISOString();
      if (existsSync(LEDGER_PATH)) fingerprintRestart(LEDGER_PATH, "the ledger was archived whole and a new one started", atIso, archivePathFor(LEDGER_PATH, atIso));
      const archived = [archiveLedgerFile(LEDGER_PATH, atIso), archiveLedgerFile(RECEIPTS_PATH, atIso), archiveLedgerFile(LASTLEG_PATH, atIso)]
        .filter((a) => a.archivedTo)
        .map((a) => ({ from: a.path, to: a.archivedTo }));
      if (scan) void scanTick();
      sendJson(res, 200, { ok: true, at: atIso, archived, message: "shadow ledger and hedge receipts archived; a fresh book opens with the next scan" });
      return;
    }
    if (url.pathname === "/api/shadow/fingerprints") {
      // THE DAILY FINGERPRINTS. Public for the record's ledger: every closed day as it was first
      // published, the open day's running one, the chains a reset ended. ?ledger=lock (&holder=)
      // is a lock ledger's list and ?recheck=1 hashes the file again from its first byte now;
      // both need the operator token.
      if (!FINGERPRINTS_ON) {
        sendJson(res, 404, { ok: false, error: "not found" });
        return;
      }
      const which = url.searchParams.get("ledger");
      if (which !== null && which !== "record" && which !== "lock") {
        sendJson(res, 400, { ok: false, error: "bad_request", message: "ledger is record (the default) or lock" });
        return;
      }
      const lockFile = which === "lock";
      if (lockFile && !operator) {
        sendJson(res, 403, { ok: false, error: adminAuth.enabled ? "bad admin token" : "operator views disabled: set EVENT_X_ADMIN_TOKEN" });
        return;
      }
      const fpHolder = lockFile ? (holderParam(url) ?? null) : null;
      if (fpHolder && !HOLDER_ALIAS_RE.test(fpHolder)) {
        sendJson(res, 400, { ok: false, error: "bad_request", message: "holder must be an alias: 2-24 of a-z 0-9 _ -" });
        return;
      }
      const path = lockFile ? lockLedgerPathFor(fpHolder) : LEDGER_PATH;
      if (lockFile && !lockLedgerPaths().includes(path)) {
        sendJson(res, 404, { ok: false, error: "no_ledger", message: `no lock ledger for ${fpHolder}` });
        return;
      }
      const status = fingerprintKeeperFor(path).sync({ full: operator && url.searchParams.get("recheck") === "1" });
      sendJson(res, 200, { ...fingerprintReport(status, { atIso: new Date().toISOString(), operator }), ledger: lockFile ? `lock${fpHolder ? `:${fpHolder}` : ""}` : "record" });
      return;
    }
    if (url.pathname === "/api/shadow/export/files") {
      // Every file the service keeps, by name, with where it is on the disk: what a backup copies
      // and what a restore puts back. Also what is listed and not copied, and why.
      const list = keptFilesList();
      res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      res.end(
        JSON.stringify(
          {
            ok: true,
            at: new Date().toISOString(),
            note: "Each name under files is exported byte for byte at /api/shadow/export?file=<name>. A restore puts the file back at its path.",
            ...list,
          },
          null,
          2,
        ),
      );
      return;
    }
    if (url.pathname === "/api/shadow/export" && url.searchParams.has("file")) {
      // One of the kept files by its name on the list. The name is looked up; it is never a path.
      const list = keptFilesList();
      const asked = url.searchParams.get("file");
      const file = keptFileByName(list, asked);
      if (!file) {
        const held = list.notCopied.find((f) => f.name === asked);
        sendJson(res, held ? 403 : 404, held ? { ok: false, error: "not_exported", message: `${held.name} is listed and never exported: ${held.why}.` } : { ok: false, error: "not_found", message: "No kept file by that name. GET /api/shadow/export/files lists them." });
        return;
      }
      streamFileAsItStands(res, file.path, file.name, file.format === "json" ? "application/json; charset=utf-8" : file.format === "jsonl" ? "application/x-ndjson; charset=utf-8" : "application/octet-stream");
      return;
    }
    if (url.pathname === "/api/shadow/export") {
      // The raw append-only ledger, byte for byte: the artifact to mirror off-box. ?ledger=lock for the
      // shared lock ledger, &holder=<alias> for one holder's. Every other kept file: ?file=<name>,
      // from the list at /api/shadow/export/files.
      const lockFile = url.searchParams.get("ledger") === "lock";
      const exportHolder = lockFile ? (holderParam(url) ?? null) : null;
      if (exportHolder && !HOLDER_ALIAS_RE.test(exportHolder)) {
        sendJson(res, 400, { ok: false, error: "bad_request", message: "holder must be an alias: 2-24 of a-z 0-9 _ -" });
        return;
      }
      const path = lockFile ? lockLedgerPathFor(exportHolder) : LEDGER_PATH;
      streamFileAsItStands(res, path, `event-shadow-${lockFile ? `lock-${exportHolder ? `${exportHolder}-` : ""}` : ""}ledger-${new Date().toISOString().slice(0, 10)}.jsonl`, "application/x-ndjson; charset=utf-8");
      return;
    }
    if (url.pathname === "/api/shadow/positions.csv") {
      // Spreadsheet form: one row per position, every leg in integer cents.
      // Public rows carry what was quoted and what settled; the operator's
      // ?scope=full adds the recorded fee rule and every counterfactual.
      const full = operator && url.searchParams.get("scope") === "full";
      const csv = positionsCsv(allPositions(), full ? "full" : "public");
      res.writeHead(200, {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="event-shadow-positions${full ? "-full" : ""}-${new Date().toISOString().slice(0, 10)}.csv"`,
        "cache-control": "no-store",
      });
      res.end(csv);
      return;
    }
    if (url.pathname === "/api/shadow") {
      const { atIso, positions } = pageData();
      const { settled, open, closed } = splitPositions(positions);
      sendJson(res, 200, {
        ok: true,
        at: atIso,
        summary: publicSummary(summarizeShadow(positions)),
        refusals: refusalSummary(positions),
        settled: settled.map(publicPosition),
        open: open.map(publicPosition),
        closed: closed.map(publicPosition),
      });
      return;
    }
    if (url.pathname === "/api/shadow/netting") {
      // Netting measured on the replayed ledger: the two sides of one game matched on paper,
      // the saving derived, the pair identity written out per winner. Operator only; the record
      // hedges leg for leg and the public page does not mention netting.
      const { atIso, positions } = pageData();
      sendJson(res, 200, { ok: true, at: atIso, ...measureNetting(positions) });
      return;
    }
    if (url.pathname === "/api/shadow/report") {
      // The rule comparison alone: what every proposed rule would have done on the same positions.
      const { atIso, positions } = pageData();
      const summary = summarizeShadow(positions);
      sendJson(res, 200, {
        ok: true,
        at: atIso,
        period: { recordedSince: summary.counterfactuals.recordedSince, renderedAt: atIso },
        rules: { tiers: TIER_RULES, feeRules: FEE_RULE_TEXT },
        counterfactuals: summary.counterfactuals,
      });
      return;
    }
    if (url.pathname === "/api/shadow/lastleg") {
      // The last-leg shadow: every ticket with its legs, moments and outcome, plus the summary.
      const tickets = loadLastLegTickets(LASTLEG_PATH);
      sendJson(res, 200, {
        ok: true,
        at: new Date().toISOString(),
        config: lastLegCfg,
        lastTickAt: lastLastLegAt,
        lastError: lastLastLegError,
        lastReport: lastLastLegReport,
        summary: summarizeLastLeg(tickets),
        tickets: tickets.sort((a, b) => b.at.localeCompare(a.at)),
      });
      return;
    }
    if (url.pathname === "/api/shadow/scoreboard" || url.pathname === "/api/shadow/scoreboard.csv" || url.pathname === "/scoreboard") {
      // PUBLIC, INDUSTRY SHAPE: the venue scoreboard by week (venueScoreboard.ts), computed from
      // the record on each request so it moves as the record does. The public view letters the
      // venues (Venue A, B, ...) and leaves the fee schedules out, as every public page keeps the
      // venues' names to itself; the operator, and a service set to name them
      // (EVENT_X_NAME_HEDGE_VENUES=1), gets the names. Page, JSON and CSV alike. Nothing of the
      // writer's book is in it. ?weeks=N (1..26, default 8). CORS open: the record is public.
      // /scoreboard is the same table as a page, with the JSON and CSV links at the top.
      const weeksRaw = Number(url.searchParams.get("weeks") ?? "8");
      const weeks = Number.isFinite(weeksRaw) ? Math.min(26, Math.max(1, Math.floor(weeksRaw))) : 8;
      const positions = allPositions();
      const namedSb = venueScoreboard({ positions, refusals: loadRefusals(REFUSALS_PATH), tickets: loadLastLegTickets(LASTLEG_PATH), weeks });
      const sb = SLATE_NAMES_HEDGE_VENUES || operator ? namedSb : letterScoreboardVenues(namedSb);
      // the operator's named view is theirs alone: never cached where the public one would be served from
      const headers: Record<string, string> = operator && !SLATE_NAMES_HEDGE_VENUES ? { "cache-control": "private, no-store" } : { "cache-control": "public, max-age=300", "access-control-allow-origin": "*" };
      if (url.pathname === "/scoreboard") {
        res.writeHead(200, { ...headers, "content-type": "text/html; charset=utf-8" });
        res.end(renderScoreboardHtml({ scoreboard: sb, weeks, operatorView: operator && !SLATE_NAMES_HEDGE_VENUES }));
        return;
      }
      if (url.pathname.endsWith(".csv")) {
        res.writeHead(200, { ...headers, "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="venue-scoreboard-${sb.at.slice(0, 10)}.csv"` });
        res.end(venueScoreboardCsv(sb));
        return;
      }
      res.writeHead(200, { ...headers, "content-type": "application/json; charset=utf-8" });
      res.end(JSON.stringify(sb));
      return;
    }
    if (url.pathname === "/api/shadow/parlays") {
      // PUBLIC, RETAIL SHAPE: the tickets as a bettor's app would list them (picks, state, the
      // lock's two endings and credit, what settled paid) plus the lock-sell-hold summary. No
      // hedge legs, take or token ids: those stay on /api/shadow/lastleg behind the operator token.
      // The demo's Parlays tab reads this. CORS is open because the body is public already.
      const tickets = loadLastLegTickets(LASTLEG_PATH);
      // where a lock's other side goes is named to the operator, and to everyone only with venue naming on
      const named = SLATE_NAMES_HEDGE_VENUES || operator;
      res.writeHead(200, {
        "content-type": "application/json; charset=utf-8",
        "cache-control": operator ? "no-store" : "public, max-age=60",
        "access-control-allow-origin": "*",
      });
      const parlays = retailParlays(tickets, summarizeLastLeg(tickets), lockVersusSell(tickets));
      res.end(
        JSON.stringify({
          ok: true,
          at: new Date().toISOString(),
          enabled: lastLegCfg.enabled,
          stakeCents: lastLegCfg.stakeCents,
          pricedEveryMinutes: Math.round(lastLegCfg.tickMs / 60_000),
          ...parlays,
          tickets: named ? parlays.tickets : withoutLockVenues(parlays.tickets),
        }),
      );
      return;
    }
    if (url.pathname === "/api/shadow/realized") {
      // THE REALIZED BOOK: our own real fills replayed from the ledgers, and the kept daily checks.
      // ?day=YYYY-MM-DD (UTC) also checks that day against the venues now: read only, not kept.
      const day = (url.searchParams.get("day") ?? "").trim();
      const today = new Date().toISOString().slice(0, 10);
      if (day && (!isUtcDay(day) || day > today)) {
        sendJson(res, 400, { ok: false, error: "bad_request", message: "day is a UTC day that has begun, as YYYY-MM-DD" });
        return;
      }
      const book = realizedBook();
      const runs = latestRunPerDay(loadReconRuns(RECON_PATH));
      const body = {
        ok: true,
        at: new Date().toISOString(),
        rule: book.rule,
        book,
        public: publicRealSummary(book),
        dailyCheck: reconHealth(),
        // the kept checks, the line that stands for each day, newest first
        days: runs.slice(0, 62).map(reconRunView),
      };
      if (!day) {
        sendJson(res, 200, body);
        return;
      }
      void checkDay(day)
        .then((recon) =>
          sendJson(res, 200, {
            ...body,
            check: {
              ...recon,
              verdict: VERDICT_WORDS[recon.verdict],
              venues: recon.venues.map((v) => ({ ...v, verdict: VERDICT_WORDS[v.verdict] })),
              kept: false,
              // a day still running is checked as far as it has gone
              dayEnded: day < today,
              readers: fillReaders.view,
              keptRun: runs.find((r) => r.day === day) ?? null,
            },
          }),
        )
        .catch((err: unknown) => sendJson(res, 500, { ok: false, error: String(err instanceof Error ? err.message : err) }));
      return;
    }
    if (url.pathname === "/api/shadow/realized/check") {
      // The operator's own check of a day that has ended, kept like the timer's: one line appended,
      // the alert when a venue differs. For a day the timer missed, or one a venue could not be read on.
      if (req.method !== "POST") {
        sendJson(res, 405, { ok: false, error: "method_not_allowed", message: "POST /api/shadow/realized/check?day=YYYY-MM-DD with the operator token" });
        return;
      }
      const day = (url.searchParams.get("day") ?? "").trim();
      if (!isUtcDay(day) || day >= new Date().toISOString().slice(0, 10)) {
        sendJson(res, 400, { ok: false, error: "bad_request", message: "day is a UTC day that has ended, as YYYY-MM-DD" });
        return;
      }
      if (reconRunning) {
        sendJson(res, 409, { ok: false, error: "check_running", message: "a check is running; ask again when it has ended" });
        return;
      }
      reconRunning = true;
      void keepDayCheck(day, "operator")
        .then((record) => sendJson(res, 200, { ok: true, kept: lastReconError === null, path: RECON_PATH, run: { ...record, verdict: VERDICT_WORDS[record.verdict], venues: record.venues.map((v) => ({ ...v, verdict: VERDICT_WORDS[v.verdict] })) } }))
        .catch((err: unknown) => sendJson(res, 500, { ok: false, error: String(err instanceof Error ? err.message : err) }))
        .finally(() => {
          reconRunning = false;
        });
      return;
    }
    if (url.pathname === "/api/shadow/realized.csv") {
      // THE ACCOUNTING EXPORT: one row per venue per UTC month of real fills; ?month=YYYY-MM for one month.
      const month = (url.searchParams.get("month") ?? "").trim();
      if (month && !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
        sendJson(res, 400, { ok: false, error: "bad_request", message: "month is a UTC month, as YYYY-MM" });
        return;
      }
      res.writeHead(200, {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="event-realized-${month || "all-months"}.csv"`,
        "cache-control": "no-store",
      });
      res.end(realizedMonthlyCsv(realizedBook(), month || undefined));
      return;
    }
    if (url.pathname === "/api/shadow/lastleg.csv") {
      const csv = lastLegCsv(loadLastLegTickets(LASTLEG_PATH));
      res.writeHead(200, {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="event-shadow-lastleg-${new Date().toISOString().slice(0, 10)}.csv"`,
        "cache-control": "no-store",
      });
      res.end(csv);
      return;
    }
    if (url.pathname === "/api/shadow/hedges") {
      // The hedge trail: how each hedge leg was filled, and what the RFQ path did or would have done.
      const receipts = loadHedgeReceipts(RECEIPTS_PATH);
      const limit = Math.min(200, Math.max(1, Number(url.searchParams.get("limit") || 50)));
      sendJson(res, 200, {
        ok: true,
        at: new Date().toISOString(),
        strategy: hedgeChoice.strategy,
        rfqVenues: hedgeChoice.rfqVenues,
        polymarketBuilderCode: hedgeChoice.polymarketBuilderCode,
        live: hedgeChoice.live,
        notes: hedgeChoice.notes,
        summary: summarizeHedgeReceipts(receipts),
        recent: receipts.slice(-limit).reverse(),
      });
      return;
    }
    if (url.pathname === "/api/shadow/polymarket-us/preflight") {
      // After the key is added in the dashboard: is it set and well formed, did the venue accept
      // it on an account read, what cash is there. Reads only; this service sends no order there.
      const note = polyUs.note;
      void polyUsPreflight(polyUs.client, polyUs.stream)
        .then((check) => {
          const feed =
            check.books === "stream"
              ? "Books come off the live stream."
              : check.stream?.state === "refused"
                ? "The live stream refused the key, so books are the venue's public copy, up to 30 seconds old."
                : check.stream
                  ? "The live stream is not up yet (it opens on the first game priced), so books are the venue's public copy, up to 30 seconds old, until it is."
                  : "Books are the venue's public copy, up to 30 seconds old.";
          sendJson(res, 200, {
            ok: true,
            at: new Date().toISOString(),
            ...check,
            ...(note ? { note } : {}),
            say: !check.reading
              ? "Not read. Add POLYMARKET_US_KEY_ID and POLYMARKET_US_SECRET_KEY to this service's environment, then redeploy."
              : !check.keySet
                ? `${feed} Add POLYMARKET_US_KEY_ID and POLYMARKET_US_SECRET_KEY for the live stream and the account.`
                : check.keyAccepted
                  ? `The key is accepted and the account is read. ${feed} No order is sent to this venue from here.`
                  : check.keyAccepted === false
                    ? "The venue refused the key. Check that the key id and the secret are the pair shown together in its developer portal."
                    : `The key is set but the account could not be read just now. ${feed}`,
          });
        })
        .catch(() => sendJson(res, 500, { ok: false, error: "preflight_failed" }));
      return;
    }
    if (url.pathname === "/api/shadow/hedges/preflight") {
      // Before a live order: do the credentials sign, does the venue answer, what cash is there,
      // and what would the rails do with a sample ticker (?ticker=). Reads only; nothing is placed.
      // With ?ticker= the game is also priced on Kalshi's own No side at ?contracts= (default 20):
      // an armed ticker hedges there, and that route is offered on fewer games than the board's
      // cheaper-route rule, so this says whether the tap would be offered at all. ?scan=1 prices
      // every game in the window on that route and lists the ones offered (reads only, ~10s).
      const ticker = (url.searchParams.get("ticker") ?? "").trim().toUpperCase();
      const contractsParam = Number(url.searchParams.get("contracts") ?? 20);
      const contracts = Number.isInteger(contractsParam) && contractsParam >= 1 && contractsParam <= 10_000 ? contractsParam : 20;
      const live = hedgeChoice.live;
      const sentToday = sentUnitsMilliOn(loadHedgeReceipts(RECEIPTS_PATH), new Date().toISOString().slice(0, 10)) / 1000;
      // the balance behind the sending client: our own Kalshi key, or the pod's Kalshi cash through the aggregator
      const venueCheck: Promise<{ ok: boolean; via?: string; balanceCents?: number; podId?: string; canTrade?: boolean; error?: string }> = hedgeChoice.aggregatorOrders
        ? Promise.all([hedgeChoice.aggregatorOrders.whoami(), hedgeChoice.aggregatorOrders.availableCents()])
            .then(([who, balanceCents]) => ({ ok: who.capabilities.includes("trade"), via: "aggregator", balanceCents, podId: who.podId, canTrade: who.capabilities.includes("trade"), ...(who.capabilities.includes("trade") ? {} : { error: `the key's capabilities are [${who.capabilities.join(", ")}]; it cannot trade` }) }))
            .catch((err: unknown) => ({ ok: false, via: "aggregator", error: String(err instanceof Error ? err.message : err) }))
        : hedgeChoice.kalshiOrders
          ? hedgeChoice.kalshiOrders
              .balanceCents()
              .then((balanceCents) => ({ ok: true, via: "direct", balanceCents }))
              .catch((err: unknown) => ({ ok: false, via: "direct", error: String(err instanceof Error ? err.message : err) }))
          : Promise.resolve({ ok: false, error: live ? (live.via === "aggregator" ? "no aggregator TRADE key in the service env" : "no Kalshi credentials in the service env") : "not in live mode" });
      // the third live venue's cash: the Novig subaccount the service's own trading key reaches
      const novigCheck: Promise<{ ok: boolean; keyId?: string; balanceCents?: number; error?: string } | null> = hedgeChoice.novigOrders
        ? hedgeChoice.novigOrders
            .availableCents()
            .then((balanceCents) => ({ ok: true, keyId: `…${hedgeChoice.novigOrders!.keyId.slice(-4)}`, balanceCents }))
            .catch((err: unknown) => ({ ok: false, keyId: `…${hedgeChoice.novigOrders!.keyId.slice(-4)}`, error: String(err instanceof Error ? err.message : err) }))
        : Promise.resolve(live ? (HEDGE_VENUES.routes.includes("novig") ? { ok: false, error: "no NOVIG_TRADE_KEY_ID / NOVIG_TRADE_PRIVATE_KEY_PEM in the service env" } : null) : null);
      const held = new Set(allLocks().filter((l) => l.p.status !== "closed").map((l) => l.p.ticker));
      const kalshiRouteQuote = async (t: string) => {
        if (!quoteOneFn) return { offered: false as const, code: "engine_not_ready", detail: "the scanner is still loading" };
        const q = await quoteOneFn({ ticker: t, contracts, route: "kalshi_self" });
        if (!q.ok) return { offered: false as const, code: q.code, detail: q.detail };
        const r = q.result;
        if (!r.quote.ok) return { offered: false as const, code: r.quote.code, detail: r.quote.detail, sideName: r.sideName, markCents: r.markCents };
        return {
          offered: true as const,
          sideName: r.sideName,
          eventTitle: r.eventTitle,
          eventTimeIso: r.eventTimeIso,
          markCents: r.markCents,
          tier: r.quote.tier,
          tiers: Object.keys(r.quote.tiers),
          floorCents: r.quote.floorCents,
          capCents: r.quote.capCents,
          creditCents: r.quote.creditCents,
          evCostBps: r.evBps,
          hedgeUnitsMilli: r.quote.hedge.venue === "kalshi" ? r.quote.hedge.contractsMilli : r.quote.hedge.sharesMilli,
          hedgeCostCents: r.quote.hedge.costCents,
        };
      };
      const tickerCheck = ticker ? kalshiRouteQuote(ticker).catch((err: unknown) => ({ offered: false as const, code: "quote_failed", detail: String(err instanceof Error ? err.message : err) })) : Promise.resolve(null);
      const scanCheck =
        url.searchParams.get("scan") && quoteOneFn && listGameMarketsFn
          ? (async () => {
              const offered: Array<Record<string, unknown>> = [];
              const refused: Record<string, number> = {};
              const markets = await listGameMarketsFn!();
              for (const m of markets) {
                if (held.has(m.ticker)) continue;
                const r = await kalshiRouteQuote(m.ticker).catch(() => ({ offered: false as const, code: "quote_failed" }));
                if (r.offered) offered.push({ ticker: m.ticker, league: m.league, dateIso: m.dateIso, armed: tickerIsArmed(m.ticker), ...r });
                else refused[r.code] = (refused[r.code] ?? 0) + 1;
              }
              return { contracts, checked: markets.length, offered, refused };
            })()
          : Promise.resolve(null);
      void Promise.all([venueCheck, tickerCheck, scanCheck, novigCheck]).then(([venue, routeQuote, scan, novig]) =>
        sendJson(res, 200, {
          ok: true,
          at: new Date().toISOString(),
          strategy: hedgeChoice.strategy,
          live,
          sentTodayContracts: sentToday,
          venue,
          ...(novig ? { novig } : {}),
          ticker: ticker
            ? {
                ticker,
                allowlisted: tickerIsArmed(ticker),
                onRecord: held.has(ticker),
                wouldSend: Boolean(live && !live.dryRun && !live.killSwitch && tickerIsArmed(ticker) && venue.ok),
                contracts,
                kalshiRoute: routeQuote,
              }
            : null,
          ...(scan ? { scan } : {}),
          notes: hedgeChoice.notes,
        }),
      );
      return;
    }
    if (url.pathname === "/api/shadow/hedges/resend") {
      void handleHedgeResend(req, res, url).catch((err: unknown) => sendJson(res, 500, { ok: false, error: String(err instanceof Error ? err.message : err) }));
      return;
    }
    if (url.pathname === "/api/shadow/hedges/pod") {
      void handlePod(res, url).catch((err: unknown) => sendJson(res, 500, { ok: false, error: String(err instanceof Error ? err.message : err) }));
      return;
    }
    if (url.pathname.startsWith("/api/shadow/kalshi/")) {
      void handleKalshiAccount(req, res, url).catch((err: unknown) => sendJson(res, 500, { ok: false, error: String(err instanceof Error ? err.message : err) }));
      return;
    }
    if (url.pathname === "/api/shadow/lock/reset") {
      handleLockReset(req, res, url);
      return;
    }
    if (url.pathname === "/api/shadow/lock/pending") {
      // The pending trail (hedgeFirst.ts): every real-money lock attempt and how it ended; what is
      // still open; what was bought, or may have been, with no lock behind it.
      const records = loadPending(PENDING_PATH);
      const limit = Math.min(200, Math.max(1, Number(url.searchParams.get("limit") || 50)));
      sendJson(res, 200, { ok: true, at: new Date().toISOString(), path: PENDING_PATH, ...summarizePending(records), recent: records.slice(-limit).reverse() });
      return;
    }
    if (url.pathname === "/api/shadow/lock/pending/clear") {
      // The operator's word that an open or stray line was looked at on the venue and dealt with.
      // Appends one line; removes nothing. POST ?id=<the line's id>&note=<what was done>.
      if (req.method !== "POST") {
        sendJson(res, 405, { ok: false, error: "method_not_allowed", message: "POST /api/shadow/lock/pending/clear?id=...&note=... with the operator token" });
        return;
      }
      const id = (url.searchParams.get("id") ?? "").trim();
      const note = (url.searchParams.get("note") ?? "").trim().slice(0, 300);
      if (!id || !note) {
        sendJson(res, 400, { ok: false, error: "bad_request", message: "id names the line; note says what was done on the venue" });
        return;
      }
      if (!clearable(loadPending(PENDING_PATH), id)) {
        sendJson(res, 404, { ok: false, error: "not_found", message: "no open or stray line has that id" });
        return;
      }
      if (!appendPendingOrAlert({ type: "cleared", id, at: new Date().toISOString(), note })) {
        sendJson(res, 500, { ok: false, error: "ledger_write_failed" });
        return;
      }
      sendJson(res, 200, { ok: true, id, ...summarizePending(loadPending(PENDING_PATH)) });
      return;
    }
    if (url.pathname === "/api/shadow/cash/in-full") {
      handleCashInFull(req, res);
      return;
    }
    if (url.pathname === "/api/shadow/cash") {
      void handleCash(req, res).catch((err: unknown) => sendJson(res, 500, { ok: false, error: String(err instanceof Error ? err.message : err) }));
      return;
    }
    if (url.pathname === "/holders") {
      // HOLDERS, NAMED: the page a pay run reads. Operator only; aliases never appear in public.
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      res.end(renderHoldersHtml({ ...holdersSummary(), ...(FINGERPRINTS_ON ? { fingerprints: lockFingerprints() } : {}) }));
      return;
    }
    if (url.pathname === "/api/shadow/holders") {
      sendJson(res, 200, holdersSummary());
      return;
    }
    if (url.pathname === "/api/shadow/usage" || url.pathname === "/usage") {
      // USAGE OF THE HOSTED PAGE: people, orders and locks, from the records already kept.
      // ?from=YYYY-MM-DD counts from that US Eastern day; ?exclude=m-...,m-... leaves our own
      // accounts out. Operator only: it lists the page's aliases.
      const rawFrom = url.searchParams.get("from") ?? "";
      const rawExclude = url.searchParams.get("exclude") ?? "";
      const fromDay = parseUsageDay(rawFrom);
      if (rawFrom.trim() && !fromDay) {
        sendJson(res, 400, { ok: false, code: "bad_from", message: "from is a day, written YYYY-MM-DD" });
        return;
      }
      const exclude = parseUsageExclude(rawExclude);
      const usage = usageSummary(fromDay, exclude);
      const access = memberAccessTally.summary();
      const gate = memberSessions
        ? { on: access.gate === "on", entered: Object.entries(access.entered).map(([name, v]) => ({ name, times: v.times, lastAt: v.lastAt })), refused: access.refused, sinceIso: new Date(BOOT_MS).toISOString() }
        : null;
      if (url.pathname === "/api/shadow/usage") {
        sendJson(res, 200, { ok: true, venue: MEMBER_VENUE, demo: memberDemo, ...usage, access: gate });
        return;
      }
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      res.end(renderUsageHtml({ usage, venueName: VENUE_NAMES[MEMBER_VENUE], demo: memberDemo, gate, query: { from: fromDay ?? "", exclude: exclude.join(", ") } }));
      return;
    }
    if (url.pathname === "/api/shadow/pilot-check" || url.pathname === "/pilot-check") {
      // THE PILOT SWITCH CHECK: what must be true before an outside holder, each answered yes, no
      // or cannot be checked from here. Operator only. A read: it changes nothing and gates nothing.
      const report = pilotReport();
      if (url.pathname === "/api/shadow/pilot-check") {
        sendJson(res, 200, { ok: true, at: new Date().toISOString(), ...report });
        return;
      }
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      res.end(renderPilotCheckHtml({ report, at: new Date().toISOString() }));
      return;
    }
    if (url.pathname === "/api/shadow/capital" || url.pathname === "/capital") {
      // THE CAPITAL MODEL (capitalModel.ts): what each settlement shape ties up of our own money,
      // read off the simulated record's lines and times. Operator only: it names hedge routes.
      const model = capitalModel(loadShadowPositions(LEDGER_PATH));
      if (url.pathname === "/api/shadow/capital") {
        sendJson(res, 200, { ok: true, simulated: true, ...model });
        return;
      }
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      res.end(renderCapitalHtml({ model }));
      return;
    }
    if (url.pathname === "/api/shadow/member/buys") {
      // THE ORDERS THE HOSTED PAGE ORIGINATED (memberBuy.ts): every filled buy from the Games tab,
      // summed, by day and by league, and the lines themselves, newest first. Operator only.
      const records = loadMemberBuys(MEMBER_BUYS_PATH);
      sendJson(res, 200, {
        ok: true,
        at: new Date().toISOString(),
        on: memberBuy.on,
        maxOrderUsd: memberBuy.maxOrderCents / 100,
        ...(memberBuy.notes.length ? { notes: memberBuy.notes } : {}),
        file: { path: MEMBER_BUYS_PATH, ...ledgerStats(MEMBER_BUYS_PATH) },
        totals: memberBuyTotals(records),
        records: records.slice().reverse().slice(0, 500),
      });
      return;
    }
    if (url.pathname === "/api/shadow/member/raw") {
      // THE OPERATOR'S RAW READ of one member's venue account, as the wire gives it: the positions list
      // unfiltered, the markets for their ids, which ids the markets endpoint did not return, a few
      // probes of paths the docs do not settle (where a combination might live), and the listing
      // endpoint's books. For fitting the reader to the real venue; no token is ever in the body.
      if (!memberSessions) {
        sendJson(res, 404, { ok: false, error: "member_app_off" });
        return;
      }
      const members = memberSessions.summary();
      const member = url.searchParams.get("holder") ?? url.searchParams.get("member") ?? (members.length === 1 ? members[0].member : null);
      if (!member || !members.some((m) => m.member === member)) {
        sendJson(res, 400, { ok: false, error: "member", message: "name a connected member with ?holder=<alias>", members: members.map((m) => m.member) });
        return;
      }
      void (async () => {
        const client = memberSessions!.client(member);
        const raw = await client.positionsRaw();
        const list = (raw as { positions?: Array<Record<string, unknown>> } | null)?.positions ?? [];
        const ids = [...new Set(list.map((p) => p?.market_id).filter((id): id is string => typeof id === "string"))];
        let markets: RawOutcomeMarket[] = [];
        let marketsError: string | null = null;
        try {
          markets = await client.markets(ids);
        } catch (err) {
          marketsError = String(err instanceof Error ? err.message : err);
        }
        const have = new Set(markets.map((m) => m.market_id));
        const probes: Record<string, { status: number; body: unknown }> = {};
        for (const path of ["/api/v1/combos", "/api/v1/account/combos", "/api/v1/positions?include=combos", "/api/v1/markets?types=combo&limit=5", "/api/v1/orders?status=filled&limit=5"]) probes[path] = await client.probe(path);
        sendJson(res, 200, {
          ok: true,
          at: new Date().toISOString(),
          member,
          positions: { count: list.length, dropped: list.filter((p) => !(typeof p?.market_id === "string" && (typeof p?.position === "string" || typeof p?.position === "number"))), raw },
          markets: { asked: ids.length, returned: markets.length, missing: ids.filter((id) => !have.has(id)), ...(marketsError ? { error: marketsError } : {}), raw: markets },
          probes,
          ...(memberCatalogSample.size ? { catalogue: Object.fromEntries(memberCatalogSample) } : {}),
        });
      })().catch((err: unknown) => sendJson(res, 502, { ok: false, error: "venue_read_failed", message: String(err instanceof Error ? err.message : err) }));
      return;
    }
    if (url.pathname === "/api/shadow/ext-telemetry/summary") {
      // what the extension drew on each venue lately, and the switches it is being served
      sendJson(res, 200, { ok: true, ext: extConfig(), ...extTelemetry.summary() });
      return;
    }
    if (url.pathname === "/api/shadow/venues.csv") {
      // every venue read of every game in the window, flat, with the listing ids (shadowVenues.ts, venueBreakdownCsv)
      const daysRaw = Number(url.searchParams.get("days"));
      const windowDays = Number.isFinite(daysRaw) && daysRaw > 0 ? Math.min(daysRaw, 365) : 7;
      const { atIso, positions } = pageData();
      const breakdown = venueBreakdown(positions, new Date(atIso), { windowDays, maxRows: 10_000 });
      res.writeHead(200, { "content-type": "text/csv; charset=utf-8", "cache-control": "no-store", "content-disposition": `attachment; filename="venues-${atIso.slice(0, 10)}.csv"` });
      res.end(venueBreakdownCsv(breakdown));
      return;
    }
    if (url.pathname === "/api/shadow/venues/catalog") {
      // what a reference venue lists for one league, as its catalog answers: the diagnostic behind "not listed"
      const league = (url.searchParams.get("league") ?? "nba").toLowerCase().replace(/[^a-z0-9]/g, "");
      if (!league) {
        sendJson(res, 400, { ok: false, error: "league required (nba, nfl, mlb)" });
        return;
      }
      if (!referenceCatalogFn) {
        sendJson(res, 503, { ok: false, error: "engine not loaded yet" });
        return;
      }
      void referenceCatalogFn(league).then(
        (probe) => sendJson(res, 200, { ok: true, at: new Date().toISOString(), ...probe }),
        (err: unknown) => sendJson(res, 500, { ok: false, error: String(err instanceof Error ? err.message : err) }),
      );
      return;
    }
    if (url.pathname === "/venues" || url.pathname === "/api/shadow/venues") {
      // VENUES, NAMED: every game priced on every venue read, from the ledger's counterfactuals.
      // Operator only (OPERATOR_PATHS); the public record never carries a venue's name.
      const daysRaw = Number(url.searchParams.get("days"));
      const windowDays = Number.isFinite(daysRaw) && daysRaw > 0 ? Math.min(daysRaw, 365) : 7;
      const { atIso, positions } = pageData();
      const breakdown = venueBreakdown(positions, new Date(atIso), { windowDays });
      const pricingSource = pricingSourceStatusFn ? pricingSourceStatusFn() : { aggregator: { configured: false as const }, notes: ["engine not loaded yet"] };
      const heldBooks = heldBooksConn ? heldBooksConn.status() : null;
      if (url.pathname === "/api/shadow/venues") {
        sendJson(res, 200, { ok: true, windowDays, pricingSource, heldBooks, ...breakdown });
        return;
      }
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      res.end(renderVenuesHtml({ breakdown, pricingSource, heldBooks, windowDays }));
      return;
    }
    if (url.pathname === "/report") {
      const { atIso, positions } = pageData();
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      res.end(
        renderShadowReportHtml({
          atIso,
          summary: summarizeShadow(positions),
          lastLeg: { summary: summarizeLastLeg(loadLastLegTickets(LASTLEG_PATH)), enabled: lastLegCfg.enabled, stakeCents: lastLegCfg.stakeCents },
          netting: measureNetting(positions),
        }),
      );
      return;
    }
    const slateMatch = /^\/slate\/([a-z0-9-]+?)(\.csv)?$/.exec(url.pathname);
    if (slateMatch) {
      // A prospect's name renders only on a link the operator sent: share key or operator token,
      // and only for a configured slate. Anything else is the same 404 as an unknown path.
      const slate = findVenueSlate(venueSlates, slateMatch[1]);
      const keyed = slate !== null && slateAccessOk(SLATE_KEY, slate.slug, url.searchParams.get("k"));
      if (!slate || !(keyed || operator)) {
        sendJson(res, 404, { ok: false, error: "not found" });
        return;
      }
      const { atIso, positions } = pageData();
      const onSlate = slatePositions(slate, positions);
      // the operator's own view carries no key on its links: the sign-in is asked for instead
      const keyQuery = keyed ? `?k=${encodeURIComponent(url.searchParams.get("k") as string)}` : "?as=operator";
      if (slateMatch[2]) {
        res.writeHead(200, {
          "content-type": "text/csv; charset=utf-8",
          "content-disposition": `attachment; filename="${slate.slug}-slate-${new Date().toISOString().slice(0, 10)}.csv"`,
          "cache-control": "no-store",
        });
        res.end(positionsCsv(onSlate, "public"));
        return;
      }
      const summary = summarizeShadow(onSlate);
      const { settled, open } = splitPositions(onSlate);
      const tickets = loadLastLegTickets(LASTLEG_PATH);
      // the venues this slate's record used, then the ones offered tonight (EVENT_HEDGE_VENUES); a
      // venue that is neither is not on the page. A share link carries how many, never which
      // (SLATE_NAMES_HEDGE_VENUES); the operator's own token reads the names.
      const used = Object.keys(summary.routeSplit).map((r) => HEDGE_VENUE_NAMES[r]).filter(Boolean);
      const hedgeVenues = [...new Set([...used, ...HEDGE_VENUES.routes.map((r) => HEDGE_VENUE_NAMES[r]).filter(Boolean)])];
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex, nofollow" });
      res.end(
        renderSlateHtml({
          atIso,
          slate,
          leaguesOnRecord: slateLeaguesOnRecord(slate, positions),
          summary,
          settled,
          open,
          lockVsSell: lockVersusSell(tickets),
          lastLeg: summarizeLastLeg(tickets),
          lastLegStakeCents: lastLegCfg.stakeCents,
          hedgeVenues,
          nameHedgeVenues: SLATE_NAMES_HEDGE_VENUES || (operator && !keyed),
          // the slate's own link key rides along, so a host that is itself a venue sees its own book named in the demo's Venue view
          demoUrl: `${DEMO_URL}/?brand=${encodeURIComponent(slate.name)}${slateLinkKey(SLATE_KEY, slate.slug) ? `&k=${slateLinkKey(SLATE_KEY, slate.slug)}` : ""}`,
          csvHref: `/slate/${slate.slug}.csv${keyQuery}`,
          recordUrl: RECORD_URL,
        }),
      );
      return;
    }
    if (url.pathname === "/" || url.pathname === "/index.html") {
      const { atIso, positions } = pageData();
      const { settled, open, closed } = splitPositions(positions);
      const tickets = lastLegCfg.enabled ? loadLastLegTickets(LASTLEG_PATH) : null;
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      res.end(
        renderShadowHtml({
          atIso,
          summary: summarizeShadow(positions),
          refusals: refusalSummary(positions),
          open,
          settled,
          closed,
          hedges: {
            strategy: hedgeChoice.strategy,
            rfqVenues: hedgeChoice.rfqVenues,
            summary: summarizeHedgeReceipts(loadHedgeReceipts(RECEIPTS_PATH)),
          },
          ...(tickets ? { parlays: { lockVsSell: lockVersusSell(tickets), lastLeg: summarizeLastLeg(tickets), stakeCents: lastLegCfg.stakeCents, rules: summarizeLegRules(tickets) } } : {}),
          real: publicRealSummary(realizedBook()),
          fingerprints: recordFingerprints(),
        }),
      );
      return;
    }
    sendJson(res, 404, { ok: false, error: "not found" });
  } catch (err) {
    sendJson(res, 500, { ok: false, error: String(err instanceof Error ? err.message : err) });
  }
}

async function main(): Promise<void> {
  // Import the scanner WITHOUT starting the demo's server. This must be set
  // before the dynamic import so the module-load listen guard sees it.
  process.env.EVENT_X_EMBED = "1";
  const demo = await import("./eventProtectXDemoService");
  scan = demo.buildScan;
  searchConfig = demo.searchConfig;
  quoteOneFn = demo.quoteOne;
  listGameMarketsFn = demo.listGameMarkets;
  protectCutoffMinutes = demo.PROTECT_WINDOW_MINUTES.min;
  lockInPlay = demo.IN_PLAY;
  pricingSourceStatusFn = demo.pricingSourceStatus;
  referenceCatalogFn = demo.referenceCatalog;
  heldSource = demo.aggregatorSource();
  alertUnresolvedPending();
  if (FINGERPRINTS_ON) {
    // before the first request is answered: every ledger hashed from its first byte and compared with what was published
    fingerprintTick(true);
    setInterval(() => fingerprintTick(true), FINGERPRINT_CHECK_MS);
    setInterval(() => fingerprintTick(false), FINGERPRINT_SYNC_MS);
  }
  server.listen(PORT, () => {
    // eslint-disable-next-line no-console
    console.log(
      `[event-shadow] listening on :${PORT} · ledger ${LEDGER_PATH} · scan every ${Math.round(SCAN_MS / 60_000)}m · settle every ${Math.round(SETTLE_MS / 60_000)}m · early closes ${earlyCloseRule.sharePct}% of the book` +
        (REREAD_HOURS > 0 ? ` · pre-lock re-read ${REREAD_HOURS}h before each lock` : " · pre-lock re-read off") +
        (IN_GAME_MINUTES > 0 ? ` · in-game re-read ${IN_GAME_MINUTES}m after each start` : " · in-game re-read off") +
        (heldSource && HOLD_HOURS > 0 ? ` · held books ${HOLD_HOURS}h before each lock` : ` · held books off (${heldSource ? "EVENT_SHADOW_HOLD_HOURS=0" : "aggregator key not set"})`) +
        (lastLegCfg.enabled
          ? ` · last-leg shadow every ${Math.round(lastLegCfg.tickMs / 60_000)}m (${lastLegCfg.legCounts.join("/")}-leg tickets, $${(lastLegCfg.stakeCents / 100).toFixed(0)} stake, ledger ${LASTLEG_PATH})`
          : " · last-leg shadow off") +
        (LOCK_ROUTES_ON
          ? ` · lock routes on (${HOLDER_KEYS.holders.length} holder(s)${LOCK_KEY ? " + shared key" : ""}; ${hedgeChoice.live?.anyTicker ? "any ticker armed" : `${hedgeChoice.live?.allowlist.length ?? 0} ticker(s) reserved for the tap`})`
          : " · lock routes off (no EVENT_SHADOW_LOCK_KEY / EVENT_SHADOW_HOLDER_KEYS)") +
        (FINGERPRINTS_ON ? ` · ledger fingerprints on (full check every ${Math.round(FINGERPRINT_CHECK_MS / 3_600_000)}h)` : " · ledger fingerprints off (EVENT_SHADOW_FINGERPRINTS=0)") +
        (venueSlates.length
          ? ` · slates ${venueSlates.map((s) => `/slate/${s.slug} (${s.name})`).join(", ")}${(SLATE_KEY ?? "").trim() ? "" : " [no share key: operator token only]"}`
          : ""),
    );
    void scanTick();
    void settleTick();
    setInterval(() => void scanTick(), SCAN_MS);
    setInterval(() => void settleTick(), SETTLE_MS);
    if (earlyCloseRule.sharePct > 0) setInterval(() => void closeTick(), CLOSE_MS);
    if (REREAD_HOURS > 0) {
      void rereadTick();
      setInterval(() => void rereadTick(), REREAD_MS);
    }
    if (IN_GAME_MINUTES > 0) {
      void inGameTick();
      setInterval(() => void inGameTick(), REREAD_MS);
    }
    if (heldSource && HOLD_HOURS > 0) {
      void holdTick();
      setInterval(() => void holdTick(), HOLD_MS);
    }
    if (lastLegCfg.enabled) {
      void lastLegTick();
      setInterval(() => void lastLegTick(), lastLegCfg.tickMs);
    }
    if (RECON_DAILY) {
      void reconTick();
      setInterval(() => void reconTick(), RECON_TICK_MS);
    }
    // a member's rules: the watched books are read on this beat, and only while a rule is standing
    if (memberRulesOn()) setInterval(() => void memberRulesTick().catch((err) => console.warn(`[member rules] ${String(err instanceof Error ? err.message : err)}`)), memberRuleSettings.tickMs);
  });
}

if (process.env.NODE_ENV !== "test") void main();

/** Test seam: the lock routes' engine calls, normally wired in main() from the scanner module. */
export function wireLockEngine(fns: {
  quoteOne: typeof quoteOne;
  listGameMarkets: typeof listGameMarkets;
  venueClient?: HolderPositionsSource | null;
  closeBooks?: typeof closeBooksFn;
  /** the executor the hedge (and its sale) goes through, in place of the one the env chose; the rails view stays the env's */
  hedgeExecutor?: HedgeExecutor;
  /** the board scan a scanTick runs, in place of the scanner module's */
  scan?: NonNullable<typeof scan>;
  /** the settled game markets a parlay's picks are read against, in place of Kalshi's public list */
  settledMarkets?: typeof settledMarketsFn;
  /** the member app's sessions (a fake venue behind them), in place of the env's; null turns the member routes off */
  memberSessions?: MemberSessions | null;
  /** how long a member's order rests before the rest is cancelled, and how often it is polled */
  memberOrder?: ExecuteOptions;
  /** whether a member may lock while the game is on, in place of MEMBER_APP_IN_PLAY (on unless set to 0) */
  memberInPlay?: boolean;
  /** the buy ticket on the hosted page, in place of MEMBER_APP_BUY and MEMBER_APP_BUY_MAX_USD */
  memberBuy?: MemberBuySettings;
  /** whether the hosted page calls itself a demo, in place of MEMBER_APP_DEMO and the venue's host */
  memberDemo?: boolean;
  /** whether a hedged lock may be taken while the game is on, in place of EVENT_X_IN_PLAY (on unless set to 0); the fake engine's own window is the test's */
  inPlay?: boolean;
  /** the exposure caps, in place of the env's */
  exposureCaps?: ExposureCaps;
  /** who is real-only, in place of EVENT_SHADOW_REAL_ONLY_HOLDERS */
  realOnly?: RealOnlyHolders;
  /** the user terms in force, in place of EVENT_SHADOW_TERMS_VERSION and EVENT_SHADOW_TERMS_URL */
  terms?: TermsInForce;
  /** whether combos go through the venue's negotiation, in place of MEMBER_APP_COMBO_RFQ: "auto" (the env's default) finds out from the venue, true forces it on, false off. Setting it forgets what auto had learned. */
  memberComboRfq?: boolean | "auto";
  /** how long a combo read waits on the venue's firms (a quote, the tap, a new combo's first answer), in place of the service's own */
  memberComboWaits?: Partial<typeof comboWaits>;
  /** the most picks a combo may have, in place of MEMBER_APP_COMBO_MAX_LEGS */
  memberComboMaxLegs?: number;
  /** whether a combo's last pick may be covered with the ticket left open, in place of MEMBER_APP_LAST_LEG */
  memberLastLeg?: boolean;
  /** a member's rules (stake back, stop loss), in place of MEMBER_APP_RULES and its tuning; `path` names the rules file and reads it again */
  memberRules?: Partial<Pick<MemberRuleSettings, "on" | "holdMs" | "tickMs" | "maxPerMember">> & { path?: string; stopRetryMs?: number };
  /** the long/short-dialect venue's client behind the operator's key check, in place of the env's; null is "not read" */
  polyUs?: PolyUsClient | null;
  /** that venue's live stream behind the same check, with `polyUs` */
  polyUsStream?: PolyUsBookStream | null;
  /** the venue readers behind the daily check (fake venues behind them), in place of the env's, with the words for which key reads what */
  fillReaders?: { readers: VenueFillReaders; view?: VenueFillReadersView; opts?: ReadOptions };
}): void {
  if (fns.fillReaders) {
    fillReaders = { readers: fns.fillReaders.readers, view: fns.fillReaders.view ?? fillReaders.view };
    fillReadOpts = fns.fillReaders.opts ?? {};
  }
  if (fns.polyUs !== undefined) polyUs = { client: fns.polyUs, stream: fns.polyUsStream ?? null, note: null };
  quoteOneFn = fns.quoteOne;
  listGameMarketsFn = fns.listGameMarkets;
  if (fns.memberSessions !== undefined) {
    memberSessions = fns.memberSessions;
    memberPositionsCache.clear();
    memberCatalogCache.clear();
    // the combo sockets were opened on the old sessions' tokens
    closeComboDesk();
  }
  if (fns.memberOrder) memberOrderOpts = fns.memberOrder;
  if (fns.memberInPlay !== undefined) {
    memberInPlay = fns.memberInPlay;
    // which games the list carries changed with it
    memberCatalogCache.clear();
  }
  if (fns.memberBuy) memberBuy = fns.memberBuy;
  if (fns.memberDemo !== undefined) memberDemo = fns.memberDemo;
  if (fns.inPlay !== undefined) lockInPlay = fns.inPlay;
  if (fns.exposureCaps) exposureCaps = fns.exposureCaps;
  if (fns.realOnly) REAL_ONLY = fns.realOnly;
  if (fns.terms) TERMS = fns.terms;
  if (fns.memberComboRfq !== undefined) {
    memberComboRfq = fns.memberComboRfq === "auto" ? "auto" : fns.memberComboRfq ? "on" : "off";
    comboRfqPath = { state: "unknown", checkedAtMs: 0, why: null };
    memberPositionsCache.clear();
  }
  if (fns.memberComboWaits) comboWaits = { ...comboWaits, ...fns.memberComboWaits };
  if (fns.memberComboMaxLegs !== undefined) memberComboMaxLegs = comboMaxLegsOf(String(fns.memberComboMaxLegs));
  if (fns.memberLastLeg !== undefined) memberLastLeg = fns.memberLastLeg;
  if (fns.memberRules) {
    const { path, stopRetryMs, ...settings } = fns.memberRules;
    memberRuleSettings = { ...memberRuleSettings, ...settings };
    if (stopRetryMs !== undefined) comboStopFirstRetryMs = stopRetryMs;
    if (path !== undefined) {
      memberRulesPath = path;
      memberRuleStoreInst = null;
    }
  }
  if (fns.settledMarkets) {
    settledMarketsFn = fns.settledMarkets;
    settledCache.clear();
  }
  if (fns.closeBooks) closeBooksFn = fns.closeBooks;
  if (fns.hedgeExecutor) hedgeChoice.executor = fns.hedgeExecutor;
  if (fns.scan) scan = fns.scan;
  if (fns.venueClient !== undefined) {
    venueClient = fns.venueClient;
    positionsCache = null;
  }
}

/** Test seam: the aggregator source the held books hang off, normally the scanner module's. Replacing it drops any current holds. */
export function wireHeldBooks(source: AggregatorBookSource | null): void {
  heldBooksConn?.close();
  heldBooksConn = null;
  holdsByTicker.clear();
  openQueue.length = 0;
  heldSource = source;
}

// the members' combo sockets close with the server, so a stopped service holds no connection to the venue open
server.on("close", closeComboDesk);

export { server, scanTick, settleTick, closeTick, lastLegTick, rereadTick, inGameTick, holdTick, reconTick };

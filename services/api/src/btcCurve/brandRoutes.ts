/**
 * The addresses a brand's pages answer at (brand.ts), for the service that hosts them:
 *
 *   <base>            the overview
 *   <base>/pairs      the BTC pairs page, with the two calls its own script makes
 *                     (/fragment for the refresh, /api/pair for Launch) and no other API
 *   <base>/curve      the BTC curve page without its Lock in section
 *   <base>/sports     the sports board without its holder section, its replay or its lock
 *   <base>/indexes    Kalshi's S&P 500, Nasdaq 100, gold and oil contracts against futures and
 *                     options, with the call its own script makes for the refresh
 *                     (/fragment) and two for an engine and for Launch (/api/outside for
 *                     every row outside its fair band, /api/row for one contract), and no
 *                     other API; and <base>/indexes/rules, the rule sheets to print: one for
 *                     each kind of contract, with the firm's own stop numbers or a blank
 *                     line for each (macro/rulesHtml.ts); and <base>/indexes/grade, the last
 *                     seven days of fair prices and listed contracts against what Kalshi
 *                     settled, with the firm's own fills beside them (macro/weekly.ts)
 *   <base>/manual     the manual for the feed, as one page that is printed to a PDF, with a
 *                     box for the two keys (brandManual.ts). Only where the feed is on
 *   <base>/feed/...   what the firm's own platform reads, with the key in a header, and
 *   <base>/fills      the one address that takes anything in, under a key of its own
 *                     (brandFeed.ts)
 *
 * In the focused view (brand.ts) there is one page: <base>/indexes is the short page for the
 * S&P 500 and the Nasdaq 100 (macro/focusHtml.ts), and the overview and the three other tabs
 * answer with a redirect to it. The rule sheets, the grade, the manual, the feed and the fills
 * are where they were.
 *
 * Every page needs the brand's key (?k=). Without it, with a wrong one, or with the brand off,
 * the answer is the plain 404 an address that does not exist gets. The right key after its end
 * (brand.ts) gets 410 and one line saying the link has expired, on every address here. `embed=1` is the page for a
 * frame inside the firm's own product and is carried from tab to tab.
 *
 * Nothing here sends a header that stops the page being framed: being framed is what it is for.
 * The manual is the one exception: keys are typed into it, and it is not framed.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import type { ReportData as CurveReport } from "./report";
import { renderReportHtml as renderCurveHtml } from "./reportHtml";
import type { MacroCollector } from "./macro/collector";
import type { PairsCollector } from "./pairsCollector";
import { renderPairsHtml } from "./pairsHtml";
import type { SportsMount } from "../sportsVenues/collector";
import type { ReportData as SportsReport } from "../sportsVenues/report";
import { renderReportHtml as renderSportsHtml } from "../sportsVenues/reportHtml";
import { BRAND_EXPIRED_HTML, FOCUS_LABELS, FOCUS_TABS, brandExpired, brandHref, brandOpens, brandSub, brandWrap, type BrandState, type BrandTab, type BrandView } from "./brand";
import type { BrandFeed } from "./brandFeed";
import { MANUAL_HEADERS, partnerManual } from "./brandManual";
import { renderBrandNote, renderBrandOverview } from "./brandOverview";

export interface BrandHost {
  brand: BrandState;
  /** null when the service runs without that part */
  pairs: Pick<PairsCollector, "latest" | "launchUrl" | "launchMode" | "handle"> | null;
  sports: Pick<SportsMount, "collector"> | null;
  indexes?: Pick<MacroCollector, "page" | "handle" | "feed" | "rulesPage" | "gradePage"> | null;
  /** the machine side of the address; without it the feed and the fills do not exist */
  feed?: BrandFeed | null;
  /** the curve report as of the last snapshot; null before the first */
  curve: () => CurveReport | null;
  refreshSec: number;
  /** the clock the key's end is checked against; the machine's own when not given */
  now?: () => number;
  /** what the pages show (brand.ts); every tab when not given. The focused view needs the index part, and is the full one without it */
  view?: BrandView;
}

/** the pages the focused view sends to its one page: the overview and the three other tabs */
const FOCUS_LEADS_FROM = new Set(["/", "/pairs", "/curve", "/sports"]);

const HEADERS = { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer", "x-robots-tag": "noindex, nofollow" };
/** the calls the pairs page's own script makes; the rest of the pairs API stays under the service's own key */
const PAIRS_CALLS = new Set(["/fragment", "/api/pair"]);
/** what the index, gold and oil page's own script and an engine may ask under the brand's key */
const INDEXES_API = ["/api/outside", "/api/row"] as const;
const INDEXES_CALLS: readonly string[] = ["/fragment", ...INDEXES_API];

function notFound(res: ServerResponse): true {
  res.writeHead(404, { "content-type": "text/plain" });
  res.end("not found");
  return true;
}

/** The sports report, or null: a fault in the sports part is that tab's problem and no one else's. */
function sportsReport(host: BrandHost): SportsReport | null {
  try {
    return host.sports?.collector?.reportData() ?? null;
  } catch {
    return null;
  }
}

/** True when the address is the brand's, answered or refused; false leaves it to the host. */
export function serveBrand(req: IncomingMessage, res: ServerResponse, url: URL, host: BrandHost): boolean {
  const { brand } = host;
  const sub = brandSub(brand, url.pathname);
  if (sub === null) return false;
  // the feed carries its key in a header and the fills have a key of their own: neither is opened by ?k=
  if (sub === "/feed" || sub.startsWith("/feed/") || sub === "/fills") return host.feed?.serve(req, res, url, sub, { brand, pairs: host.pairs, indexes: host.indexes }) || notFound(res);
  if (!brandOpens(brand, url.searchParams.get("k"))) return notFound(res);
  if ((req.method ?? "GET") !== "GET" && req.method !== "HEAD") return notFound(res);
  if (brandExpired(brand, (host.now ?? Date.now)())) {
    res.writeHead(410, HEADERS);
    res.end(BRAND_EXPIRED_HTML);
    return true;
  }
  if (sub === "/manual") {
    const manual = host.feed ? partnerManual() : null;
    if (!manual) return notFound(res);
    res.writeHead(200, MANUAL_HEADERS);
    res.end(manual);
    return true;
  }
  const embed = url.searchParams.get("embed") === "1";
  const focus = host.view === "focus" && Boolean(host.indexes);
  const page = (status: number, html: string, tab: BrandTab): true => {
    res.writeHead(status, HEADERS);
    res.end(brandWrap(html, brand, tab, focus ? { embed, only: FOCUS_TABS, labels: FOCUS_LABELS } : { embed }));
    return true;
  };
  if (focus && FOCUS_LEADS_FROM.has(sub)) {
    res.writeHead(302, { location: brandHref(brand, "indexes", embed), "cache-control": "no-store", "referrer-policy": "no-referrer", "x-robots-tag": "noindex, nofollow" });
    res.end();
    return true;
  }
  const waiting = (tab: BrandTab, text: string): true => page(503, renderBrandNote(text, 10), tab);

  if (sub === "/") {
    return page(
      200,
      renderBrandOverview({
        pairs: host.pairs?.latest ?? null,
        curve: host.curve(),
        sports: sportsReport(host),
        pairsOn: Boolean(host.pairs),
        sportsOn: Boolean(host.sports),
        href: { pairs: brandHref(brand, "pairs", embed), curve: brandHref(brand, "curve", embed), sports: brandHref(brand, "sports", embed) },
        refreshSec: host.refreshSec,
      }),
      "overview",
    );
  }
  if (sub === "/curve") {
    const data = host.curve();
    if (!data) return waiting("curve", "First snapshot in progress. This page refreshes itself.");
    return page(200, renderCurveHtml(data, { refreshSec: host.refreshSec, lockSection: false }), "curve");
  }
  if (sub === "/pairs") {
    if (!host.pairs) return notFound(res);
    const d = host.pairs.latest;
    if (!d) return waiting("pairs", "First reading in progress. This page refreshes itself.");
    return page(200, renderPairsHtml(d, { token: brand.key, base: `${brand.base}/pairs`, launchUrl: host.pairs.launchUrl, launchMode: host.pairs.launchMode, apiList: false, partner: true }), "pairs");
  }
  if (sub.startsWith("/pairs/")) {
    const call = sub.slice("/pairs".length);
    if (!host.pairs || !PAIRS_CALLS.has(call)) return notFound(res);
    return host.pairs.handle(req, res, call, url, { base: `${brand.base}/pairs`, token: brand.key }) || notFound(res);
  }
  if (sub === "/sports") {
    if (!host.sports) return notFound(res);
    const data = sportsReport(host);
    if (!data) return waiting("sports", "First snapshot in progress. This page refreshes itself.");
    return page(200, renderSportsHtml(data, { refreshSec: host.refreshSec, lockPages: false, holderSection: false }), "sports");
  }
  if (sub === "/indexes") {
    if (!host.indexes) return notFound(res);
    // under another firm's name the page names no setting of this service
    const feedBase = host.feed ? `${brand.base}/feed` : undefined;
    const html = focus
      ? host.indexes.page({ operator: false, focus: true, base: `${brand.base}/indexes`, token: brand.key, feedBase, fillsPath: host.feed && host.feed.fillsOff === null ? `${brand.base}/fills` : undefined, manualHref: host.feed ? `${brand.base}/manual?k=${encodeURIComponent(brand.key ?? "")}` : undefined })
      : host.indexes.page({ operator: false, base: `${brand.base}/indexes`, token: brand.key, feedBase });
    if (!html) return waiting("indexes", "First reading in progress. This page refreshes itself.");
    return page(200, html, "indexes");
  }
  if (sub === "/indexes/grade") {
    if (!host.indexes) return notFound(res);
    const grade = host.indexes.gradePage();
    return page(grade.status, grade.html, "indexes");
  }
  if (sub === "/indexes/rules") {
    if (!host.indexes) return notFound(res);
    return page(200, host.indexes.rulesPage({ feedBase: host.feed ? `${brand.base}/feed` : undefined }), "indexes");
  }
  if (sub.startsWith("/indexes/")) {
    const call = sub.slice("/indexes".length);
    if (!host.indexes || !INDEXES_CALLS.includes(call)) return notFound(res);
    return host.indexes.handle(req, res, call, url, { api: INDEXES_API, operator: false, focus }) || notFound(res);
  }
  return notFound(res);
}

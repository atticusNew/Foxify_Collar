/**
 * The market pages under another firm's name (src/btcCurve/brand.ts, brandOverview.ts,
 * brandRoutes.ts): the key of their own, the shell round each page, what is left out of them,
 * the overview's arithmetic, and the addresses on the curve service.
 *
 * The reports are the three the service built from public books on 23 November 2026, cut down
 * (tests/fixtures/brand-reports-2026-11-23.json). The curve report there carries Lock in terms
 * and the sports report a holder's count, so "left out" is tested against pages that had them.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { IncomingMessage, ServerResponse } from "node:http";
import { LOCKUP_SVG } from "../src/btcCurve/accessPage";
import { BRAND_CREDIT, BRAND_EXPIRED_HTML, BRAND_TABS, CERIOUS, FOCUS_LABELS, FOCUS_TABS, brandExpired, brandFromEnv, brandHealth, brandHref, brandOpens, brandState, brandSub, brandViewFromEnv, brandWrap, expiryMs, type BrandState } from "../src/btcCurve/brand";
import { cheaperThanKalshi, furthestFromOptions, notAnswering, overviewPair, renderBrandNote, renderBrandOverview, type OverviewInput } from "../src/btcCurve/brandOverview";
import { serveBrand, type BrandHost } from "../src/btcCurve/brandRoutes";
import type { PairsReport } from "../src/btcCurve/pairs";
import { renderPairsHtml } from "../src/btcCurve/pairsHtml";
import type { ReportData as CurveReport } from "../src/btcCurve/report";
import { renderReportHtml as renderCurveHtml } from "../src/btcCurve/reportHtml";
import type { ReportData as SportsReport } from "../src/sportsVenues/report";
import { renderReportHtml as renderSportsHtml } from "../src/sportsVenues/reportHtml";

const FIX = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "fixtures", "brand-reports-2026-11-23.json"), "utf8")) as { pairs: PairsReport; curve: CurveReport; sports: SportsReport };
/** the credit beside the tabs: the words and the Atticus lockup (the word with the finch), inlined */
const CREDIT = 'Analytics by <svg class="mark" role="img" aria-label="Atticus"';
const KEY = "a-cerious-key-0123456789";
const ON = brandState(CERIOUS, KEY, []) as BrandState & { key: string };
const HREF = { pairs: brandHref(ON, "pairs"), curve: brandHref(ON, "curve"), sports: brandHref(ON, "sports") };
const overviewInput = (over: Partial<OverviewInput> = {}): OverviewInput => ({ pairs: FIX.pairs, curve: FIX.curve, sports: FIX.sports, pairsOn: true, sportsOn: true, href: HREF, refreshSec: 60, ...over });
/** what a reader sees: no stylesheet, no script, no tags */
const words = (html: string): string => html.replace(/<style>[\s\S]*?<\/style>/g, " ").replace(/<script>[\s\S]*?<\/script>/g, " ").replace(/<[^>]+>/g, " ");

test("brand key: on only when set, 16 characters or more, and no other key of the service", () => {
  assert.equal(ON.key, KEY);
  assert.equal(brandState(CERIOUS, undefined, []).off, "its key is not set");
  assert.equal(brandState(CERIOUS, "   ", []).off, "its key is not set");
  assert.match(brandState(CERIOUS, "short-key", []).off ?? "", /shorter than 16/);
  assert.match(brandState(CERIOUS, KEY, ["other", KEY]).off ?? "", /same as another key/);
  assert.equal(brandState(CERIOUS, `  ${KEY}  `, []).key, KEY, "spaces round a pasted key are not part of it");

  assert.equal(brandFromEnv(CERIOUS, { CERIOUS_PAGE_KEY: KEY, BTC_CURVE_TOKEN: "the-curve-key-0123456789" }).key, KEY);
  assert.ok(brandFromEnv(CERIOUS, { CERIOUS_PAGE_KEY: KEY, BTC_CURVE_TOKEN: KEY }).off, "the service's own key is not the brand's");
  for (const other of ["PROSPECT_PAGE_KEY", "LOCK_IN_INTERNAL_KEY", "NOVIG_PAGE_KEY", "KALSHI_FIRST_KEY"]) {
    assert.ok(brandFromEnv(CERIOUS, { CERIOUS_PAGE_KEY: KEY, [other]: KEY }).off, `${other} is not the brand's`);
  }
  assert.ok(brandFromEnv(CERIOUS, {}).off);

  assert.ok(brandOpens(ON, KEY));
  for (const given of [null, "", "wrong", KEY.slice(0, -1), `${KEY}x`]) assert.ok(!brandOpens(ON, given), String(given));
  assert.ok(!brandOpens(brandState(CERIOUS, undefined, []), ""), "a brand that is off opens for no one, an empty key included");
});

test("brand addresses: its own paths only, and every tab carries the key and the frame mark", () => {
  assert.equal(brandSub(CERIOUS, "/cerious"), "/");
  assert.equal(brandSub(CERIOUS, "/cerious/"), "/");
  assert.equal(brandSub(CERIOUS, "/cerious/pairs/api/pair"), "/pairs/api/pair");
  for (const path of ["/", "/ceriousx", "/pairs", "/sports", "/cerio"]) assert.equal(brandSub(CERIOUS, path), null, path);
  assert.deepEqual(BRAND_TABS.map((t) => brandHref(ON, t.id)), [`/cerious?k=${KEY}`, `/cerious/pairs?k=${KEY}`, `/cerious/curve?k=${KEY}`, `/cerious/sports?k=${KEY}`, `/cerious/indexes?k=${KEY}`]);
  assert.equal(brandHref(ON, "curve", true), `/cerious/curve?k=${KEY}&embed=1`);
  assert.equal(brandHref(brandState(CERIOUS, "a key+with/odd chars", []), "pairs"), "/cerious/pairs?k=a%20key%2Bwith%2Fodd%20chars");
});

const PAGES: Array<{ tab: "overview" | "pairs" | "curve" | "sports"; label: string; html: () => string }> = [
  { tab: "overview", label: "Overview", html: () => renderBrandOverview(overviewInput()) },
  { tab: "pairs", label: "BTC pairs", html: () => renderPairsHtml(FIX.pairs, { token: KEY, base: "/cerious/pairs", apiList: false, partner: true }) },
  { tab: "curve", label: "BTC curve", html: () => renderCurveHtml(FIX.curve, { refreshSec: 60, lockSection: false }) },
  { tab: "sports", label: "Sports", html: () => renderSportsHtml(FIX.sports, { refreshSec: 60, lockPages: false, holderSection: false }) },
];

test("brand shell: the firm's mark, the tabs, and whose analytics they are, round every page", () => {
  for (const p of PAGES) {
    const raw = p.html();
    const html = brandWrap(raw, ON, p.tab);
    assert.equal(html.split("</head>").length, 2, p.tab);
    assert.equal(html.split("<body").length, 2, p.tab);
    assert.equal(html.split("</body>").length, 2, p.tab);
    assert.ok(html.includes(`<title>Cerious Systems · ${p.label}</title>`), `${p.tab}: the title is the firm's`);
    assert.ok(html.includes('<img src="data:image/webp;base64,'), `${p.tab}: the mark is on the page`);
    assert.ok(html.includes('alt="Cerious Systems"'));
    assert.ok(html.includes(CREDIT), `${p.tab}: the credit sits with the tabs`);
    assert.ok(html.includes(`<b>${BRAND_CREDIT}</b>`), `${p.tab}: and at the foot`);
    assert.equal(html.split(CREDIT).length, 2, `${p.tab}: the lockup once`);
    assert.ok(html.includes(LOCKUP_SVG), `${p.tab}: the same lockup the access page carries`);
    assert.ok(html.includes(`<a href="${brandHref(ON, p.tab).replace("&", "&amp;")}" aria-current="page">${p.label}</a>`), `${p.tab}: its own tab is marked`);
    assert.equal((html.match(/aria-current="page"/g) ?? []).length, 1);
    for (const t of BRAND_TABS) assert.ok(html.includes(`href="${brandHref(ON, t.id)}"`), `${p.tab} links ${t.id}`);
    // the theme comes after the page's own stylesheet, so it wins
    assert.ok(html.indexOf("--bx-bg:#0A0B0D") > html.indexOf("--ink:#111"), `${p.tab}: the theme is last`);
    // the firm's sheet (23 November 2026), by value: ground, panel, ink and its two steps, the blue, red, green, gold, and its type
    for (const v of ["--bx-bg:#0A0B0D", "--bx-panel:#111317", "--bx-field:#171A1F", "--ink:#E8ECF3", "--dim:#A7AEB9", "--bx-label:#6B7380", "--line:rgba(255,255,255,.07)", "--bx-line2:rgba(255,255,255,.13)", "--k:#4C9BFF", "--hot:#FF5C7A", "--ok:#3DDC97", "--warm:#F5C542", 'font:13px/1.4 Inter,"Segoe UI",system-ui,sans-serif']) {
      assert.ok(html.includes(v), `${p.tab}: ${v}`);
    }
    // its labels are not in capitals, and the open tab is its ink over its blue
    const themed = html.slice(html.indexOf("--bx-bg:#0A0B0D"), html.indexOf("</style>", html.indexOf("--bx-bg:#0A0B0D")));
    assert.ok(!themed.includes("text-transform:uppercase"), `${p.tab}: no capitals in the shell`);
    assert.ok(themed.includes(".bx-tabs a[aria-current=page]{color:var(--ink);border-bottom-color:var(--k)}"), `${p.tab}: the open tab`);
    // the sheet's font files are the firm's own and are not asked for: the face by name only
    assert.ok(!html.includes("@font-face") && !html.includes("@import"), `${p.tab}: no font file`);
    // everything the page had is still there
    const body = raw.slice(raw.indexOf("<main>"), raw.indexOf("</main>"));
    assert.ok(html.includes(body), `${p.tab}: the page's content is untouched`);
    // nothing is loaded from anywhere: no stylesheet, script or image by address
    assert.ok(!/<link\b|<script[^>]+src=|<img[^>]+src="(?!data:)|url\(/.test(html), `${p.tab}: loads nothing`);
    assert.ok(!/[\u2014]/.test(html), `${p.tab}: no em dash`);
  }
});

test("brand shell in a frame: no bar with the mark, the tabs and the credit stay, and the frame mark follows every tab", () => {
  const html = brandWrap(PAGES[0].html(), ON, "overview", { embed: true });
  assert.ok(!html.includes("<img"), "the firm's own product already shows its mark");
  assert.ok(!html.includes('class="bx-top"'));
  assert.ok(html.includes(CREDIT));
  for (const t of BRAND_TABS) assert.ok(html.includes(`href="${brandHref(ON, t.id, true).replace("&", "&amp;")}"`), t.id);
  // the links from the overview into the pages keep the frame mark too
  const inFrame = renderBrandOverview(overviewInput({ href: { pairs: brandHref(ON, "pairs", true), curve: brandHref(ON, "curve", true), sports: brandHref(ON, "sports", true) } }));
  assert.ok(inFrame.includes(`<a href="/cerious/pairs?k=${KEY}&amp;embed=1">Open BTC pairs</a>`));
});

test("the focused view: on unless the setting says full, and its shell carries one tab under its own name", () => {
  assert.equal(brandViewFromEnv(CERIOUS, {}), "focus");
  for (const v of ["full", " FULL ", "Full"]) assert.equal(brandViewFromEnv(CERIOUS, { CERIOUS_PAGE_VIEW: v }), "full", v);
  for (const v of ["", "focus", "all", "1", "off"]) assert.equal(brandViewFromEnv(CERIOUS, { CERIOUS_PAGE_VIEW: v }), "focus", v);
  // the setting is named after the brand's own key
  assert.equal(brandViewFromEnv({ keyEnv: "OTHER_PAGE_KEY" }, { CERIOUS_PAGE_VIEW: "full", OTHER_PAGE_VIEW: "" }), "focus");
  assert.equal(brandViewFromEnv({ keyEnv: "OTHER_PAGE_KEY" }, { OTHER_PAGE_VIEW: "full" }), "full");

  assert.deepEqual([...FOCUS_TABS], ["indexes"]);
  const raw = "<html><head><title>x</title></head><body><main>the page</main></body></html>";
  const html = brandWrap(raw, ON, "indexes", { only: FOCUS_TABS, labels: FOCUS_LABELS });
  assert.ok(html.includes("<title>Cerious Systems · S&amp;P 500 and Nasdaq 100</title>") || html.includes("<title>Cerious Systems · S&P 500 and Nasdaq 100</title>"));
  const tabs = html.match(/class="bx-tabs"[\s\S]*?<\/nav>/)?.[0] ?? "";
  assert.deepEqual(tabs.match(/<a [^>]*>[^<]*<\/a>/g), [`<a href="/cerious/indexes?k=${KEY}" aria-current="page">S&amp;P 500 and Nasdaq 100</a>`]);
  for (const t of BRAND_TABS) if (t.id !== "indexes") assert.ok(!html.includes(`href="${brandHref(ON, t.id)}"`), `${t.id} is not linked, by a tab or by the mark`);
  assert.ok(html.includes(CREDIT) && html.includes("<main>the page</main>"));
  const framed = brandWrap(raw, ON, "indexes", { embed: true, only: FOCUS_TABS, labels: FOCUS_LABELS });
  assert.ok(framed.includes(`href="/cerious/indexes?k=${KEY}&amp;embed=1"`) && !framed.includes("<img"));
  // with nothing asked the shell is the one it was: every tab under its own name
  const full = brandWrap(raw, ON, "indexes");
  for (const t of BRAND_TABS) assert.ok(full.includes(`href="${brandHref(ON, t.id)}"`), t.id);
  assert.ok(!full.includes("S&amp;P 500 and Nasdaq 100</a>"));
});

test("brand shell: a page without one head and one body is refused, not served without its shell", () => {
  assert.throws(() => brandWrap("<p>no document</p>", ON, "overview"), /exactly one/);
  assert.throws(() => brandWrap("<html><head></head><body></body><body></body></html>", ON, "overview"), /exactly one <body>/);
  // a page carrying replacement patterns in its text comes out as written
  const odd = brandWrap("<html><head><title>x</title></head><body><main>$& $1 $'</main></body></html>", ON, "curve");
  assert.ok(odd.includes("<main>$& $1 $'</main>"));
});

test("what is left out under a brand: Lock in on the curve, the holder on sports, the replay and lock links, the API list on pairs", () => {
  // the reports had them
  assert.ok(FIX.curve.collar && FIX.sports.holder, "the fixture carries Lock in terms and a holder's count");
  const curveFull = renderCurveHtml(FIX.curve, { refreshSec: 60 });
  const sportsFull = renderSportsHtml(FIX.sports, { refreshSec: 60 });
  const pairsFull = renderPairsHtml(FIX.pairs, { token: KEY, base: "/cerious/pairs" });
  assert.match(curveFull, /<h2>6 · Lock in on the/, "by default the curve page keeps §6");
  assert.match(curveFull, /OKX public option books/);
  assert.match(sportsFull, /<h2>5 · A holder on each venue/, "by default the sports page keeps §5");
  assert.match(pairsFull, /\/api\/bundle<\/code>/, "by default the pairs page lists its API");

  const curve = brandWrap(PAGES[2].html(), ON, "curve");
  assert.ok(FIX.curve.health.okx && /\bokx\b/.test(curveFull), "the full page's health line names the hedge legs' venue");
  for (const gone of [/Lock in/, /okx/i, /§6/, /floor/i, /give-up/i, /writer's margin/]) assert.ok(!gone.test(words(curve)), `curve: ${gone}`);
  assert.match(curve, /<h2>5 · Static vs dynamic hedge/, "the five market sections stay");

  const sports = brandWrap(PAGES[3].html(), ON, "sports");
  for (const gone of [/Lock in/, /A holder on each venue/, /Room for a better bid/, /§5/, /\/replay/, /\/lock\b/, /\/prospect/]) assert.ok(!gone.test(sports), `sports: ${gone}`);
  assert.match(sports, /<h2>4 · Gaps over time/);

  const pairs = brandWrap(PAGES[1].html(), ON, "pairs");
  for (const gone of [/\/api\/pairs<\/code>/, /\/api\/bundle/, /\/api\/replay/, /\/api\/stream/, /\/api\/episodes<\/code>/]) assert.ok(!gone.test(pairs), `pairs: ${gone}`);
  assert.ok(pairs.includes(`var BASE="/cerious/pairs",Q="?k=${KEY}&"`), "the page's own script calls back under the brand's address and key");

  // no page under the brand links to the service's own pages or to a reader's
  for (const p of PAGES) {
    const html = brandWrap(p.html(), ON, p.tab);
    const local = [...html.matchAll(/href="(\/[^"]*)"/g)].map((m) => m[1]);
    assert.ok(local.length >= BRAND_TABS.length, p.tab);
    for (const href of local) assert.ok(href.startsWith("/cerious"), `${p.tab}: ${href}`);
  }
});

test("overview: one row per tenor at the strike that costs least, in the pairs page's own figures; a lock is said as a lock", () => {
  const hourly = FIX.pairs.hourly!;
  const picked = overviewPair(hourly)!;
  const judged = hourly.pairs.filter((p) => p.twoSided && p.lock && p.freshness !== "stale");
  assert.ok(judged.length >= 2);
  assert.ok(judged.every((p) => p.lock!.qty > 0), "every judged pair of the fixture has size");
  assert.equal(picked.lock!.costCents, Math.min(...judged.map((p) => p.lock!.costCents)), "the cheapest pair of the tenor");
  assert.equal(overviewPair(null), null);
  assert.equal(overviewPair({ ...hourly, pairs: [] }), null);
  // nothing judged: the tenor's own pick, not a row on a stale read chosen for its price
  const stale = { ...hourly, pairs: hourly.pairs.map((p) => ({ ...p, freshness: "stale" as const })) };
  const fallback = overviewPair(stale)!;
  assert.ok(fallback.place === "atm" || (stale.pick !== null && (fallback.kalshi?.id ?? fallback.poly?.id) === stale.pick));

  const html = renderBrandOverview(overviewInput());
  const cost = Number(picked.lock!.costCents.toFixed(2));
  assert.ok(html.includes(`<b>${cost.toFixed(2)}¢</b>`), "the cost as the pairs page prints it");
  assert.ok(html.includes(`${(cost - 100).toFixed(2)}¢ more than the 100¢ one of them pays`));
  assert.ok(!/class="ok">locks/.test(html), "nothing on this reading locked, and the page does not say one did");

  const lock = { ...picked.lock!, yesAtCents: 48, noAtCents: 47, feesCents: 3.98, costCents: 98.98, edgeCents: 1.02, qty: 120 };
  const withLock: PairsReport = { ...FIX.pairs, hourly: { ...hourly, pairs: hourly.pairs.map((p) => (p === picked ? { ...p, lock } : p)) } };
  const locked = renderBrandOverview(overviewInput({ pairs: withLock }));
  assert.ok(locked.includes('<b class="ok">locks 1.02¢</b>'));
  assert.ok(locked.includes("both sides for 98.98¢, one of them pays 100¢"));
  assert.ok(locked.includes("120 contracts at that price"));

  // a price with no size behind it is shown and is not called a lock
  const unsized: PairsReport = { ...FIX.pairs, hourly: { ...hourly, pairs: hourly.pairs.map((p) => (p === picked ? { ...p, lock: { ...lock, qty: 0 } } : p)) } };
  assert.notEqual(overviewPair(unsized.hourly), unsized.hourly!.pairs.find((p) => p.lock?.costCents === 98.98), "a pair with size comes before a cheaper one without");
  assert.ok((overviewPair(unsized.hourly)!.lock!.qty ?? 0) > 0);
  const noneSized: PairsReport = { ...FIX.pairs, hourly: { ...hourly, pairs: hourly.pairs.map((p) => ({ ...p, lock: p === picked ? { ...lock, qty: 0 } : p.lock && { ...p.lock, qty: 0 } })) } };
  const noSize = renderBrandOverview(overviewInput({ pairs: noneSized }));
  assert.ok(!/class="ok">locks/.test(noSize));
  assert.ok(noSize.includes("<b>98.98¢</b>") && noSize.includes("a book shows no size at that price, so it is not a lock"));
});

test("overview: the curve and sports figures are the reports' own; the widest differences are real and sorted", () => {
  const far = furthestFromOptions(FIX.curve)!;
  const rows = FIX.curve.yearEnd[0].rows;
  const widest = Math.max(...rows.flatMap((r) => [r.kalshiVsModelCents, r.polyVsModelCents]).filter((v): v is number => v !== null).map(Math.abs));
  assert.equal(Math.abs(far.gapCents), widest);

  const cheaper = cheaperThanKalshi(FIX.sports);
  assert.ok(cheaper.length > 0 && cheaper.length <= 5);
  for (const [i, r] of cheaper.entries()) {
    assert.ok(r.cheapest !== "kalshi" && r.savingCents > 0 && r.qty > 0);
    assert.equal(r.savingCents, Math.round((r.kalshiCents - r.cheapestCents) * 100) / 100);
    if (i) assert.ok(cheaper[i - 1].savingCents >= r.savingCents, "widest first");
    const game = FIX.sports.games.find((g) => g.label === r.game)!;
    const side = [game.sides.away, game.sides.home].find((s) => s.name === r.team || s.code === r.team)!;
    assert.equal(side.quotes[r.cheapest]!.allInAsk, r.cheapestCents, "a price a venue shows, after its fee");
  }

  const html = renderBrandOverview(overviewInput());
  const s = FIX.sports.slate;
  assert.ok(html.includes(`<b>${s.sidesRoutedAway} of ${s.sidesWithChoice}</b>`));
  assert.ok(html.includes(`<b>${s.games}</b>`));
  assert.ok(html.includes(`<b>${FIX.curve.hourlyVol!.ladderPct!.toFixed(1)}% on the venue</b>`));
  assert.ok(html.includes("Kalshi, Polymarket US, Novig, ProphetX and Crypto.com"));
});

test("overview: a part with no reading says so and the rest still shows; a part switched off says that instead", () => {
  const cold = renderBrandOverview(overviewInput({ pairs: null, curve: null, sports: null }));
  assert.equal((cold.match(/in progress\. This page refreshes itself\./g) ?? []).length, 3);
  assert.ok(cold.includes('<meta http-equiv="refresh" content="60">'));
  const partly = renderBrandOverview(overviewInput({ curve: null }));
  assert.ok(partly.includes("First snapshot in progress") && partly.includes("Sides cheaper off Kalshi than on it") && partly.includes("Both sides"));
  const off = renderBrandOverview(overviewInput({ pairs: null, sports: null, pairsOn: false, sportsOn: false }));
  assert.equal((off.match(/switched off on this service/g) ?? []).length, 2);
  // an empty board, no hourly ladder, no option forward: still a page
  const thin = renderBrandOverview(
    overviewInput({
      pairs: { ...FIX.pairs, fifteen: null, hourly: null, daily: null, regime: null },
      curve: { ...FIX.curve, hourlyVol: null, basis: null, yearEnd: [] },
      sports: { ...FIX.sports, games: [] },
    }),
  );
  assert.ok(thin.includes("No 15-minute window is open") && thin.includes("no hourly ladder this cycle") && thin.includes("No game is on the board on this reading."));
});

test("overview: a source that did not answer is named where its figures would be, and the Lock in section's source is never named", () => {
  assert.equal(notAnswering(undefined), "");
  assert.equal(notAnswering({ kalshi: { ok: true }, deribit: { ok: true } }), "");
  assert.equal(notAnswering({ okx: { ok: false } }), "", "the hedge legs of a section that is not on these pages");
  assert.match(notAnswering({ kalshi: { ok: false }, polymarket_us: { ok: true }, okx: { ok: false } }), /Did not answer on this reading: Kalshi\. Figures that need it are missing/);
  assert.match(notAnswering({ kalshi: { ok: false }, brti: { ok: false }, "some new source": { ok: false } }), /Kalshi, BRTI, some new source\. Figures that need them/);
  const down = { ok: false, ms: 38000, detail: "The operation was aborted due to timeout" };
  const html = renderBrandOverview(overviewInput({ sports: { ...FIX.sports, games: [], health: { ...FIX.sports.health, kalshi: down } } }));
  assert.equal((html.match(/Did not answer on this reading: Kalshi\./g) ?? []).length, 1 + Number(!FIX.curve.health.kalshi?.ok) + Number(!FIX.pairs.health.kalshi?.ok));
  assert.ok(!html.includes("aborted"), "the reason stays on the page that has the health line");
  // a tenor that is missing because a venue did not answer is not said to have nothing listed
  const blind = renderBrandOverview(overviewInput({ pairs: { ...FIX.pairs, fifteen: null, hourly: null, daily: null, health: { kalshi: down, polymarket_us: down } } }));
  assert.equal((blind.match(/Not read on this reading\./g) ?? []).length, 3);
  assert.ok(!/No 15-minute window is open|No contract closes within|No daily contract within/.test(blind));
});

test("overview wording: what the books show, not a promise; no em dash", () => {
  const text = words(brandWrap(renderBrandOverview(overviewInput()), ON, "overview"));
  for (const bad of [/\bedge\b/i, /guarantee/i, /risk.free/i, /\bprotect/i, /opportunit/i, /arbitrage/i, /\bprofit/i, /[\u2014]/, /Lock in/, /ParlayX/i, /Prospect/i]) {
    assert.ok(!bad.test(text), `the overview does not say ${bad}`);
  }
  assert.match(text, /Not a quote, not an offer and not advice/);
  assert.match(text, /Nothing here places an order or recommends one/);
});

// ── the addresses ────────────────────────────────────────────────────────────

interface Answer {
  status: number;
  headers: Record<string, string>;
  body: string;
}

function respond(): { res: ServerResponse; out: Answer } {
  const out: Answer = { status: 0, headers: {}, body: "" };
  const res = {
    headersSent: false,
    writeHead: (status: number, headers: Record<string, string> = {}) => {
      out.status = status;
      out.headers = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v)]));
    },
    end: (body?: string) => {
      out.body = body ?? "";
    },
  } as unknown as ServerResponse;
  return { res, out };
}

function host(over: Partial<BrandHost> = {}): { host: BrandHost; calls: string[] } {
  const calls: string[] = [];
  const pairs: BrandHost["pairs"] = {
    latest: FIX.pairs,
    launchUrl: "",
    launchMode: "send",
    handle: (_req, res, path, _url, opts) => {
      calls.push(`${path} base=${opts.base} token=${opts.token}`);
      res.writeHead(200, { "content-type": "text/plain" });
      res.end(`pairs ${path}`);
      return true;
    },
  };
  const sports = { collector: { reportData: () => FIX.sports } } as unknown as BrandHost["sports"];
  return { host: { brand: ON, pairs, sports, curve: () => FIX.curve, refreshSec: 60, ...over }, calls };
}

function get(h: BrandHost, path: string, method = "GET"): { served: boolean } & Answer {
  const { res, out } = respond();
  const served = serveBrand({ url: path, method, headers: {} } as IncomingMessage, res, new URL(path, "http://localhost"), h);
  return { served, ...out };
}

test("the partner's pairs page says what each figure is and not how it is made: no exchange is named and no recipe is given, while our own page keeps both", () => {
  const { host: h } = host();
  const partner = get(h, `/cerious/pairs?k=${KEY}`).body;
  const ours = renderPairsHtml(FIX.pairs, { token: KEY, base: "/pairs" });
  const recipe = /Binance|Coinbase|BTCUSDT|BTC-USD|realized vol, read from|two widths|sits from its own|held fixed|trailing hour/;
  assert.doesNotMatch(partner, recipe);
  assert.match(ours, /Binance BTCUSDT and Coinbase BTC-USD, public market data/);
  assert.match(ours, /two widths/);
  // what the partner is told: which figure is the estimate, what both venues settle on, and how wide the model has measured
  assert.match(partner, /the headline figure is our estimate of the index at this second\. It is an estimate\./);
  assert.match(partner, /Width: measured on the 4,992 quarter-hour closes of 11 Oct to 2 Dec 2026/);
  assert.match(partner, /read their far strikes as a little likelier than shown/);
  // and the fields his engine receives are named on his page
  for (const field of ["spotBasis", "settleAvgUsd", "spotAt"]) assert.ok(partner.includes(`<code>${field}</code>`), field);
  assert.ok(!partner.includes("\u2014"), "no em dash");
});

test("brand addresses on a host: the four pages under the key, the two calls the pairs page makes, and nothing else", () => {
  const { host: h, calls } = host();
  for (const [path, mark] of [
    ["/cerious", "Bitcoin: one contract on two books"],
    ["/cerious/", "Bitcoin: one contract on two books"],
    ["/cerious/pairs", "<h1>BTC pairs"],
    ["/cerious/curve", "<h1>Bitcoin on the event venues</h1>"],
    ["/cerious/sports", "<h1>Sports on the event venues</h1>"],
  ] as const) {
    const r = get(h, `${path}?k=${KEY}`);
    assert.deepEqual([r.served, r.status], [true, 200], path);
    assert.ok(r.body.includes(mark) && r.body.includes(CREDIT) && r.body.includes("<img"), path);
    assert.match(r.headers["content-type"], /text\/html/);
    assert.equal(r.headers["cache-control"], "no-store");
    assert.equal(r.headers["referrer-policy"], "no-referrer");
    assert.equal(r.headers["x-robots-tag"], "noindex, nofollow");
    // the page is made to sit in a frame: nothing forbids one
    assert.ok(!("x-frame-options" in r.headers) && !("content-security-policy" in r.headers), path);
    assert.ok(!/Lock in|A holder on each venue/.test(r.body), path);
  }
  const framed = get(h, `/cerious/curve?k=${KEY}&embed=1`);
  assert.ok(framed.status === 200 && !framed.body.includes("<img") && framed.body.includes(`/cerious/sports?k=${KEY}&amp;embed=1`));

  assert.equal(get(h, `/cerious/pairs/fragment?k=${KEY}&t=1`).body, "pairs /fragment");
  assert.equal(get(h, `/cerious/pairs/api/pair?k=${KEY}&id=x`).body, "pairs /api/pair");
  assert.deepEqual(calls, [`/fragment base=/cerious/pairs token=${KEY}`, `/api/pair base=/cerious/pairs token=${KEY}`]);
  for (const path of ["/cerious/pairs/api/pairs", "/cerious/pairs/api/bundle", "/cerious/pairs/api/replay", "/cerious/pairs/api/stream", "/cerious/pairs/api/episodes", "/cerious/sports/replay", "/cerious/sports/lock", "/cerious/sports/api/report", "/cerious/api/report", "/cerious/curve/x", "/cerious/nothing"]) {
    const r = get(h, `${path}?k=${KEY}`);
    assert.deepEqual([r.served, r.status, r.body], [true, 404, "not found"], path);
  }
  assert.equal(calls.length, 2, "nothing else reached the pairs collector");
  assert.equal(get(h, `/cerious?k=${KEY}`, "POST").status, 404, "read-only");
});

test("brand addresses on a host: no key, a wrong key or a brand that is off reads like an address that does not exist; other addresses are left to the host", () => {
  const { host: h } = host();
  for (const path of ["/cerious", "/cerious?k=", "/cerious?k=wrong", `/cerious?k=${KEY}x`, "/cerious/pairs?k=the-curve-key-0123456789", "/cerious/pairs/fragment", "/cerious/sports"]) {
    const r = get(h, path);
    assert.deepEqual([r.served, r.status, r.body, r.headers["content-type"]], [true, 404, "not found", "text/plain"], path);
  }
  const off = host({ brand: brandState(CERIOUS, undefined, []) }).host;
  for (const path of ["/cerious", "/cerious?k=", `/cerious?k=${KEY}`]) assert.deepEqual([get(off, path).status, get(off, path).body], [404, "not found"], path);
  for (const path of ["/", `/?k=${KEY}`, `/pairs?k=${KEY}`, "/sports", "/healthz", "/ceriousx"]) assert.equal(get(h, path).served, false, path);
});

test("brand addresses on a host: before the first reading a page says so in the shell, and a part the service runs without is not there", () => {
  const cold = host({ pairs: { ...host().host.pairs!, latest: null }, curve: () => null, sports: { collector: null } as unknown as BrandHost["sports"] }).host;
  const overview = get(cold, `/cerious?k=${KEY}`);
  assert.equal(overview.status, 200);
  assert.equal((overview.body.match(/in progress\. This page refreshes itself\./g) ?? []).length, 3);
  for (const tab of ["pairs", "curve", "sports"]) {
    const r = get(cold, `/cerious/${tab}?k=${KEY}`);
    assert.equal(r.status, 503, tab);
    assert.ok(r.body.includes("in progress. This page refreshes itself.") && r.body.includes('<meta http-equiv="refresh" content="10">') && r.body.includes(CREDIT), tab);
  }
  // a fault in the sports part is that tab's alone
  const faulty = host({ sports: { collector: { reportData: () => { throw new Error("boom"); } } } as unknown as BrandHost["sports"] }).host;
  assert.equal(get(faulty, `/cerious/sports?k=${KEY}`).status, 503);
  const still = get(faulty, `/cerious?k=${KEY}`);
  assert.ok(still.status === 200 && still.body.includes("Both sides") && !still.body.includes("boom"));
  const without = host({ pairs: null, sports: null }).host;
  assert.equal(get(without, `/cerious/pairs?k=${KEY}`).status, 404);
  assert.equal(get(without, `/cerious/sports?k=${KEY}`).status, 404);
  assert.equal((get(without, `/cerious?k=${KEY}`).body.match(/switched off on this service/g) ?? []).length, 2);
  assert.ok(renderBrandNote("x").includes("<main>") && !renderBrandNote("x").includes("http-equiv"));
});

test("brand key with an end: it can only take away, a time that cannot be read is the pages off, and the health check says which", () => {
  const END = Date.parse("2026-11-30T21:00:00Z");
  // a time with its zone, written either way
  assert.equal(expiryMs("2026-11-30T21:00:00Z"), END);
  assert.equal(expiryMs("2026-11-30T16:00:00-05:00"), END, "4 PM in New York in winter is 21:00 UTC");
  assert.equal(expiryMs("  2026-11-30T21:00Z "), END);
  assert.equal(expiryMs("2026-11-30T21:00:00.000Z"), END);
  assert.equal(expiryMs(undefined), undefined);
  assert.equal(expiryMs("   "), undefined);
  // no zone, no time, words, a date that is not one: not read, and never guessed
  for (const bad of ["2026-11-30T16:00:00", "2026-11-30", "Monday 4pm", "1796072400000", "2026-13-45T21:00:00Z", "2026-11-30 21:00:00Z", "tomorrow"]) assert.equal(expiryMs(bad), null, bad);

  const timed = brandState(CERIOUS, KEY, [], "2026-11-30T21:00:00Z");
  assert.deepEqual([timed.key, timed.expiresAtMs, timed.off], [KEY, END, undefined]);
  assert.equal(ON.expiresAtMs, undefined, "no end unless one is set");
  assert.match(brandState(CERIOUS, KEY, [], "2026-11-30").off ?? "", /^the time its key expires cannot be read: give a time with its zone, like 2026-11-30T21:00:00Z$/);
  assert.equal(brandState(CERIOUS, KEY, [], "next week").key, undefined, "a mistyped end is the pages off, not a link with no end");
  // the end makes no key good that was not: the other rules come first
  assert.equal(brandState(CERIOUS, undefined, [], "2026-11-30T21:00:00Z").off, "its key is not set");
  assert.match(brandState(CERIOUS, KEY, [KEY], "2026-11-30T21:00:00Z").off ?? "", /same as another key/);
  // from the environment, under the key's own name
  assert.equal(brandFromEnv(CERIOUS, { CERIOUS_PAGE_KEY: KEY, CERIOUS_PAGE_KEY_EXPIRES: "2026-11-30T16:00:00-05:00" }).expiresAtMs, END);
  assert.equal(brandFromEnv(CERIOUS, { CERIOUS_PAGE_KEY: KEY }).expiresAtMs, undefined);
  assert.ok(brandFromEnv(CERIOUS, { CERIOUS_PAGE_KEY: KEY, CERIOUS_PAGE_KEY_EXPIRES: "4pm Monday" }).off);

  assert.deepEqual([brandExpired(timed, END - 1), brandExpired(timed, END), brandExpired(timed, END + 86_400_000)], [false, true, true]);
  assert.equal(brandExpired(ON, END + 10 * 365 * 86_400_000), false, "a key with no end never expires");
  assert.equal(brandHealth(ON, END), "on");
  assert.equal(brandHealth(timed, END - 1), "on until 2026-11-30T21:00:00.000Z");
  assert.equal(brandHealth(timed, END), "off: its key expired 2026-11-30T21:00:00.000Z");
  assert.equal(brandHealth(brandState(CERIOUS, undefined, []), END), "off: its key is not set");
  assert.ok(!/cerious/i.test(brandHealth(timed, END) + brandHealth(timed, 0)), "the health check names no firm");
});

test("brand addresses on a host: past the key's end the right key gets one line saying so on every address, and a wrong key gets what it always got", () => {
  const END = Date.parse("2026-11-30T21:00:00Z");
  const timed = brandState(CERIOUS, KEY, [], "2026-11-30T21:00:00Z");
  let now = END - 1000;
  const { host: h, calls } = host({ brand: timed, now: () => now });
  // a second before: everything answers as it does with no end set
  assert.equal(get(h, `/cerious?k=${KEY}`).status, 200);
  assert.equal(get(h, `/cerious/pairs/fragment?k=${KEY}&t=1`).body, "pairs /fragment");
  assert.equal(calls.length, 1);
  now = END;
  for (const path of ["/cerious", "/cerious/pairs", "/cerious/curve", "/cerious/sports", "/cerious/indexes", "/cerious/pairs/fragment", "/cerious/pairs/api/pair", "/cerious/indexes/fragment", "/cerious/indexes/api/outside", "/cerious/nothing"]) {
    const r = get(h, `${path}?k=${KEY}`);
    assert.deepEqual([r.served, r.status, r.body], [true, 410, BRAND_EXPIRED_HTML], path);
    assert.equal(r.headers["cache-control"], "no-store");
    assert.equal(r.headers["x-robots-tag"], "noindex, nofollow");
  }
  assert.equal(get(h, `/cerious?k=${KEY}&embed=1`).status, 410, "in a frame too");
  assert.equal(calls.length, 1, "nothing reached the pairs collector after the end");
  // the page says the link has expired and nothing else: no firm, no credit, no market data, no script
  const said = words(BRAND_EXPIRED_HTML);
  assert.match(said, /This link has expired/);
  assert.match(said, /Ask whoever sent it for a new one\./);
  assert.ok(!/cerious|atticus|kalshi|<script|<img|<a /i.test(BRAND_EXPIRED_HTML));
  assert.ok(!BRAND_EXPIRED_HTML.includes("—") && !BRAND_EXPIRED_HTML.includes(KEY));
  // without the right key the address still reads like one that does not exist, so the end tells a stranger nothing
  for (const path of ["/cerious", "/cerious?k=", "/cerious?k=wrong", `/cerious?k=${KEY}x`, "/cerious/indexes/fragment"]) {
    const r = get(h, path);
    assert.deepEqual([r.status, r.body], [404, "not found"], path);
  }
  assert.equal(get(h, `/cerious?k=${KEY}`, "POST").status, 404);
  assert.equal(get(h, "/pairs").served, false, "other addresses are still the host's");
  // the page's own refresh reloads the page on that answer, so an open tab does not sit on a reading that has stopped
  assert.ok(renderPairsHtml(FIX.pairs, { token: KEY, base: "/cerious/pairs" }).includes("if(r.status===410){location.reload();return null}"));
});

test("on the curve service: /cerious opens with its own key only, that key opens nothing else, and /healthz says the page is on, and which view, without naming it", async () => {
  const before = { ...process.env };
  const CURVE = "the-curve-key-0123456789";
  Object.assign(process.env, { NODE_ENV: "test", BTC_CURVE_DATA_DIR: mkdtempSync(join(tmpdir(), "curve-brand-")), BTC_CURVE_TOKEN: CURVE, BTC_CURVE_COLLAR: "0", CERIOUS_PAGE_KEY: KEY, PROSPECT_PAGE_KEY: "a-prospect-key-0123456789" });
  try {
    const { handle } = (await import("../scripts/btcCurveReportService")) as { handle: (req: IncomingMessage, res: ServerResponse) => Promise<void> };
    const ask = async (path: string): Promise<Answer> => {
      const { res, out } = respond();
      await handle({ url: path, method: "GET", headers: {} } as IncomingMessage, res);
      return out;
    };
    // as deployed the view is the focused one: the overview and the other tabs lead to the one page, which waits for its first reading
    for (const path of ["/cerious", "/cerious/curve", "/cerious/pairs", "/cerious/sports"]) {
      const led = await ask(`${path}?k=${KEY}`);
      assert.deepEqual([led.status, led.headers.location], [302, `/cerious/indexes?k=${KEY}`], path);
    }
    const page = await ask(`/cerious/indexes?k=${KEY}`);
    assert.equal(page.status, 503, "no reading yet");
    assert.ok(/<title>Cerious Systems · S&(amp;)?P 500 and Nasdaq 100<\/title>/.test(page.body) && page.body.includes(CREDIT) && !page.body.includes(`/cerious/pairs?k=`));
    for (const path of ["/cerious", "/cerious?k=wrong", `/cerious?k=${CURVE}`, "/cerious?k=a-prospect-key-0123456789", `/cerious/pairs/api/pairs?k=${KEY}`]) {
      const r = await ask(path);
      assert.deepEqual([r.status, r.body], [404, "not found"], path);
    }
    // the brand's key is not the service's: its own pages answer it as they answer any key that is not theirs
    for (const path of [`/?k=${KEY}`, `/pairs?k=${KEY}`, `/sports?k=${KEY}`, `/api/report?k=${KEY}`]) assert.equal((await ask(path)).status, 401, path);
    assert.equal((await ask(`/prospect?k=${KEY}`)).status, 404);
    // the feed for the firm's own platform: the same key in a header, refused in the address; the fills address is off until it has a key of its own
    const withKey = async (path: string, headers: Record<string, string>, method = "GET"): Promise<Answer> => {
      const { res, out } = respond();
      await handle({ url: path, method, headers } as IncomingMessage, res);
      return out;
    };
    const fed = await withKey("/cerious/feed", { authorization: `Bearer ${KEY}` });
    assert.deepEqual([fed.status, JSON.parse(fed.body).type, JSON.parse(fed.body).fills], [200, "atticus.feed", null]);
    assert.equal((await withKey("/cerious/feed/pairs", { "x-api-key": KEY })).status, 503, "no reading yet");
    assert.equal((await ask(`/cerious/feed?k=${KEY}`)).status, 400);
    assert.deepEqual([(await ask("/cerious/feed")).status, (await withKey("/cerious/feed", { authorization: `Bearer ${CURVE}` })).status, (await withKey("/cerious/fills", { authorization: `Bearer ${KEY}` }, "POST")).status], [404, 404, 404]);
    // what a partner has sent is read under the service's own key only
    const sent = await ask(`/api/partner-fills?k=${CURVE}&day=2026-11-30`);
    assert.deepEqual([sent.status, JSON.parse(sent.body)], [200, { day: "2026-11-30", count: 0, fills: [] }]);
    assert.equal((await ask(`/api/partner-fills?k=${CURVE}&day=today`)).status, 400);
    assert.equal((await ask(`/api/partner-fills?k=${KEY}`)).status, 401);
    const health = await ask("/healthz");
    assert.equal(JSON.parse(health.body).brandPage, "on");
    assert.equal(JSON.parse(health.body).brandView, "focus");
    assert.deepEqual([JSON.parse(health.body).partner.feed.calls, JSON.parse(health.body).partner.feed.keySentInAddress, JSON.parse(health.body).partner.fills], [2, 1, "off: its key is not set"]);
    assert.ok(!/cerious/i.test(health.body) && !health.body.includes(KEY), "/healthz needs no key, so it names no one");
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in before)) delete process.env[k];
    Object.assign(process.env, before);
  }
});

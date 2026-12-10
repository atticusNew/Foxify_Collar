/**
 * This service's market pages shown under another firm's name: its mark, its colours and type,
 * one line of tabs, and one line saying whose analytics they are. Made first for Cerious
 * Systems, to sit in a frame inside its own dashboard or to open on its own.
 *
 * What it is: a shell around pages that already exist (the BTC pairs, the BTC curve, the sports
 * board, Kalshi's index, gold and oil contracts against futures and options) and one short
 * overview drawn from the first three reports. Nothing is computed for it
 * that the service did not already compute, and it reads nothing more.
 *
 * Two views (BrandView). The full one is every tab. The focused one is a single short page,
 * the S&P 500 and the Nasdaq 100 contracts that settle on the hour or in 15 minutes, for a
 * reader being walked through one thing at a time; the other tabs' addresses lead to it.
 *
 * What it leaves out, always: the Lock in sections (the curve's §6, the sports page's §5), the
 * replay and the lock pages, and every page made for another reader. A page under another
 * firm's name carries the market reads only.
 *
 * The key. The address has a key of its own (CERIOUS_PAGE_KEY). It opens nothing else on the
 * service, the service's own key does not open it, and it may equal no other key here. Unset,
 * short, or shared: the address reads like one that does not exist. The same rules as the pages
 * made for one reader (sportsVenues/audiences.ts).
 *
 * The key can be given an end (CERIOUS_PAGE_KEY_EXPIRES, a time with its zone). It can only
 * take away: from that time the right key gets one line saying the link has expired, and a
 * wrong key gets what it always got. A time that cannot be read turns the pages off, so a
 * mistyped end is never a link with no end. It is for a link sent to be looked at for a day:
 * it stops on its own, with no one having to remember to pull the key.
 *
 * The credit is part of the shell, not a setting: "Analytics by" and the Atticus lockup (the
 * word with the finch) beside the tabs, and the words "Analytics by Atticus" at the foot, on
 * every page, framed or not.
 */

import { AUDIENCES, AUDIENCE_KEY_MIN, keyMatches } from "../sportsVenues/audiences";
import { LOCKUP_SVG } from "./accessPage";
import { CERIOUS_LOGO } from "./brandCeriousLogo";

export type BrandTab = "overview" | "pairs" | "curve" | "sports" | "indexes";

export const BRAND_TABS: ReadonlyArray<{ id: BrandTab; label: string; path: string; widthPx: number }> = [
  { id: "overview", label: "Overview", path: "", widthPx: 1240 },
  { id: "pairs", label: "BTC pairs", path: "/pairs", widthPx: 1240 },
  { id: "curve", label: "BTC curve", path: "/curve", widthPx: 1120 },
  { id: "sports", label: "Sports", path: "/sports", widthPx: 1400 },
  { id: "indexes", label: "Indexes, gold, oil", path: "/indexes", widthPx: 1240 },
];

export const BRAND_CREDIT = "Analytics by Atticus";

/**
 * What a brand's pages show. "full": every tab, each page whole. "focus": one page, the S&P 500
 * and the Nasdaq 100 contracts that settle on the hour or in 15 minutes (macro/focusHtml.ts),
 * with the other tabs' addresses sent to it. Nothing is deleted by the focused view: the
 * setting is what hides the rest and what brings it back.
 */
export type BrandView = "focus" | "full";
/** the one tab the focused view has, and what it is called there */
export const FOCUS_TABS: readonly BrandTab[] = ["indexes"];
export const FOCUS_LABELS: Partial<Record<BrandTab, string>> = { indexes: "S&P 500 and Nasdaq 100" };

/** The view as the environment sets it (CERIOUS_PAGE_VIEW for the key CERIOUS_PAGE_KEY): focused unless it says full. */
export function brandViewFromEnv(brand: Pick<Brand, "keyEnv">, env: NodeJS.ProcessEnv = process.env): BrandView {
  return (env[brand.keyEnv.replace(/_KEY$/, "_VIEW")] ?? "").trim().toLowerCase() === "full" ? "full" : "focus";
}

export interface Brand {
  id: string;
  /** where the pages sit on the service */
  base: string;
  /** the environment variable holding the key */
  keyEnv: string;
  /** the firm, as its own site writes it */
  name: string;
  /** what the firm calls this part of its product */
  section: string;
  logo: { dataUri: string; width: number; height: number };
  /** the firm's colours over the pages' own stylesheet */
  theme: string;
}

/**
 * Cerious Systems' look, from the stylesheet the firm sent on 23 November 2026 (its research
 * desk): the near-black ground, the panel and the raised panel, the pale ink with its two dimmer
 * steps, hairlines in white at 7% and 13%, one blue for what is pressed or picked, red, green
 * and gold for what a number says, Inter at 13px with tabular figures, labels at 11px in the
 * dimmest ink, no capitals. Only the values are taken: the sheet is not loaded, here or by
 * address. It names Inter from font files the firm hosts; none is loaded here, so Inter shows
 * where the reader's machine has it and Segoe UI or the system face where it does not, the
 * fallbacks the sheet itself names.
 *
 * The sheet has one accent, so the curve's second series (Polymarket US beside Kalshi's blue)
 * takes its gold.
 */
const CERIOUS_THEME = `:root{color-scheme:dark;--bx-bg:#0A0B0D;--bx-panel:#111317;--bx-field:#171A1F;--bx-label:#6B7380;--bx-line2:rgba(255,255,255,.13);--ink:#E8ECF3;--dim:#A7AEB9;--line:rgba(255,255,255,.07);--k:#4C9BFF;--p:#F5C542;--m:#E8ECF3;--hot:#FF5C7A;--warm:#F5C542;--ok:#3DDC97;--best:#0E1C18;--pick:#111925}
html,body{background:var(--bx-bg)}body{color:var(--ink);font:13px/1.4 Inter,"Segoe UI",system-ui,sans-serif;font-variant-numeric:tabular-nums}
a{color:var(--k)}h1{font-size:18px;font-weight:700;letter-spacing:.01em}h2{font-size:15px;font-weight:600}h3{font-size:13px;font-weight:600}.lead{font-size:14px}
table{font-size:13px}th{color:var(--bx-label);font-size:11px;font-weight:500;border-bottom-color:var(--bx-line2)}small{font-size:11px}
.strip,.kpis div,.kpis.now div,tr.sum td,tr.atm td,tr.game td{background:var(--bx-panel)}.kpis b{font-size:16px;font-weight:600}
tr.band td{background:var(--bx-bg);color:var(--ink)}
.note{border-left-color:var(--bx-line2);font-size:12px}.limits,.key,summary{font-size:12px}
.tag{font-size:10px;font-weight:500;letter-spacing:0;text-transform:none;padding:1px 6px;border-radius:4px}
.tag.ref{background:none;border:1px solid var(--bx-line2);color:var(--dim)}.tag.eng{background:none;border:1px solid rgba(76,155,255,.5);color:#8DBCFF}
.go{background:var(--k);color:#06111F;border-radius:6px}.use{background:transparent;color:var(--k);border-color:var(--bx-line2);border-radius:6px}tr.picked .use{background:var(--k);color:#06111F;border-color:var(--k)}
details code{background:var(--bx-field);color:var(--ink)}
.banner{background:var(--bx-panel)}details.enginebox{background:var(--bx-panel);border-color:var(--bx-line2)}details.ladder{border-top-color:var(--bx-line2)}details.market>summary{background:var(--bx-panel);border-color:var(--bx-line2)}details.market>summary h2{font-size:15px}details.ladder>summary,details.more>summary{font-size:inherit}
.engine input[type=url],.engine button{background:var(--bx-panel);color:var(--ink);border-color:var(--bx-line2);border-radius:6px}.engine label.mode{color:var(--ink)}
@media (max-width:760px){td.lbl,th:first-child,td.act,th.act{background:var(--bx-bg)}tr.atm td.lbl,tr.atm td.act{background:var(--bx-panel)}}
`;

export const CERIOUS: Brand = {
  id: "cerious",
  base: "/cerious",
  keyEnv: "CERIOUS_PAGE_KEY",
  name: "Cerious Systems",
  section: "Research and analytics",
  logo: CERIOUS_LOGO,
  theme: CERIOUS_THEME,
};

/** The shell's own rules: the bar with the mark, the tabs, the credit, the foot. The same under any brand; the colours come from the theme's variables. */
const SHELL_STYLE = `.bx-top,.bx-tabs,.bx-foot{max-width:var(--bx-w);margin:0 auto;padding-left:16px;padding-right:16px}
.bx-top{display:flex;align-items:center;gap:18px;padding-top:16px;padding-bottom:8px}
.bx-logo{display:block;line-height:0;flex:none}.bx-logo img{display:block;width:176px;height:auto;mix-blend-mode:screen}
.bx-sec{color:var(--bx-label);font-size:12px;font-weight:500;border-left:1px solid var(--bx-line2);padding:4px 0 4px 18px}
.bx-read{margin-left:auto;color:var(--dim);font-size:12px;text-align:right}
.bx-rule{border-bottom:1px solid var(--line)}
.bx-tabs{display:flex;align-items:center;gap:6px 26px;flex-wrap:wrap}
.bx-tabs a{display:inline-flex;align-items:center;min-height:42px;color:var(--bx-label);font-size:13px;font-weight:500;text-decoration:none;border-bottom:2px solid transparent;margin-bottom:-1px}
.bx-tabs a:hover{color:var(--ink)}.bx-tabs a[aria-current=page]{color:var(--ink);border-bottom-color:var(--k)}
.bx-by{margin-left:auto;display:inline-flex;align-items:center;gap:9px;color:var(--dim);font-size:12px;white-space:nowrap}.bx-by .mark{display:block;height:24px;width:auto;flex:none}
.bx-foot{display:flex;justify-content:space-between;gap:8px 20px;flex-wrap:wrap;padding-top:14px;padding-bottom:26px;color:var(--dim);font-size:12px;border-top:1px solid var(--line)}.bx-foot b{color:var(--ink);font-weight:600}
main{max-width:var(--bx-w);padding-top:16px}
@media (max-width:600px){.bx-logo img{width:120px}.bx-sec{display:none}.bx-tabs{gap:2px 16px}.bx-tabs a{font-size:12px;min-height:38px}.bx-by{width:100%;margin:0 0 8px}.bx-by .mark{height:20px}}
`;

export type BrandState = Brand & ({ key: string; off?: undefined; expiresAtMs?: number } | { key?: undefined; off: string; expiresAtMs?: undefined });

/** A date, a time to the minute or finer, and a zone: 2026-11-30T21:00:00Z, or 2026-11-30T16:00:00-05:00. */
const EXPIRES = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

/** When a key stops, in ms; undefined for no end; null for a time that cannot be read (no zone, no time, not a date). */
export function expiryMs(expires: string | undefined): number | undefined | null {
  const e = (expires ?? "").trim();
  if (!e) return undefined;
  if (!EXPIRES.test(e)) return null;
  const ms = Date.parse(e);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * On only with a key of its own: set, long enough, and not a key that opens something else on
 * the service. `expires` can only take away: a time that cannot be read is the pages off.
 */
export function brandState(brand: Brand, key: string | undefined, otherKeys: readonly string[], expires?: string): BrandState {
  const k = (key ?? "").trim();
  if (!k) return { ...brand, off: "its key is not set" };
  if (k.length < AUDIENCE_KEY_MIN) return { ...brand, off: `its key is shorter than ${AUDIENCE_KEY_MIN} characters` };
  if (otherKeys.includes(k)) return { ...brand, off: "its key is the same as another key of this service" };
  const end = expiryMs(expires);
  if (end === null) return { ...brand, off: "the time its key expires cannot be read: give a time with its zone, like 2026-11-30T21:00:00Z" };
  return end === undefined ? { ...brand, key: k } : { ...brand, key: k, expiresAtMs: end };
}

/** The brand as the environment sets it, checked against the service's own key and the key of every page made for one reader. */
export function brandFromEnv(brand: Brand, env: NodeJS.ProcessEnv = process.env): BrandState {
  const others = [env.BTC_CURVE_TOKEN, ...AUDIENCES.map((a) => env[a.keyEnv])].flatMap((k) => ((k ?? "").trim() ? [(k as string).trim()] : []));
  return brandState(brand, env[brand.keyEnv], others, env[`${brand.keyEnv}_EXPIRES`]);
}

/** True from the moment the key's end is reached. A key with no end never expires. */
export function brandExpired(brand: BrandState, nowMs: number): boolean {
  return brand.expiresAtMs !== undefined && nowMs >= brand.expiresAtMs;
}

/** What the health check says of the pages, naming no firm: on, on until a time, off and why. */
export function brandHealth(brand: BrandState, nowMs: number): string {
  if (!brand.key) return `off: ${brand.off}`;
  if (brand.expiresAtMs === undefined) return "on";
  const at = new Date(brand.expiresAtMs).toISOString();
  return brandExpired(brand, nowMs) ? `off: its key expired ${at}` : `on until ${at}`;
}

/** What the right key gets once it has expired. It carries no name, no mark and no market data. */
export const BRAND_EXPIRED_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>This link has expired</title><style>html,body{background:#0A0B0D;color:#E8ECF3;font:15px/1.5 Inter,"Segoe UI",system-ui,sans-serif;margin:0}main{max-width:520px;margin:18vh auto 0;padding:0 20px}h1{font-size:20px;margin:0 0 8px}p{color:#A7AEB9;margin:0}</style></head><body><main><h1>This link has expired</h1><p>It was open for a set time, and that time has passed. Ask whoever sent it for a new one.</p></main></body></html>`;

/** The path under the brand's address ("/" for the address itself), or null when the path is not the brand's. */
export function brandSub(brand: Brand, pathname: string): string | null {
  if (pathname !== brand.base && !pathname.startsWith(`${brand.base}/`)) return null;
  return pathname.slice(brand.base.length).replace(/\/+$/, "") || "/";
}

export function brandOpens(brand: BrandState, given: string | null): boolean {
  return Boolean(brand.key) && keyMatches(given, brand.key as string);
}

/** A tab's address, carrying the key and, in a frame, the mark that says so. */
export function brandHref(brand: BrandState, tab: BrandTab, embed = false): string {
  const t = BRAND_TABS.find((x) => x.id === tab) ?? BRAND_TABS[0];
  return `${brand.base}${t.path}?k=${encodeURIComponent(brand.key ?? "")}${embed ? "&embed=1" : ""}`;
}

const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);

const HEAD_END = "</head>";
const BODY_OPEN = "<body>";
const BODY_END = "</body>";

/**
 * A finished page of this service inside the brand's shell: the theme after the page's own
 * stylesheet, the bar and the tabs above its content, the foot below. `embed` leaves the bar
 * with the mark out, for a page shown in a frame inside the firm's own product, where the mark
 * is already on the screen; the tabs and the credit stay.
 *
 * The page must have one head and one body. A renderer that stops having them fails here, in
 * the open, and not as a page that silently lost its shell.
 */
export function brandWrap(html: string, brand: BrandState, here: BrandTab, opts: { embed?: boolean; only?: readonly BrandTab[]; labels?: Partial<Record<BrandTab, string>> } = {}): string {
  for (const mark of [HEAD_END, BODY_OPEN, BODY_END]) {
    if (html.split(mark).length !== 2) throw new Error(`brandWrap: the page does not have exactly one ${mark}`);
  }
  const embed = opts.embed === true;
  const tab = BRAND_TABS.find((x) => x.id === here) ?? BRAND_TABS[0];
  const label = (t: { id: BrandTab; label: string }): string => opts.labels?.[t.id] ?? t.label;
  const tabs = BRAND_TABS.filter((t) => !opts.only || opts.only.includes(t.id))
    .map((t) => `<a href="${esc(brandHref(brand, t.id, embed))}"${t.id === here ? ' aria-current="page"' : ""}>${esc(label(t))}</a>`)
    .join("");
  const top = embed
    ? ""
    : `<div class="bx-top" role="banner"><a class="bx-logo" href="${esc(brandHref(brand, opts.only?.[0] ?? "overview"))}"><img src="${brand.logo.dataUri}" width="${brand.logo.width}" height="${brand.logo.height}" alt="${esc(brand.name)}"></a><span class="bx-sec">${esc(brand.section)}</span><span class="bx-read">Live public market data. Read-only.</span></div>`;
  const shell = `${top}<div class="bx-rule"><nav class="bx-tabs" aria-label="${esc(brand.section)}">${tabs}<span class="bx-by">Analytics by ${LOCKUP_SVG}</span></nav></div>`;
  const foot = `<div class="bx-foot" role="contentinfo"><span>${esc(brand.name)} · ${esc(brand.section)} · <b>${BRAND_CREDIT}</b></span><span>Arithmetic over public order books. Nothing here places an order or recommends one.</span></div>`;
  const style = `<meta name="referrer" content="no-referrer"><style>:root{--bx-w:${tab.widthPx}px}\n${brand.theme}${SHELL_STYLE}</style>`;
  return html
    .replace(/<title>[\s\S]*?<\/title>/, () => `<title>${esc(brand.name)} · ${esc(label(tab))}</title>`)
    .replace(HEAD_END, () => `${style}${HEAD_END}`)
    .replace(BODY_OPEN, () => `<body class="bx bx-${esc(brand.id)}${embed ? " bx-embed" : ""}">${shell}`)
    .replace(BODY_END, () => `${foot}${BODY_END}`);
}

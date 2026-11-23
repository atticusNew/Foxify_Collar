/**
 * This service's market pages shown under another firm's name: its mark, its colours and type,
 * one line of tabs, and one line saying whose analytics they are. Made first for Cerious
 * Systems, to sit in a frame inside its own dashboard or to open on its own.
 *
 * What it is: a shell around pages that already exist (the BTC pairs, the BTC curve, the sports
 * board) and one short overview drawn from the same three reports. Nothing is computed for it
 * that the service did not already compute, and it reads nothing more.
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
 * The credit is part of the shell, not a setting: "Analytics by" and the Atticus lockup (the
 * word with the finch) beside the tabs, and the words "Analytics by Atticus" at the foot, on
 * every page, framed or not.
 */

import { AUDIENCES, AUDIENCE_KEY_MIN, keyMatches } from "../sportsVenues/audiences";
import { LOCKUP_SVG } from "./accessPage";
import { CERIOUS_LOGO } from "./brandCeriousLogo";

export type BrandTab = "overview" | "pairs" | "curve" | "sports";

export const BRAND_TABS: ReadonlyArray<{ id: BrandTab; label: string; path: string; widthPx: number }> = [
  { id: "overview", label: "Overview", path: "", widthPx: 1240 },
  { id: "pairs", label: "BTC pairs", path: "/pairs", widthPx: 1240 },
  { id: "curve", label: "BTC curve", path: "/curve", widthPx: 1120 },
  { id: "sports", label: "Sports", path: "/sports", widthPx: 1400 },
];

export const BRAND_CREDIT = "Analytics by Atticus";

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
 * Cerious Systems' look, read off its own site on 23 November 2026 (cerioustrading.com): the
 * near-black blue ground, the pale ink, the cyan and the magenta of its mark, hairlines in
 * slate, Arial, small capitals for labels. To be replaced by the stylesheet the firm sends.
 */
const CERIOUS_THEME = `:root{color-scheme:dark;--bx-bg:#00000b;--bx-panel:#07101c;--bx-field:#101d2b;--bx-label:#7ab5cc;--ink:#f1f3f8;--dim:#8e99aa;--line:#1d2333;--k:#00c9f4;--p:#e541cf;--m:#f7f9fc;--hot:#ff5c7a;--warm:#f2b04c;--ok:#35d6a0;--best:#06171a;--pick:#04182a}
html,body{background:var(--bx-bg)}body{color:var(--ink);font-family:Arial,Helvetica,sans-serif}
a{color:var(--k)}h1,h2,h3{font-weight:600}
th{color:var(--bx-label);font-size:11px;font-weight:700;text-transform:uppercase}
.strip,.kpis div,.kpis.now div,tr.sum td,tr.atm td,tr.game td{background:var(--bx-panel)}
tr.band td{background:var(--bx-bg);color:var(--ink)}
.note{border-left-color:#24506a}
.tag.ref{background:#131c2b;color:var(--dim)}.tag.eng{background:rgba(0,201,244,.12);color:var(--k)}
.go{background:var(--k);color:#00101a}.use{background:transparent;color:var(--k);border-color:#24506a}tr.picked .use{background:var(--k);color:#00101a;border-color:var(--k)}
details code{background:var(--bx-field);color:var(--ink)}
.engine input[type=url],.engine button{background:var(--bx-field);color:var(--ink);border-color:#344351}.engine label.mode{color:var(--ink)}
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
.bx-sec{color:var(--bx-label);font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.08em;border-left:1px solid var(--line);padding:4px 0 4px 18px}
.bx-read{margin-left:auto;color:var(--dim);font-size:12px;text-align:right}
.bx-rule{border-bottom:1px solid var(--line)}
.bx-tabs{display:flex;align-items:center;gap:6px 26px;flex-wrap:wrap}
.bx-tabs a{display:inline-flex;align-items:center;min-height:42px;color:#e6e8ef;font-size:12px;font-weight:700;text-transform:uppercase;text-decoration:none;border-bottom:2px solid transparent;margin-bottom:-1px}
.bx-tabs a:hover{color:#50ddfa}.bx-tabs a[aria-current=page]{color:#50ddfa;border-image:linear-gradient(90deg,var(--k),var(--p)) 1}
.bx-by{margin-left:auto;display:inline-flex;align-items:center;gap:9px;color:var(--dim);font-size:12px;white-space:nowrap}.bx-by .mark{display:block;height:24px;width:auto;flex:none}
.bx-foot{display:flex;justify-content:space-between;gap:8px 20px;flex-wrap:wrap;padding-top:14px;padding-bottom:26px;color:var(--dim);font-size:12px;border-top:1px solid var(--line)}.bx-foot b{color:var(--ink);font-weight:600}
main{max-width:var(--bx-w);padding-top:16px}
@media (max-width:600px){.bx-logo img{width:120px}.bx-sec{display:none}.bx-tabs{gap:2px 16px}.bx-tabs a{font-size:11px;min-height:38px}.bx-by{width:100%;margin:0 0 8px}.bx-by .mark{height:20px}}
`;

export type BrandState = Brand & ({ key: string; off?: undefined } | { key?: undefined; off: string });

/** On only with a key of its own: set, long enough, and not a key that opens something else on the service. */
export function brandState(brand: Brand, key: string | undefined, otherKeys: readonly string[]): BrandState {
  const k = (key ?? "").trim();
  if (!k) return { ...brand, off: "its key is not set" };
  if (k.length < AUDIENCE_KEY_MIN) return { ...brand, off: `its key is shorter than ${AUDIENCE_KEY_MIN} characters` };
  if (otherKeys.includes(k)) return { ...brand, off: "its key is the same as another key of this service" };
  return { ...brand, key: k };
}

/** The brand as the environment sets it, checked against the service's own key and the key of every page made for one reader. */
export function brandFromEnv(brand: Brand, env: NodeJS.ProcessEnv = process.env): BrandState {
  const others = [env.BTC_CURVE_TOKEN, ...AUDIENCES.map((a) => env[a.keyEnv])].flatMap((k) => ((k ?? "").trim() ? [(k as string).trim()] : []));
  return brandState(brand, env[brand.keyEnv], others);
}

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
export function brandWrap(html: string, brand: BrandState, here: BrandTab, opts: { embed?: boolean } = {}): string {
  for (const mark of [HEAD_END, BODY_OPEN, BODY_END]) {
    if (html.split(mark).length !== 2) throw new Error(`brandWrap: the page does not have exactly one ${mark}`);
  }
  const embed = opts.embed === true;
  const tab = BRAND_TABS.find((x) => x.id === here) ?? BRAND_TABS[0];
  const tabs = BRAND_TABS.map((t) => `<a href="${esc(brandHref(brand, t.id, embed))}"${t.id === here ? ' aria-current="page"' : ""}>${esc(t.label)}</a>`).join("");
  const top = embed
    ? ""
    : `<div class="bx-top" role="banner"><a class="bx-logo" href="${esc(brandHref(brand, "overview"))}"><img src="${brand.logo.dataUri}" width="${brand.logo.width}" height="${brand.logo.height}" alt="${esc(brand.name)}"></a><span class="bx-sec">${esc(brand.section)}</span><span class="bx-read">Live public market data. Read-only.</span></div>`;
  const shell = `${top}<div class="bx-rule"><nav class="bx-tabs" aria-label="${esc(brand.section)}">${tabs}<span class="bx-by">Analytics by ${LOCKUP_SVG}</span></nav></div>`;
  const foot = `<div class="bx-foot" role="contentinfo"><span>${esc(brand.name)} · ${esc(brand.section)} · <b>${BRAND_CREDIT}</b></span><span>Arithmetic over public order books. Nothing here places an order or recommends one.</span></div>`;
  const style = `<meta name="referrer" content="no-referrer"><style>:root{--bx-w:${tab.widthPx}px}\n${brand.theme}${SHELL_STYLE}</style>`;
  return html
    .replace(/<title>[\s\S]*?<\/title>/, () => `<title>${esc(brand.name)} · ${esc(tab.label)}</title>`)
    .replace(HEAD_END, () => `${style}${HEAD_END}`)
    .replace(BODY_OPEN, () => `<body class="bx bx-${esc(brand.id)}${embed ? " bx-embed" : ""}">${shell}`)
    .replace(BODY_END, () => `${foot}${BODY_END}`);
}

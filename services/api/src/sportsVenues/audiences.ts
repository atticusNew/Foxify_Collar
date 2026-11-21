/**
 * Pages with a key of their own. Each has its own address on the service and its own key, so
 * the key of one opens nothing else: not the service's own pages, not another entry's. The
 * service's own key does not open them either, and two entries may not share a key.
 *
 * Four kinds. "broker": the page made for one reader outside the company (prospectHtml.ts),
 * which shows results and holds back how they are produced. "exchange": the same for a reader
 * that owns the exchange its customers trade on (draftkingsHtml.ts, novigHtml.ts,
 * robinhoodHtml.ts, underdogHtml.ts), from that exchange's own public files. "internal": the full replay tables, the method and the lock card with its
 * order, for the company's own use; its key is never given to a reader. "first": a first look
 * (firstLookHtml.ts), the short page and the card sent to a reader not yet met, which name
 * none of the choices and rules the full pages do.
 *
 * A first look sits under /first and not under the full page's address, and has a key of its
 * own: a reader given it cannot reach the full page by changing the address, and the full
 * page's key does not open it.
 *
 * A new reader is a new entry here and a key in the environment. The words of prospectHtml.ts
 * are written for a broker onto Crypto.com's exchange, those of draftkingsHtml.ts for
 * DraftKings and DKeX, those of novigHtml.ts for Novig, those of robinhoodHtml.ts for Robinhood
 * and Rothera, those of underdogHtml.ts for Underdog and UDX; a reader of another kind needs
 * its own.
 */

import { timingSafeEqual } from "node:crypto";

export interface Audience {
  id: string;
  /** where the page sits on the service */
  base: string;
  /** the environment variable holding its key */
  keyEnv: string;
  /** who it is for, as the page says it */
  name: string;
  /** the name in running text */
  short: string;
  kind: "broker" | "exchange" | "internal" | "first";
}

export const AUDIENCES: readonly Audience[] = [
  { id: "prospect", base: "/prospect", keyEnv: "PROSPECT_PAGE_KEY", name: "Prospect Markets", short: "Prospect", kind: "broker" },
  { id: "internal", base: "/lockin", keyEnv: "LOCK_IN_INTERNAL_KEY", name: "Atticus", short: "Atticus", kind: "internal" },
  { id: "draftkings", base: "/draftkings", keyEnv: "DRAFTKINGS_PAGE_KEY", name: "DraftKings", short: "DraftKings", kind: "exchange" },
  { id: "novig", base: "/novig", keyEnv: "NOVIG_PAGE_KEY", name: "Novig", short: "Novig", kind: "exchange" },
  { id: "novig-first", base: "/first/novig", keyEnv: "NOVIG_FIRST_KEY", name: "Novig", short: "Novig", kind: "first" },
  { id: "draftkings-first", base: "/first/draftkings", keyEnv: "DRAFTKINGS_FIRST_KEY", name: "DraftKings", short: "DraftKings", kind: "first" },
  // made for no one reader: it goes to the exchange and to platforms that send their orders to it
  { id: "cryptocom-first", base: "/first/cryptocom", keyEnv: "CRYPTOCOM_FIRST_KEY", name: "", short: "", kind: "first" },
  { id: "robinhood", base: "/robinhood", keyEnv: "ROBINHOOD_PAGE_KEY", name: "Robinhood", short: "Robinhood", kind: "exchange" },
  { id: "robinhood-first", base: "/first/robinhood", keyEnv: "ROBINHOOD_FIRST_KEY", name: "Robinhood", short: "Robinhood", kind: "first" },
  // a first look only: there is no full page for Kalshi
  { id: "kalshi-first", base: "/first/kalshi", keyEnv: "KALSHI_FIRST_KEY", name: "Kalshi", short: "Kalshi", kind: "first" },
  { id: "underdog", base: "/underdog", keyEnv: "UNDERDOG_PAGE_KEY", name: "Underdog", short: "Underdog", kind: "exchange" },
  { id: "underdog-first", base: "/first/underdog", keyEnv: "UNDERDOG_FIRST_KEY", name: "Underdog", short: "Underdog", kind: "first" },
];

/** a key shorter than this can be guessed: the page stays off */
export const AUDIENCE_KEY_MIN = 16;

export type AudienceState = Audience & ({ key: string; off?: undefined } | { key?: undefined; off: string });

/** The page is on only with a key of its own: set, long enough, and not a key that opens something else on the service. */
export function audienceState(a: Audience, key: string | undefined, otherKeys: readonly string[]): AudienceState {
  const k = (key ?? "").trim();
  if (!k) return { ...a, off: "its key is not set" };
  if (k.length < AUDIENCE_KEY_MIN) return { ...a, off: `its key is shorter than ${AUDIENCE_KEY_MIN} characters` };
  if (otherKeys.includes(k)) return { ...a, off: "its key is the same as another key of this service" };
  return { ...a, key: k };
}

export function keyMatches(given: string | null, key: string): boolean {
  if (given === null) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(key);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** The audience a path belongs to, and the path under its base. */
export function audienceOf(states: readonly AudienceState[], pathname: string): { state: AudienceState; sub: string } | null {
  for (const state of states) {
    if (pathname === state.base || pathname.startsWith(`${state.base}/`)) return { state, sub: pathname.slice(state.base.length).replace(/\/$/, "") || "/" };
  }
  return null;
}

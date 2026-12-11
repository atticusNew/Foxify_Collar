/**
 * Limitless's own public list of game markets. Read in place of the partner's copy of the list
 * when the partner refuses that to the key this page holds, and beside it when the partner
 * answers (this list names each match's start; the partner's does not). Public market data: no
 * key, no account.
 *
 * Two kinds of market are read.
 *
 * GROUPED game markets (football: one group a game, one market for each team and one for the
 * draw, each a Yes and a No token). A child's Yes token is "this pick wins", so which outcome it
 * is can be read from its title. What comes back is the partner list's shape, with a child
 * titled the way the partner titles it ("UEFA NL, Belgium vs Italy: Belgium"), so the same
 * reader ties both to a game.
 *
 * SINGLE game markets on a winner, where the venue says in a field which side each token is
 * (NBA, NFL and UFC on 21 November 2026). Such a market carries metadata.outcomeLabels
 * {"0": "Buccaneers", "1": "Lions"}: label 0 is the Yes token and label 1 the No token. Checked
 * two ways that day: Buccaneers vs. Lions had Yes at 0.318 here while the market it is a copy of
 * (metadata.externalSlug, Polymarket's) had Buccaneers at 0.315; and a UFC fight already decided
 * had Yes at 0.0055 with its score against the fighter of label 0. A single market with no such
 * labels (esports, tennis, cricket that day) is left out: which side Yes is, is not guessed. One
 * that is not a winner market (a spread or a total can carry team names too) is left out as
 * well: it has to say it is a moneyline, and its two labels have to be its two sides.
 *
 * Read on 13 November 2026: GET /markets/active?tradeType=group&automationType=sports&page=N&limit=25
 * answers { data: [group], totalMarketsCount }, 25 a page at most, an empty page past the end.
 * A child carries the match's start (metadata.startMatchTimestampInUTC, in seconds) and its own
 * close (expirationTimestamp, in milliseconds), which is a day after the start on nearly all.
 * The partner's stream takes a child's own slug as the market id (27 books asked and 27 read on
 * 13 November 2026), so a slug here and a slug on the partner's list name the same market.
 *
 * Read on 21 November 2026: GET /markets/active?tradeType=clob&automationType=manual&page=N&limit=25
 * answers the single markets the venue lists by hand, 82 that day, 23 of them game winners with
 * labels. The partner's list carried the same games titled alike with outcomes "Yes" and "No",
 * no start and no side; whether its stream takes a single market's slug the way it takes a
 * child's shows on /healthz (books.byVenue.limitless) once such a game is on the board.
 */

import type { LimitlessGameMarket } from "./feed";

export const LIMITLESS_PUBLIC_HOST = "https://api.limitless.exchange";
const PAGE = 25;
const MAX_PAGES = 20;

interface PublicChild {
  title?: unknown;
  slug?: unknown;
  tokens?: { yes?: unknown; no?: unknown };
  expirationTimestamp?: unknown;
  expired?: unknown;
  metadata?: { startMatchTimestampInUTC?: unknown };
}
interface PublicGroup {
  title?: unknown;
  categories?: unknown;
  markets?: unknown;
}

const text = (v: unknown): string | null => (typeof v === "string" && v ? v : null);

/** One group of the venue's list as the markets the partner's list would carry for it. */
export function groupToMarkets(group: PublicGroup): LimitlessGameMarket[] {
  const game = text(group.title);
  if (!game || !Array.isArray(group.markets)) return [];
  const categories = Array.isArray(group.categories) ? group.categories.filter((c): c is string => typeof c === "string") : [];
  const out: LimitlessGameMarket[] = [];
  for (const child of group.markets as PublicChild[]) {
    const pick = text(child?.title);
    const slug = text(child?.slug);
    const yes = text(child?.tokens?.yes);
    const no = text(child?.tokens?.no);
    const closes = Number(child?.expirationTimestamp);
    // the match's start, in seconds, by the venue's own field
    const starts = Number(child?.metadata?.startMatchTimestampInUTC);
    if (!pick || !slug || !yes || !no || child.expired === true) continue;
    out.push({
      marketSlug: slug,
      title: `${game}: ${pick}`,
      // asked for as sports, so said to be sports whatever the venue's own label is
      categories: [...categories, "Sports"],
      ...(Number.isFinite(closes) && closes > 0 ? { expiresAt: new Date(closes).toISOString() } : {}),
      ...(Number.isFinite(starts) && starts > 0 ? { startsAt: new Date(starts * 1000).toISOString() } : {}),
      outcomes: [{ name: "Yes", tokenId: yes }, { name: "No", tokenId: no }],
    });
  }
  return out;
}

interface PublicSingle {
  title?: unknown;
  slug?: unknown;
  categories?: unknown;
  marketType?: unknown;
  tokens?: { yes?: unknown; no?: unknown };
  expirationTimestamp?: unknown;
  expired?: unknown;
  metadata?: Record<string, unknown> | null;
}

const same = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * A single market of the venue's list as the market the partner's list would carry for it, its
 * two outcomes named for the two sides; null unless it is a winner market on a game whose sides
 * the venue names in a field (see the note at the top).
 */
export function singleToMarket(single: PublicSingle): LimitlessGameMarket | null {
  const title = text(single?.title);
  const slug = text(single?.slug);
  const yes = text(single?.tokens?.yes);
  const no = text(single?.tokens?.no);
  const meta = single?.metadata;
  if (!title || !slug || !yes || !no || !meta || single.expired === true) return null;
  if (single.marketType !== undefined && single.marketType !== "single") return null;
  const labels = meta.outcomeLabels as Record<string, unknown> | null | undefined;
  const first = text(labels?.["0"])?.trim();
  const second = text(labels?.["1"])?.trim();
  if (!first || !second || same(first, second) || Object.keys(labels ?? {}).length !== 2) return null;
  // a winner market by the venue's own word: "nbaMoneyline": true, or binaryMarketType "moneyline"
  const winner = meta.binaryMarketType === "moneyline" || Object.entries(meta).some(([k, v]) => /moneyline$/i.test(k) && v === true);
  if (!winner) return null;
  // and its two labels are its two sides, as the venue names them
  const home = text(meta.homeTeam);
  const away = text(meta.awayTeam);
  if (!home || !away || !((same(first, home) && same(second, away)) || (same(first, away) && same(second, home)))) return null;
  const starts = Number(meta.startMatchTimestampInUTC);
  if (!Number.isFinite(starts) || starts <= 0) return null;
  const closes = Number(single.expirationTimestamp);
  const categories = Array.isArray(single.categories) ? single.categories.filter((c): c is string => typeof c === "string") : [];
  return {
    marketSlug: slug,
    title,
    categories: [...categories, "Sports"],
    ...(Number.isFinite(closes) && closes > 0 ? { expiresAt: new Date(closes).toISOString() } : {}),
    startsAt: new Date(starts * 1000).toISOString(),
    sides: [first, second],
    outcomes: [{ name: first, tokenId: yes }, { name: second, tokenId: no }],
  };
}

export interface LimitlessPublicOptions {
  fetchImpl?: typeof fetch;
  host?: string;
  pauseMs?: number;
  timeoutMs?: number;
  /** told when the single markets could not be read: the grouped ones are returned without them */
  onPartial?: (why: string) => void;
}

async function readPages(query: string, opts: LimitlessPublicOptions, each: (entry: unknown) => void): Promise<void> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const host = (opts.host ?? LIMITLESS_PUBLIC_HOST).replace(/\/+$/, "");
  let seen = 0;
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    if (page > 1 && opts.pauseMs !== 0) await new Promise((res) => setTimeout(res, opts.pauseMs ?? 300));
    const r = await fetchImpl(`${host}/markets/active?${query}&page=${page}&limit=${PAGE}`, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(opts.timeoutMs ?? 15_000) });
    if (!r.ok) throw new Error(`Limitless public list ${r.status}`);
    const body = (await r.json()) as { data?: unknown; totalMarketsCount?: unknown };
    const entries = Array.isArray(body?.data) ? (body.data as unknown[]) : [];
    if (!entries.length) break;
    for (const e of entries) each(e);
    seen += entries.length;
    const total = Number(body.totalMarketsCount);
    if (Number.isFinite(total) && seen >= total) break;
  }
}

/** The single winner markets whose sides the venue names. */
export async function readLimitlessPublicSingles(opts: LimitlessPublicOptions = {}): Promise<LimitlessGameMarket[]> {
  const out: LimitlessGameMarket[] = [];
  await readPages("tradeType=clob&automationType=manual", opts, (e) => {
    const m = singleToMarket(e as PublicSingle);
    if (m) out.push(m);
  });
  return out;
}

/**
 * Both kinds. The grouped markets are the list: when they are not read this throws. The single
 * ones are read after them, and when they are not read the grouped ones are returned alone and
 * `onPartial` is told why.
 */
export async function readLimitlessPublicGames(opts: LimitlessPublicOptions = {}): Promise<LimitlessGameMarket[]> {
  const out: LimitlessGameMarket[] = [];
  await readPages("tradeType=group&automationType=sports", opts, (g) => out.push(...groupToMarkets(g as PublicGroup)));
  try {
    if (opts.pauseMs !== 0) await new Promise((res) => setTimeout(res, opts.pauseMs ?? 300));
    const seen = new Set(out.map((m) => m.marketSlug));
    for (const m of await readLimitlessPublicSingles(opts)) if (!seen.has(m.marketSlug)) out.push(m);
  } catch (err) {
    opts.onPartial?.(`Limitless's single game markets were not read (${String(err instanceof Error ? err.message : err).slice(0, 120)}): its games listed that way are left off until the next catalog read`);
  }
  return out;
}

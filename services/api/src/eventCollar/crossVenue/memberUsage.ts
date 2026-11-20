/**
 * USAGE of the hosted member page, for the operator: who came, what they did, what it came to.
 *
 * Everything here is read from what the service already keeps for other reasons. Nothing new is
 * collected and nothing is written:
 *
 *   the members' locks       each member's own ledger (route member_sale): the shape picked, when,
 *                            the fills, how it ended
 *   the members' buys        member-buys.jsonl (memberBuy.ts)
 *   the terms acceptances    terms-acceptances.jsonl (termsAcceptance.ts)
 *   the connections          the token store, as it stands now (memberApp.ts)
 *
 * So the page's privacy notice stands as written: no visit is counted and no browser is tracked.
 * What that leaves out is said on the page: someone who opened the page and never connected is
 * not seen at all, and someone who connected, did nothing and disconnected is not remembered.
 *
 * A person is the page's alias for them (m-<hex>), never a venue id, a handle or a name. Lines
 * under any other holder (the shared key, a holder key) are not the hosted page's and are left
 * out, counted once so the totals can be reconciled.
 *
 * Money is whole cents and sizes are whole hundredths of a contract, summed as integers. A day is
 * a US Eastern day, since a game night runs past midnight UTC.
 */

import { contractHundredths, type ProtectionTier } from "./types";

/** the hosted page's alias for a member */
export const MEMBER_ALIAS = /^m-[0-9a-f]{16}$/;

/** One member lock, as the usage figures need it. */
export interface UsageLock {
  holder: string;
  at: string;
  ticker: string;
  league: string;
  /** game start (a combo: its last leg) */
  eventTimeIso: string;
  status: "open" | "settled" | "void" | "closed";
  tier?: ProtectionTier;
  /** what the member paid per $1 of payout, cents, when the venue said */
  entryCents?: number;
  result?: "yes" | "no";
  protectedCents?: number;
  nakedCents?: number;
  closedAt?: string;
  closeNetCents?: number | null;
  combo?: boolean;
  /** contracts in $1 units, to the hundredth */
  lockedContracts: number;
  ridingContracts: number;
  requestedContracts: number;
  /** what the lock's fills paid, cents, before the venue's fee */
  cashNowCents: number;
  feeCents?: number;
  /** the buy-back when the member left early */
  backCostCents?: number;
  backFeeCents?: number;
}

export interface UsageBuy {
  holder: string;
  at: string;
  ticker: string;
  league: string;
  boughtContracts: number;
  costCents: number;
  feeCents?: number;
}

export interface UsageInput {
  nowIso: string;
  locks: readonly UsageLock[];
  buys: readonly UsageBuy[];
  terms: ReadonlyArray<{ holder: string; at: string }>;
  connected: ReadonlyArray<{ member: string; since: string }>;
  /** only what happened on or after this US Eastern day (YYYY-MM-DD) */
  fromDay?: string | null;
  /** aliases left out of every figure: the team's own accounts */
  exclude?: readonly string[];
  /** how many days the by-day table carries */
  days?: number;
}

export interface UsageDay {
  day: string;
  /** members whose first line of any kind is on this day */
  newPeople: number;
  /** members who bought, locked or left early on this day */
  active: number;
  buys: number;
  buyCents: number;
  locks: number;
  cashOutCents: number;
  left: number;
}

export interface UsageMember {
  member: string;
  firstAt: string;
  lastAt: string;
  connected: boolean;
  terms: boolean;
  buys: number;
  locks: number;
  left: number;
  activeDays: number;
  /** what their orders from this page came to on the venue, cents */
  volumeCents: number;
}

export interface MemberUsage {
  at: string;
  fromDay: string | null;
  excluded: string[];
  /** lines under a holder that is not a page alias: not counted anywhere below */
  notThePage: { locks: number; buys: number };
  people: {
    /** anyone with a line of any kind in the period */
    known: number;
    /** connected at this moment, whenever they first connected */
    connectedNow: number;
    acceptedTerms: number;
    bought: number;
    locked: number;
    lockedAgain: number;
    /** bought or locked */
    traded: number;
    /** bought, locked or left early on two or more days */
    cameBack: number;
  };
  /** whole percents, half up; null when there is nothing to divide by */
  rates: { lockedOfKnown: number | null; lockedOfTraded: number | null; lockedAgainOfLocked: number | null; cameBackOfTraded: number | null; buysLocked: number | null };
  /** what the page's orders came to on the venue: every buy, every lock's fills, every buy-back */
  volume: { orders: number; buyCents: number; lockCents: number; backCents: number; totalCents: number; feeCents: number };
  buys: { count: number; contracts: number; costCents: number; /** bought here and later locked by the same member */ lockedAfter: number };
  locks: {
    count: number;
    open: number;
    settled: number;
    left: number;
    voided: number;
    combos: number;
    byShape: { wide: number; balanced: number; tight: number; unknown: number };
    /** against the game's start; a combo has no single start */
    timing: { before: number; during: number; unknown: number };
    /** the price the lock filled at against what the member paid */
    standing: { ahead: number; behind: number; level: number; unknown: number };
    cashOutCents: number;
    medianCashCents: number | null;
    /** contracts locked of contracts held, across every lock */
    sharePercent: number | null;
    partial: number;
  };
  /** the locks that have ended, against riding every ticket out */
  outcomes: { losses: number; keptCents: number; wins: number; gaveUpCents: number; left: number; leftNetCents: number; netCents: number };
  /** members by how many times they bought, locked or left early */
  depth: { none: number; one: number; twoToFour: number; fivePlus: number };
  byDay: UsageDay[];
  byLeague: Array<{ league: string; buys: number; buyCents: number; locks: number; cashOutCents: number }>;
  members: UsageMember[];
}

const ET_DAY = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" });

/** The US Eastern day an instant falls on, YYYY-MM-DD; null when the instant cannot be read. */
export function etDayOf(iso: string): string | null {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  const parts = ET_DAY.formatToParts(new Date(ms));
  const get = (t: string): string => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

/** A day as an operator types it: YYYY-MM-DD and a real date; anything else is null. */
export function parseUsageDay(raw: string | null | undefined): string | null {
  const s = (raw ?? "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const ms = Date.parse(`${s}T12:00:00Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === s ? s : null;
}

/** Aliases as an operator types them, comma or space separated; only real page aliases are kept. */
export function parseUsageExclude(raw: string | null | undefined): string[] {
  return [...new Set((raw ?? "").split(/[\s,]+/).map((s) => s.trim().toLowerCase()).filter((s) => MEMBER_ALIAS.test(s)))].sort();
}

/** a over b as a whole percent, half up */
const percent = (a: number, b: number): number | null => (b > 0 ? Math.floor((a * 200 + b) / (2 * b)) : null);

const medianOf = (values: number[]): number | null => {
  if (values.length === 0) return null;
  const s = values.slice().sort((x, y) => x - y);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[mid] : Math.floor((s[mid - 1] + s[mid]) / 2);
};

export function memberUsage(input: UsageInput): MemberUsage {
  const exclude = new Set(input.exclude ?? []);
  const fromDay = input.fromDay ?? null;
  const isPage = (holder: string): boolean => MEMBER_ALIAS.test(holder);
  const counted = (holder: string): boolean => isPage(holder) && !exclude.has(holder);
  const inPeriod = (iso: string): boolean => {
    const d = etDayOf(iso);
    return d !== null && (fromDay === null || d >= fromDay);
  };

  // the first line of any kind each member has, over everything kept: "new" means new, whatever period is asked for
  const firstEver = new Map<string, string>();
  const seeEver = (holder: string, iso: string): void => {
    if (!counted(holder) || etDayOf(iso) === null) return;
    const had = firstEver.get(holder);
    if (!had || Date.parse(iso) < Date.parse(had)) firstEver.set(holder, iso);
  };
  for (const c of input.connected) seeEver(c.member, c.since);
  for (const t of input.terms) seeEver(t.holder, t.at);
  for (const b of input.buys) seeEver(b.holder, b.at);
  for (const l of input.locks) seeEver(l.holder, l.at);

  const locks = input.locks.filter((l) => counted(l.holder) && inPeriod(l.at));
  const buys = input.buys.filter((b) => counted(b.holder) && inPeriod(b.at));
  const terms = input.terms.filter((t) => counted(t.holder) && inPeriod(t.at));
  const connected = input.connected.filter((c) => counted(c.member));
  // a leave belongs to the day it was made, which can be after the lock's
  const leaves = input.locks.filter((l) => counted(l.holder) && l.status === "closed" && l.closedAt && inPeriod(l.closedAt));

  interface Seen {
    firstMs: number;
    lastMs: number;
    connected: boolean;
    terms: boolean;
    buys: number;
    locks: number;
    left: number;
    days: Set<string>;
    volumeCents: number;
  }
  const seen = new Map<string, Seen>();
  const see = (holder: string, iso: string): Seen => {
    const ms = Date.parse(iso);
    let s = seen.get(holder);
    if (!s) {
      s = { firstMs: ms, lastMs: ms, connected: false, terms: false, buys: 0, locks: 0, left: 0, days: new Set(), volumeCents: 0 };
      seen.set(holder, s);
    }
    if (ms < s.firstMs) s.firstMs = ms;
    if (ms > s.lastMs) s.lastMs = ms;
    return s;
  };
  for (const c of connected) if (inPeriod(c.since)) see(c.member, c.since).connected = true;
  for (const t of terms) see(t.holder, t.at).terms = true;

  const days = new Map<string, { active: Set<string>; buys: number; buyCents: number; locks: number; cashOutCents: number; left: number }>();
  const dayOf = (iso: string) => {
    const d = etDayOf(iso) as string;
    let row = days.get(d);
    if (!row) {
      row = { active: new Set(), buys: 0, buyCents: 0, locks: 0, cashOutCents: 0, left: 0 };
      days.set(d, row);
    }
    return { d, row };
  };
  const leagues = new Map<string, { buys: number; buyCents: number; locks: number; cashOutCents: number }>();
  const leagueOf = (league: string) => {
    const k = league || "other";
    let row = leagues.get(k);
    if (!row) {
      row = { buys: 0, buyCents: 0, locks: 0, cashOutCents: 0 };
      leagues.set(k, row);
    }
    return row;
  };

  let buyCents = 0;
  let buyHundredths = 0;
  let feeCents = 0;
  let lockedAfter = 0;
  for (const b of buys) {
    const s = see(b.holder, b.at);
    const { d, row } = dayOf(b.at);
    s.buys += 1;
    s.days.add(d);
    s.volumeCents += b.costCents;
    row.active.add(b.holder);
    row.buys += 1;
    row.buyCents += b.costCents;
    const lg = leagueOf(b.league);
    lg.buys += 1;
    lg.buyCents += b.costCents;
    buyCents += b.costCents;
    buyHundredths += contractHundredths(b.boughtContracts);
    feeCents += b.feeCents ?? 0;
    // the same member locked the side they bought here, at or after the buy
    if (input.locks.some((l) => l.holder === b.holder && l.ticker === b.ticker && Date.parse(l.at) >= Date.parse(b.at))) lockedAfter += 1;
  }

  const shape = { wide: 0, balanced: 0, tight: 0, unknown: 0 };
  const timing = { before: 0, during: 0, unknown: 0 };
  const standing = { ahead: 0, behind: 0, level: 0, unknown: 0 };
  const status = { open: 0, settled: 0, left: 0, voided: 0 };
  const cash: number[] = [];
  let lockCents = 0;
  let lockedHundredths = 0;
  let heldHundredths = 0;
  let partial = 0;
  let combos = 0;
  const outcomes = { losses: 0, keptCents: 0, wins: 0, gaveUpCents: 0, left: 0, leftNetCents: 0, netCents: 0 };
  for (const l of locks) {
    const s = see(l.holder, l.at);
    const { d, row } = dayOf(l.at);
    s.locks += 1;
    s.days.add(d);
    s.volumeCents += l.cashNowCents;
    row.active.add(l.holder);
    row.locks += 1;
    row.cashOutCents += l.cashNowCents;
    const lg = leagueOf(l.league);
    lg.locks += 1;
    lg.cashOutCents += l.cashNowCents;
    lockCents += l.cashNowCents;
    feeCents += l.feeCents ?? 0;
    cash.push(l.cashNowCents);
    lockedHundredths += contractHundredths(l.lockedContracts);
    heldHundredths += contractHundredths(l.lockedContracts) + contractHundredths(l.ridingContracts);
    if (l.requestedContracts > l.lockedContracts) partial += 1;
    if (l.combo) combos += 1;
    if (l.tier === "wide" || l.tier === "balanced" || l.tier === "tight") shape[l.tier] += 1;
    else shape.unknown += 1;
    const startMs = Date.parse(l.eventTimeIso);
    if (l.combo || !Number.isFinite(startMs)) timing.unknown += 1;
    else if (Date.parse(l.at) < startMs) timing.before += 1;
    else timing.during += 1;
    const lockedH = contractHundredths(l.lockedContracts);
    if (l.entryCents === undefined || l.combo || lockedH <= 0) standing.unknown += 1;
    else {
      // what the locked contracts brought in against what they cost, both in hundredths of a cent, so nothing is divided
      const fill = l.cashNowCents * 100;
      const paid = l.entryCents * lockedH;
      if (fill > paid) standing.ahead += 1;
      else if (fill < paid) standing.behind += 1;
      else standing.level += 1;
    }
    if (l.status === "open") status.open += 1;
    else if (l.status === "void") status.voided += 1;
    else if (l.status === "closed") status.left += 1;
    else {
      status.settled += 1;
      if (l.protectedCents !== undefined && l.result === "no") {
        outcomes.losses += 1;
        outcomes.keptCents += l.protectedCents;
      } else if (l.protectedCents !== undefined && l.result === "yes") {
        outcomes.wins += 1;
        outcomes.gaveUpCents += Math.max(0, (l.nakedCents ?? 0) - l.protectedCents);
      }
    }
  }

  let backCents = 0;
  for (const l of leaves) {
    const at = l.closedAt as string;
    const s = see(l.holder, at);
    const { d, row } = dayOf(at);
    s.left += 1;
    s.days.add(d);
    s.volumeCents += l.backCostCents ?? 0;
    row.active.add(l.holder);
    row.left += 1;
    backCents += l.backCostCents ?? 0;
    feeCents += l.backFeeCents ?? 0;
    outcomes.left += 1;
    outcomes.leftNetCents += l.closeNetCents ?? 0;
  }
  outcomes.netCents = outcomes.keptCents - outcomes.gaveUpCents + outcomes.leftNetCents;

  const people = [...seen.values()];
  const bought = people.filter((s) => s.buys > 0).length;
  const locked = people.filter((s) => s.locks > 0).length;
  const lockedAgain = people.filter((s) => s.locks > 1).length;
  const traded = people.filter((s) => s.buys > 0 || s.locks > 0).length;
  const cameBack = people.filter((s) => s.days.size > 1).length;
  const actions = (s: Seen): number => s.buys + s.locks + s.left;

  // the by-day table: the last `days` US Eastern days up to today, quiet days included, newest first
  const span = Math.max(1, Math.min(input.days ?? 14, 366));
  const nowMs = Date.parse(input.nowIso);
  const wanted: string[] = [];
  for (let i = 0; wanted.length < span && i < span + 2; i++) {
    const d = etDayOf(new Date(nowMs - i * 86_400_000).toISOString());
    if (d && !wanted.includes(d) && (fromDay === null || d >= fromDay)) wanted.push(d);
  }
  const newOn = new Map<string, number>();
  for (const iso of firstEver.values()) {
    const d = etDayOf(iso) as string;
    newOn.set(d, (newOn.get(d) ?? 0) + 1);
  }
  const byDay: UsageDay[] = wanted.map((day) => {
    const row = days.get(day);
    return { day, newPeople: newOn.get(day) ?? 0, active: row?.active.size ?? 0, buys: row?.buys ?? 0, buyCents: row?.buyCents ?? 0, locks: row?.locks ?? 0, cashOutCents: row?.cashOutCents ?? 0, left: row?.left ?? 0 };
  });

  const connectedNow = new Set(connected.map((c) => c.member));
  const termsEver = new Set(input.terms.filter((t) => counted(t.holder)).map((t) => t.holder));
  return {
    at: input.nowIso,
    fromDay,
    excluded: [...exclude].sort(),
    notThePage: { locks: input.locks.filter((l) => !isPage(l.holder)).length, buys: input.buys.filter((b) => !isPage(b.holder)).length },
    people: { known: people.length, connectedNow: connectedNow.size, acceptedTerms: people.filter((s) => s.terms).length, bought, locked, lockedAgain, traded, cameBack },
    rates: {
      lockedOfKnown: percent(locked, people.length),
      lockedOfTraded: percent(locked, traded),
      lockedAgainOfLocked: percent(lockedAgain, locked),
      cameBackOfTraded: percent(cameBack, traded),
      buysLocked: percent(lockedAfter, buys.length),
    },
    volume: { orders: buys.length + locks.length + leaves.length, buyCents, lockCents, backCents, totalCents: buyCents + lockCents + backCents, feeCents },
    buys: { count: buys.length, contracts: buyHundredths / 100, costCents: buyCents, lockedAfter },
    locks: {
      count: locks.length,
      open: status.open,
      settled: status.settled,
      left: status.left,
      voided: status.voided,
      combos,
      byShape: shape,
      timing,
      standing,
      cashOutCents: lockCents,
      medianCashCents: medianOf(cash),
      sharePercent: percent(lockedHundredths, heldHundredths),
      partial,
    },
    outcomes,
    depth: {
      none: people.filter((s) => actions(s) === 0).length,
      one: people.filter((s) => actions(s) === 1).length,
      twoToFour: people.filter((s) => actions(s) >= 2 && actions(s) <= 4).length,
      fivePlus: people.filter((s) => actions(s) >= 5).length,
    },
    byDay,
    byLeague: [...leagues.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([league, r]) => ({ league, ...r })),
    members: [...seen.entries()]
      .map(([member, s]) => ({
        member,
        firstAt: new Date(s.firstMs).toISOString(),
        lastAt: new Date(s.lastMs).toISOString(),
        connected: connectedNow.has(member),
        terms: termsEver.has(member),
        buys: s.buys,
        locks: s.locks,
        left: s.left,
        activeDays: s.days.size,
        volumeCents: s.volumeCents,
      }))
      .sort((a, b) => b.lastAt.localeCompare(a.lastAt) || a.member.localeCompare(b.member)),
  };
}

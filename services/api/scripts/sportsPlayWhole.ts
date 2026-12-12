/**
 * The play record on a disk, worked whole and printed as text: the sportsbooks beside the
 * venues (playRef.ts) and the fair price tested (playFair.ts), over every game file in a
 * directory. Read-only: it reads files and prints.
 *
 *   npx tsx scripts/sportsPlayWhole.ts <dir of .play.jsonl files> [weights, as kalshi:3,novig:1]
 */

import { FAIR_RULES, PLAY_WHOLE_RULES, fairWeightsFrom, playWhole, summariseFair, type FairRow } from "../src/sportsVenues/playFair";
import { listPlayFiles, readPlayFile } from "../src/sportsVenues/playRecord";
import { summariseRef } from "../src/sportsVenues/playRef";
import { PLAY_RULES, type PlayParts } from "../src/sportsVenues/playReplay";

const dir = process.argv[2];
if (!dir) {
  console.error("usage: npx tsx scripts/sportsPlayWhole.ts <dir of .play.jsonl files> [weights]");
  process.exit(2);
}
const weights = process.argv[3] ? fairWeightsFrom(process.argv[3]) : null;
if (process.argv[3] && !weights) {
  console.error(`weights "${process.argv[3]}" do not read: venue:number, commas between`);
  process.exit(2);
}
const more = weights ? { ...PLAY_WHOLE_RULES, fair: { ...FAIR_RULES, ways: [...FAIR_RULES.ways, "weights" as const], weights } } : PLAY_WHOLE_RULES;

const n = (x: number | null | undefined, places = 2): string => (x === null || x === undefined ? "n/a" : x.toFixed(places));
const pad = (s: string | number, w: number): string => String(s).padEnd(w);
const table = (head: string[], rows: Array<Array<string | number>>): void => {
  const w = head.map((h, i) => Math.max(h.length, ...rows.map((r) => String(r[i] ?? "").length)) + 2);
  console.log(head.map((h, i) => pad(h, w[i])).join(""));
  for (const r of rows) console.log(r.map((c, i) => pad(c, w[i])).join(""));
};

const parts: PlayParts[] = [];
console.log(`The play record in ${dir}\n`);
for (const f of listPlayFiles(dir).sort((a, b) => a.name.localeCompare(b.name))) {
  const t0 = Date.now();
  const g = readPlayFile(f);
  if (!g) continue;
  const p = playWhole(g, PLAY_RULES, more);
  parts.push(p);
  console.log(`${pad(f.name, 44)} worked in ${pad(`${Date.now() - t0} ms`, 9)} books ${p.ref ? p.ref.books.length : 0}  jumps ${p.jumps.length}  moments before ${p.fair?.moments.before ?? 0}, in play ${p.fair?.moments.play ?? 0}`);
}

const ref = summariseRef(parts, more.ref);
console.log(`\n== THE SPORTSBOOKS BESIDE THE VENUES ==\n${ref.games} of ${ref.of} games hold a sportsbook price. Margin taken out by: ${ref.how}.`);
if (ref.books.length) {
  table(
    ["book", "games", "prices", "by stream", "feed reads it every ms", "on board", "margin c", "ways apart c", "less venues c", "size c"],
    ref.books.map((b) => [b.book, b.games, b.prices, b.stream, n(b.gapMs, 0), n(b.onBoardShare), n(b.marginCents), n(b.waysApartCents), n(b.vsVenuesCents), n(b.vsVenuesAbsCents)]),
  );
  console.log("\nWho moved first (a jump is the venues' middle moving and staying moved; a book is timed by its first word of the move: off its board, or its price past halfway; a book is first of a venue only before the venue began to move; a venue is first of a book when ahead at both ends; each by more than the other's gap):");
  table(
    ["book", "jumps seen", "made", "first word timed", "before any venue began", "by more than the read gap", "first word less the first venue's ms", "off board for the move", "that less the first venue's ms", "off board first", "by ms", "then off board for ms", "off board already", "owing the move before"],
    ref.books.map((b) => [b.book, b.jumps.seen, b.jumps.made, b.jumps.timed, b.jumps.first, b.jumps.firstClear, n(b.jumps.behindFirstMs, 0), b.jumps.offTimed, n(b.jumps.offBehindFirstMs, 0), b.jumps.offFirst, n(b.jumps.offAheadMs, 0), n(b.jumps.offForMs, 0), b.jumps.offAlready, b.jumps.owed]),
  );
  console.log("");
  table(
    ["book and venue", "jumps both made", "book first (before the venue began)", "venue first (began first and past halfway first)", "too close", "venue behind the book's first word ms"],
    ref.books.flatMap((b) => b.pairs.map((p) => [`${b.book} / ${p.venue}`, p.both, p.bookFirst, p.venueFirst, p.tooClose, n(p.venueBehindMs, 0)])),
  );
}
for (const note of ref.notes) console.log(`note: ${note}`);

const fair = summariseFair(parts);
console.log(`\n== THE FAIR PRICE, TESTED ==\n${fair.games} games; moments before the start ${fair.moments.before}, in play ${fair.moments.play}.`);
const first = (rows: FairRow[]): void =>
  table(
    ["way or source", "against", "games", ...rows[0].at.flatMap((a) => [`${a.horizonMs / 1000}s closed`, "+/-", "toward c", "+/-", "apart"])],
    rows.map((r) => [r.source, r.target, r.games, ...r.at.flatMap((a) => [n(a.closed, 3), n(a.closedSe, 3), n(a.towardCents), n(a.towardSe), a.apart])]),
  );
for (const phase of ["play", "before"] as const) {
  const rows = fair.rows.filter((r) => r.phase === phase);
  if (!rows.length) continue;
  console.log(`\n${phase === "play" ? "In play" : "Before the start"}: the share of the distance to the way's price the venue's middle then covered, and how far it moved toward it when a cent or more apart`);
  first(rows);
}
if (fair.results.length) {
  console.log("\nAgainst the result (mean squared miss; lower is better; `less` under zero by twice its +/- is a way that says the result better than the venue's own middle):");
  table(["way or source", "against", "games", "moments", "way", "own", "less", "+/-"], fair.results.map((r) => [r.source, r.target, r.games, r.moments, n(r.way, 4), n(r.own, 4), n(r.less, 4), n(r.lessSe, 4)]));
}
if (fair.trades.length) {
  console.log("\nAs a trade (the signal rule with each way as the fair price; marks in cents a contract after the fee):");
  const hs = fair.rules?.horizonsMs ?? [];
  table(
    ["way or source", "kind", "signals", "delay ms", "known", "filled", ...hs.flatMap((h) => [`to fair ${h / 1000}s`, "+/-"]), ...hs.flatMap((h) => [`to exit ${h / 1000}s`, "+/-"]), "to result", "+/-", "n"],
    fair.trades.flatMap((t) => t.byDelay.map((d) => [t.source, t.kind, t.count, d.delayMs, d.known, d.filled, ...hs.flatMap((_, i) => [n(d.toFairCents[i]), n(d.toFairSe[i])]), ...hs.flatMap((_, i) => [n(d.toExitCents[i]), n(d.toExitSe[i])]), n(t.result.meanCents), n(t.result.seCents), t.result.count])),
  );
}
console.log("\nWhat it says so far:");
for (const line of fair.reading) console.log(`- ${line}`);

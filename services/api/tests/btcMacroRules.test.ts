/**
 * The rule sheet's numbers (src/btcCurve/macro/rules.ts): a partner's own stop numbers are
 * blank until they are given, each is taken from the narrowest key that gives it, and one
 * that cannot be read is left blank and named, never filled in.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { KILL_NOTE_MAX, KillBook, NO_KILL_NUMBERS, STANDING_RULES, killWords } from "../src/btcCurve/macro/rules";

test("stop numbers: blank until given, in the feed and in words", () => {
  for (const raw of [undefined, "", "   "]) {
    const book = new KillBook(raw);
    assert.deepEqual([book.keys, book.problems, book.of("sp500", "hourly", "KXINXU")], [0, [], { kill: NO_KILL_NUMBERS, set: false }]);
  }
  assert.deepEqual(killWords(NO_KILL_NUMBERS, "____"), {
    jump: "Pull when the price moves ____ inside ____.",
    levels: "With orders resting at ____ prices, pull the rest once ____ have been taken.",
    pulls: "What is pulled: ____.",
    note: null,
  });
  assert.ok(STANDING_RULES.length >= 4 && STANDING_RULES.every((line) => !/[\u2013\u2014]/.test(line)));
});

test("stop numbers: each from the narrowest key that gives it, and said in plain words", () => {
  const book = new KillBook(
    JSON.stringify({
      default: { jump: "10 cents", within: "250 us", levels: "2 of 3", pulls: "both" },
      nasdaq100: { jump: "4 ticks", within: "1 ms" },
      "sp500.hourly": { within: "90 ns" },
      KXINXU: { pulls: "hedge", note: "nothing resting inside the last five minutes" },
    }),
  );
  assert.deepEqual([book.keys, book.problems], [4, []]);
  assert.deepEqual(book.of("gold", "daily", "KXGOLDD"), { kill: { jump: { value: 10, unit: "cents" }, within: { value: 250, unit: "us" }, levels: { resting: 3, taken: 2 }, pulls: "both", note: null }, set: true });
  assert.deepEqual(book.of("nasdaq100", "hourly", "KXNASDAQ100U").kill, { jump: { value: 4, unit: "ticks" }, within: { value: 1, unit: "ms" }, levels: { resting: 3, taken: 2 }, pulls: "both", note: null });
  assert.deepEqual(book.of("sp500", "daily", "KXINX").kill.within, { value: 250, unit: "us" }, "the daily ladder keeps the default");
  const hourly = book.of("sp500", "hourly", "KXINXU");
  assert.deepEqual(hourly, { kill: { jump: { value: 10, unit: "cents" }, within: { value: 90, unit: "ns" }, levels: { resting: 3, taken: 2 }, pulls: "offset", note: "nothing resting inside the last five minutes" }, set: true });
  assert.deepEqual(killWords(hourly.kill), {
    jump: "Pull when the price moves 10 cents of the Kalshi price inside 90 nanoseconds.",
    levels: "With orders resting at 3 prices, pull the rest once 2 have been taken.",
    pulls: "What is pulled: the offsetting future.",
    note: "nothing resting inside the last five minutes",
  });
  assert.equal(killWords(book.of("nasdaq100", "hourly", "KXNASDAQ100U").kill).jump, "Pull when the price moves 4 ticks of the future inside 1 millisecond.");
});

test("stop numbers: what cannot be read is left blank and named, without the value that was written", () => {
  assert.deepEqual(new KillBook("{not json").problems, ["the setting is not JSON: every stop number is blank"]);
  assert.deepEqual(new KillBook("[1,2]").problems, ["the setting is not a JSON object: every stop number is blank"]);
  const book = new KillBook(
    JSON.stringify({
      default: { jump: "ten cents", within: "250 fortnights", levels: "3 of 2", pulls: "everything", note: "x".repeat(KILL_NOTE_MAX + 1), speed: "fast" },
      sp500: { jump: "8 cents", within: 250 },
      "sp500.minutely": { jump: "1 cent" },
      russell2000: { jump: "1 cent" },
      oil: "both",
    }),
  );
  assert.deepEqual(book.of("gold", "daily", "KXGOLDD"), { kill: NO_KILL_NUMBERS, set: false }, "nothing that could not be read was filled in");
  assert.deepEqual(book.of("sp500", "daily", "KXINX"), { kill: { ...NO_KILL_NUMBERS, jump: { value: 8, unit: "cents" } }, set: false }, "one number given, three still blank");
  assert.equal(book.problems.length, 10);
  assert.ok(book.problems.every((p) => !p.includes("fortnights") && !p.includes("everything") && !p.includes("ten cents")), "the values written are not repeated");
  assert.match(book.problems.join("\n"), /"default"\.jump: write it as "10 cents"/);
  assert.match(book.problems.join("\n"), /"russell2000" is not default, a market, a market and a kind of ladder, or a series read here: left out/);
});

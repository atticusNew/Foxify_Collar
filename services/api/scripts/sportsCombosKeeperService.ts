#!/usr/bin/env tsx
/**
 * COMBOS KEEPER SERVICE: keeps the record of Crypto.com's combo contracts on a machine that is
 * always up, so the record has no hours missing.
 *
 * Why a service of its own. The exchange forgets a combo the moment it settles, so its record
 * can only be kept as it happens (src/sportsVenues/combosRecord.ts). Kept on a machine that
 * sleeps, the record has hours missing, and the replay has to leave out every ticket that
 * crosses one. The keeper holds 220 to 275 MB with 58,000 to 68,000 combos open (measured 21 November
 * 2026), which no service here has to spare beside its own work on a 512 MB instance: the demo
 * service alone holds about 310 MB. So it runs alone.
 *
 * What it does: one process. It keeps the record under COMBOS_KEEPER_DIR, a file a day, a day
 * that is over compressed, the directory kept under COMBOS_KEEPER_BUDGET_MB by removing the
 * oldest days. It reads Crypto.com's public market data with no key. It places nothing, holds
 * no credentials and calls no other host.
 *
 * What it answers:
 *   /healthz                  whether the record is being kept, the last reading and sweep, what
 *                             the keeper holds, its memory and the disk used. Always 200 once it
 *                             is listening: a restart does not bring back an exchange that is
 *                             not answering.
 *   /combos-record[/<file>]   the record's files, to a caller holding COMBOS_KEEPER_KEY in the
 *                             x-combos-key header (src/sportsVenues/combosKeeper.ts)
 *
 * When it holds more than COMBOS_KEEPER_MAX_RSS_MB it ends with code 3 and the host starts it
 * again; it reads its last two days back and carries on. A start costs a minute or two of
 * readings, which the replay does not count as a break (five minutes is one).
 *
 * Env:
 *   PORT                        the port (the host sets it; 8796 locally)
 *   COMBOS_KEEPER_DIR           where the record is kept (default /var/data/combos-record)
 *   COMBOS_KEEPER_KEY           what opens /combos-record; unset or under 24 characters, it is shut
 *   COMBOS_KEEPER_TICK_SEC      between readings of the picks' books (default 60)
 *   COMBOS_KEEPER_REST_SEC      between sweeps (default 30)
 *   COMBOS_KEEPER_CONCURRENCY   requests in flight at once (default 8)
 *   COMBOS_KEEPER_BUDGET_MB     megabytes the directory is kept under (default 1500)
 *   COMBOS_KEEPER_MAX_RSS_MB    memory at which the keeper stops to be started again (default 440)
 */

import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { ComboKeeper, comboKeeperServiceConfig, comboRecordRoute, keeping } from "../src/sportsVenues/combosKeeper";

const PORT = Number(process.env.COMBOS_KEEPER_PORT || process.env.PORT || 8796);
const CONFIG = comboKeeperServiceConfig(process.env);
// eslint-disable-next-line no-console
const KEEPER = new ComboKeeper(CONFIG, { log: (line) => console.log(line) });

/** The health line: a word for whether the record is being kept, then the keeper's own status. Never the key. */
export function health(now = Date.now()): Record<string, unknown> {
  const status = KEEPER.status();
  return { ok: true, service: "combos-keeper", record: keeping(status, now), recordRoutes: CONFIG.key ? "open to the key" : "shut", budgetMb: CONFIG.budgetMb, maxRssMb: CONFIG.maxRssMb, keeper: status };
}

const server = createServer((req: IncomingMessage, res: ServerResponse) => {
  let pathname = "";
  try {
    pathname = new URL(req.url ?? "", "http://localhost").pathname;
  } catch {
    // an address that is not a path
  }
  // "//x" reads as a host, not a path: nothing here answers it
  if (!pathname || (req.url ?? "").startsWith("//")) {
    res.writeHead(400, { "content-type": "text/plain; charset=utf-8" });
    res.end("bad request");
    return;
  }
  if (pathname === "/healthz") {
    res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    res.end(JSON.stringify(health()));
    return;
  }
  if (comboRecordRoute(req, res, pathname, { dir: CONFIG.dir, key: CONFIG.key, status: () => KEEPER.status() })) return;
  res.writeHead(404, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" });
  res.end("not found");
});

if (process.env.NODE_ENV !== "test") {
  server.listen(PORT, () => {
    // eslint-disable-next-line no-console
    console.log(`[combos-keeper] listening on :${PORT}, keeping ${CONFIG.dir} under ${CONFIG.budgetMb} MB; record routes ${CONFIG.key ? "open to the key" : "shut (no COMBOS_KEEPER_KEY)"}`);
    KEEPER.run().catch((err) => {
      // eslint-disable-next-line no-console
      console.error(`[combos-keeper] stopped: ${(err as Error).message}`);
      process.exit(2);
    });
  });
  for (const sig of ["SIGTERM", "SIGINT"] as const) process.once(sig, () => process.exit(0));
}

export { server, KEEPER, CONFIG };

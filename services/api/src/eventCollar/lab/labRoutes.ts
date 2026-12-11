/**
 * The private test version's addresses. The service that mounts them answers them to the
 * operator only, and checks that before this file is reached: nothing here asks who is calling.
 *
 *   GET  /lab                              the page
 *   GET  /api/lab/state                    the account, the tickets with what each can lock for now, the fills
 *   GET  /api/lab/games                    the games and the crypto contracts Kalshi lists, for buying a ticket
 *   POST /api/lab/buy/quote                {contract, dollars}: what the money buys now. Changes nothing
 *   POST /api/lab/buy                      {contract, dollars, expect}: buy it, for no fewer contracts than the quote showed
 *   POST /api/lab/combo/quote              {picks: [contract, ...], dollars}: what the money buys of a combo, at the estimated price
 *   POST /api/lab/combo                    {picks, dollars, expect}: buy it
 *   POST /api/lab/lock                     {ticket, option, expectCents}: lock by hand, for no less than the page showed
 *   POST /api/lab/rule/preview             {ticket, stakeBack, stopLoss, maxLossCents, choose, holdSec}: the rule in words. Changes nothing
 *   POST /api/lab/rule                     the same body: set it (replaces the one being watched)
 *   POST /api/lab/rule/cancel              {ticket}
 *   POST /api/lab/pause                    {on}: stop every rule from acting, or let them act again
 *   POST /api/lab/reset                    {sure: "start over"}: a new paper account; the old one is kept in a file
 *   GET  /api/lab/export/tickets.csv       every ticket
 *   GET  /api/lab/export/fills.csv         every fill, with the reading a rule fired on beside the one it filled on
 *   GET  /api/lab/export/gaps.csv          every stretch the open tickets' prices went unread, with the tickets whose rule was acting, and every "too many requests" answer
 *   GET  /api/lab/export/days              the days there is a log or a price file for
 *   GET  /api/lab/export/log.jsonl?day=    one day's log
 *   GET  /api/lab/export/prices.jsonl?day= one day's prices
 *   GET  /api/lab/health                   the loop and the feed
 *
 * The shadow run (labShadow.ts), read only: it buys to its plan and takes no instruction.
 *   GET  /lab/shadow                              the page
 *   GET  /api/lab/shadow/state                    the plan, the games decided, the figures
 *   GET  /api/lab/shadow/export/games.csv         every game decided, its three tickets side by side
 *   GET  /api/lab/shadow/export/tickets.csv       its account's tickets, fills, gaps, days, log and prices,
 *        fills.csv, gaps.csv, days, log.jsonl,    as the test version's own above
 *        prices.jsonl
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import type { Answer, Lab } from "./lab";
import { renderLabHtml } from "./labHtml";
import type { LabShadow } from "./labShadow";
import { renderLabShadowHtml } from "./labShadowHtml";

export const LAB_PAGE_PATH = "/lab";
export const LAB_SHADOW_PAGE_PATH = "/lab/shadow";
const SHADOW_API = "/api/lab/shadow/";
export const isLabShadowPath = (pathname: string): boolean => pathname === LAB_SHADOW_PAGE_PATH || pathname.startsWith(SHADOW_API);
export const isLabPath = (pathname: string): boolean => pathname === LAB_PAGE_PATH || pathname === LAB_SHADOW_PAGE_PATH || pathname.startsWith("/api/lab/");
const BODY_LIMIT = 4_096;
const GAMES_SHOWN = 400;

const json = (res: ServerResponse, status: number, body: unknown): void => {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex, nofollow" });
  res.end(JSON.stringify(body));
};
const answer = (res: ServerResponse, a: Answer): void => json(res, a.status, a.body);

function readJson(req: IncomingMessage): Promise<Record<string, unknown> | "too_big" | "not_json"> {
  return new Promise((resolve) => {
    let size = 0;
    let over = false;
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (over) return;
      if (size > BODY_LIMIT) {
        over = true;
        chunks.length = 0;
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      if (over) return resolve("too_big");
      try {
        const body: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
        resolve(body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : "not_json");
      } catch {
        resolve("not_json");
      }
    });
    req.on("error", () => resolve("not_json"));
  });
}

const download = (res: ServerResponse, type: string, name: string, body: string | Buffer): void => {
  res.writeHead(200, { "content-type": type, "content-disposition": `attachment; filename="${name}"`, "cache-control": "no-store", "x-robots-tag": "noindex, nofollow" });
  res.end(body);
};

const page = (res: ServerResponse, method: string, html: () => string): void => {
  res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex, nofollow", "referrer-policy": "no-referrer", "x-frame-options": "DENY" });
  res.end(method === "HEAD" ? undefined : html());
};

/** The files of one paper account: the test version's own under /api/lab/export/, the shadow run's under /api/lab/shadow/export/. True when the address was one of them. */
function exportFile(lab: Lab, res: ServerResponse, url: URL, under: string, name: string): boolean {
  const path = url.pathname;
  if (!path.startsWith(under)) return false;
  const file = path.slice(under.length);
  if (file === "tickets.csv") download(res, "text/csv; charset=utf-8", `${name}-tickets.csv`, lab.ticketsCsv());
  else if (file === "fills.csv") download(res, "text/csv; charset=utf-8", `${name}-fills.csv`, lab.fillsCsv());
  else if (file === "gaps.csv") download(res, "text/csv; charset=utf-8", `${name}-gaps.csv`, lab.gapsCsv());
  else if (file === "days") json(res, 200, { ok: true, ...lab.days() });
  else if (file === "log.jsonl" || file === "prices.jsonl") {
    const kind = file === "log.jsonl" ? "log" : "prices";
    const day = url.searchParams.get("day") ?? "";
    const body = lab.dayFile(kind, day);
    if (!body) json(res, 404, { ok: false, error: `No file for that day. day=YYYY-MM-DD, one of the days ${under}days lists.` });
    else download(res, "application/x-ndjson; charset=utf-8", `${name}-${kind}-${day}.jsonl`, body);
  } else return false;
  return true;
}

/** Answer one of the shadow run's addresses. Reads only: the run takes no instruction. The caller has already found the operator. */
export function handleLabShadow(shadow: LabShadow, req: IncomingMessage, res: ServerResponse, url: URL): void {
  const path = url.pathname;
  const method = req.method ?? "GET";
  if (method !== "GET" && method !== "HEAD") {
    res.writeHead(405, { allow: "GET, HEAD", "cache-control": "no-store" });
    res.end();
    return;
  }
  if (path === LAB_SHADOW_PAGE_PATH) return page(res, method, renderLabShadowHtml);
  if (path === `${SHADOW_API}state`) return json(res, 200, shadow.view());
  if (path === `${SHADOW_API}export/games.csv`) return download(res, "text/csv; charset=utf-8", "lab-shadow-games.csv", shadow.gamesCsv());
  if (exportFile(shadow.lab, res, url, `${SHADOW_API}export/`, "lab-shadow")) return;
  return json(res, 404, { ok: false, error: "not found" });
}

/** Answer one of the test version's addresses. The caller has already found the operator. */
export async function handleLab(lab: Lab, req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
  const path = url.pathname;
  const method = req.method ?? "GET";
  const read = method === "GET" || method === "HEAD";

  if (read) {
    if (path === LAB_PAGE_PATH) return page(res, method, renderLabHtml);
    if (path === "/api/lab/state") return json(res, 200, lab.view());
    if (path === "/api/lab/health") return json(res, 200, { ok: true, ...lab.health() });
    if (path === "/api/lab/games") {
      try {
        const now = Date.now();
        const { games, cryptoDown } = await lab.board();
        return json(res, 200, {
          ok: true,
          at: new Date(now).toISOString(),
          total: games.length,
          ...(cryptoDown ? { note: "Kalshi's list of crypto contracts did not answer: the games are shown without them." } : {}),
          games: games.slice(0, GAMES_SHOWN).map((g) => ({
            event: g.event,
            kind: g.closeMs ? "crypto" : "game",
            league: g.league,
            game: g.label,
            startsAt: g.startMs === null ? null : new Date(g.startMs).toISOString(),
            ...(g.closeMs ? { closesAt: new Date(g.closeMs).toISOString() } : {}),
            sides: g.sides.map((s) => ({ contract: s.contract, team: s.team, bidCents: s.bid ? s.bid / 100 : null, askCents: s.ask ? s.ask / 100 : null })),
          })),
        });
      } catch {
        return json(res, 502, { ok: false, error: "Kalshi's list of games did not answer. Try again." });
      }
    }
    if (exportFile(lab, res, url, "/api/lab/export/", "lab")) return;
    return json(res, 404, { ok: false, error: "not found" });
  }

  if (method !== "POST") {
    res.writeHead(405, { allow: "GET, HEAD, POST", "cache-control": "no-store" });
    res.end();
    return;
  }
  if (!/^application\/json\b/i.test(String(req.headers["content-type"] ?? ""))) return json(res, 415, { ok: false, error: "Send the body as application/json." });
  const body = await readJson(req);
  if (body === "too_big") return json(res, 413, { ok: false, error: "The body is too large." });
  if (body === "not_json") return json(res, 400, { ok: false, error: "The body is not a JSON object." });

  switch (path) {
    case "/api/lab/buy/quote":
      return answer(res, await lab.quoteBuy(body));
    case "/api/lab/buy":
      return answer(res, await lab.buy(body));
    case "/api/lab/combo/quote":
      return answer(res, await lab.quoteCombo(body));
    case "/api/lab/combo":
      return answer(res, await lab.buyCombo(body));
    case "/api/lab/lock":
      return answer(res, await lab.lock(body));
    case "/api/lab/rule/preview":
      return answer(res, lab.previewRule(body));
    case "/api/lab/rule":
      return answer(res, await lab.setRule(body));
    case "/api/lab/rule/cancel":
      return answer(res, await lab.cancelRule(body));
    case "/api/lab/pause":
      return answer(res, await lab.pause(body));
    case "/api/lab/reset":
      return answer(res, await lab.reset(body));
    default:
      return json(res, 404, { ok: false, error: "not found" });
  }
}

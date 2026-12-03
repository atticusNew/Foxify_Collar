/**
 * A stand-in for the member venue's combo negotiation socket (memberCombo.ts), for the tests: the
 * Phoenix v2 wire on /socket/websocket, the member's topic `rfq:{user_id}`, the commands
 * (request_quote, cash_out, snapshot, accept, cancel) and the pushes (best_quote, placed,
 * negotiation_closed), with one scripted firm answering. It speaks the frames and the refusal
 * words the venue's published protocol gives; what a bind does to the account (the order, the
 * fills, the position, the balance) is the fake venue's own, through `hooks`.
 */
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
// @ts-ignore the repository carries no type declarations for "ws"
import { WebSocketServer, type WebSocket as ServerSocket } from "ws";

export interface StandInLeg {
  market_id: string;
  outcome: string;
}

export interface ComboStandInHooks {
  /** whether the handshake's token is one the venue issued and still honours */
  tokenOk(token: string): boolean;
  userId: string;
  /** the whole contracts of a combo the member could offer now (the holding, less their own resting orders to part with it); null when the venue knows no such combo */
  holding(marketId: string): number | null;
  /** whether a market can be a leg right now */
  legOpen(marketId: string): boolean;
  /** whether the combo has a leg the venue will not price right now (closed or paused). A leg already decided is not one: the venue takes a cash out request after that. */
  legShut(marketId: string): boolean;
  balanceCents(): number;
  /** a bind: place the member's order on the combo (a new combo's market is made here) and fill it; a string is the venue's refusal of the member's order */
  bind(o: { side: "buy" | "sell"; marketId: string | null; legs: StandInLeg[]; price: string; quantity: number }): { orderId: string; marketId: string } | string;
}

interface Negotiation {
  id: string;
  side: "buy" | "sell";
  marketId: string | null;
  legs: StandInLeg[];
  stake: number | null;
  quantity: number | null;
  expiresAtMs: number;
  best: { quoteId: string; amount: string; expiresAtMs: number } | null;
  socket: ServerSocket;
  topic: string;
  over: boolean;
}

export interface ComboStandIn {
  /** null: the topic joins; a word: the join is refused with it ("unmatched topic" is a venue with no combos) */
  joinRefusal: string | null;
  /** the most legs the venue takes in one combo (5 today; it has said 20 is coming) */
  maxLegs: number;
  /** whether the firm answers a request at all */
  answers: boolean;
  /** how long after a request the first best is pushed */
  answerAfterMs: number;
  /** how long an answer stands */
  quoteLifeMs: number;
  /** a cash out answer, dollars per contract; a buy answer, the amount as a multiple of the stake */
  cashOutPerContract: string;
  /** a cash out answer for one ticket, in dollars for the quantity asked; null leaves it to cashOutPerContract. Unset, every ticket is priced the same. */
  cashOutFor: ((marketId: string, quantity: number) => string | null) | null;
  buyMultiple: number;
  /** how the next accept ends: bind it, or one of the venue's refusals (a word, or "player_refused:why"); "silence" never answers */
  acceptAs: "bind" | "silence" | string;
  /** refuse the next request_quote / cash_out with this word, once */
  refuseNext: string | null;
  /** every command received, as sent: [event, payload] */
  received: Array<[string, Record<string, unknown>]>;
  joins: number;
  handshakes: number;
  refusedHandshakes: number;
  /** the tokens the handshakes carried (the test checks none of them leaks anywhere else) */
  tokens: string[];
  openCount(): number;
  /** the newest request still open on a combo market (a cash out), by its id; null when there is none */
  openOn(marketId: string): string | null;
  /** move the best on a request: a new amount, or null to empty it */
  quote(rfqId: string, amount: string | null, lifeMs?: number): void;
  /** end a request from the venue's side */
  end(rfqId: string, reason: string): void;
  /** close every socket, as the venue does when a token rotates */
  dropSockets(): void;
  close(): void;
}

const money = (n: number) => n.toFixed(4);

export function attachComboStandIn(server: Server, hooks: ComboStandInHooks): ComboStandIn {
  const negs = new Map<string, Negotiation>();
  const sockets = new Set<ServerSocket>();
  const wss = new WebSocketServer({ noServer: true });
  const S: ComboStandIn = {
    joinRefusal: null,
    maxLegs: 5,
    answers: true,
    answerAfterMs: 15,
    quoteLifeMs: 30_000,
    cashOutPerContract: "0.30",
    cashOutFor: null,
    buyMultiple: 2,
    acceptAs: "bind",
    refuseNext: null,
    received: [],
    joins: 0,
    handshakes: 0,
    refusedHandshakes: 0,
    tokens: [],
    openCount: () => [...negs.values()].filter((n) => !n.over).length,
    openOn: (marketId) => [...negs.values()].filter((n) => !n.over && n.marketId === marketId).at(-1)?.id ?? null,
    quote: (rfqId, amount, lifeMs) => {
      const n = negs.get(rfqId);
      if (!n || n.over) return;
      n.best = amount === null ? null : { quoteId: randomUUID(), amount, expiresAtMs: Date.now() + (lifeMs ?? S.quoteLifeMs) };
      pushBest(n);
    },
    end: (rfqId, reason) => {
      const n = negs.get(rfqId);
      if (n) finish(n, reason);
    },
    dropSockets: () => {
      for (const s of sockets) s.terminate();
    },
    close: () => {
      for (const s of sockets) s.terminate();
      wss.close();
    },
  };
  const send = (ws: ServerSocket, frame: unknown[]) => {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(frame));
  };
  const pushBest = (n: Negotiation) =>
    send(n.socket, [null, null, n.topic, "best_quote", { amount: n.best?.amount ?? null, expires_at: n.best ? n.best.expiresAtMs * 1000 : null, market_id: n.marketId, rfq_id: n.id, quote_id: n.best?.quoteId ?? null }]);
  const finish = (n: Negotiation, reason: string) => {
    if (n.over) return;
    n.over = true;
    send(n.socket, [null, null, n.topic, "negotiation_closed", { reason, market_id: n.marketId, rfq_id: n.id }]);
  };
  const answer = (n: Negotiation) => {
    if (!S.answers) return;
    setTimeout(() => {
      if (n.over) return;
      const own = n.side === "sell" && S.cashOutFor && n.marketId ? S.cashOutFor(n.marketId, n.quantity ?? 0) : null;
      const amount = own ?? (n.side === "sell" ? money(Number(S.cashOutPerContract) * (n.quantity ?? 0)) : money((n.stake ?? 0) * S.buyMultiple));
      n.best = { quoteId: randomUUID(), amount, expiresAtMs: Date.now() + S.quoteLifeMs };
      pushBest(n);
    }, S.answerAfterMs);
  };

  server.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url ?? "/", "http://stand-in");
    if (url.pathname !== "/socket/websocket") {
      socket.destroy();
      return;
    }
    S.handshakes += 1;
    const token = String(req.headers["x-stx-oauth-token"] ?? "");
    if (!req.headers["user-agent"] || !hooks.tokenOk(token)) {
      S.refusedHandshakes += 1;
      socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
      socket.destroy();
      return;
    }
    S.tokens.push(token);
    wss.handleUpgrade(req, socket, head, (ws: ServerSocket) => {
      sockets.add(ws);
      let topic = "";
      ws.on("close", () => {
        sockets.delete(ws);
        // a request belongs to the socket that opened it
        for (const n of negs.values()) if (n.socket === ws) n.over = true;
      });
      ws.on("message", (data: unknown) => {
        const [joinRef, ref, t, event, payload] = JSON.parse(String(data)) as [string | null, string, string, string, Record<string, unknown>];
        const reply = (status: "ok" | "error", response: Record<string, unknown>) => send(ws, [joinRef, ref, t, "phx_reply", { status, response }]);
        if (t === "phoenix" && event === "heartbeat") return reply("ok", {});
        if (event === "phx_join") {
          S.joins += 1;
          if (S.joinRefusal) return reply("error", { reason: S.joinRefusal });
          if (t !== `rfq:${hooks.userId}`) return reply("error", { reason: "unauthorized" });
          topic = t;
          return reply("ok", { external_id: `ext-${hooks.userId}` });
        }
        if (t !== topic) return reply("error", { reason: "unmatched topic" });
        S.received.push([event, payload]);
        const refused = (event === "request_quote" || event === "cash_out") && S.refuseNext;
        if (refused) {
          S.refuseNext = null;
          return reply("error", { reason: refused });
        }
        if (event === "request_quote") {
          const legs = Array.isArray(payload.legs) ? (payload.legs as StandInLeg[]) : [];
          if (legs.length < 2) return reply("error", { reason: "combo_minimum_two_markets_needed" });
          if (legs.length > S.maxLegs) return reply("error", { reason: "combo_maximum_legs_exceeded" });
          if (legs.some((l) => l.outcome !== "won" && l.outcome !== "lost")) return reply("error", { reason: "unknown_outcome" });
          if (new Set(legs.map((l) => l.market_id)).size !== legs.length) return reply("error", { reason: "duplicate_legs" });
          if (legs.some((l) => !hooks.legOpen(l.market_id))) return reply("error", { reason: "leg_not_quotable" });
          if (typeof payload.amount !== "string" || !/^\d+(\.\d+)?$/.test(payload.amount)) return reply("error", { reason: "malformed_money" });
          if (!/^\d+(\.\d{1,2})?$/.test(payload.amount)) return reply("error", { reason: "sub_cent_amount" });
          const stake = Number(payload.amount);
          if (!(stake > 0)) return reply("error", { reason: "non_positive_amount" });
          if (Math.round(stake * 100) > hooks.balanceCents()) return reply("error", { reason: "insufficient_assets" });
          const n: Negotiation = { id: randomUUID(), side: "buy", marketId: null, legs, stake, quantity: null, expiresAtMs: Date.now() + 300_000, best: null, socket: ws, topic, over: false };
          negs.set(n.id, n);
          reply("ok", { rfq_id: n.id });
          return answer(n);
        }
        if (event === "cash_out") {
          const marketId = String(payload.market_id ?? "");
          const held = hooks.holding(marketId);
          if (held === null) return reply("error", { reason: "unknown_combination" });
          if (hooks.legShut(marketId)) return reply("error", { reason: "leg_not_quotable" });
          if (held < 1) return reply("error", { reason: "nothing_to_sell" });
          const n: Negotiation = { id: randomUUID(), side: "sell", marketId, legs: [], stake: null, quantity: Math.floor(held), expiresAtMs: Date.now() + 300_000, best: null, socket: ws, topic, over: false };
          negs.set(n.id, n);
          reply("ok", { market_id: marketId, quantity: `${n.quantity}.00`, rfq_id: n.id });
          return answer(n);
        }
        const n = negs.get(String(payload.rfq_id ?? ""));
        if (!n || n.over || n.socket !== ws) return reply("error", { reason: "not_found" });
        if (event === "snapshot") {
          return reply("ok", {
            status: "open",
            amount: n.stake === null ? null : money(n.stake),
            expires_at: n.expiresAtMs * 1000,
            market_id: n.marketId,
            quantity: n.quantity === null ? null : `${n.quantity}.00`,
            side: n.side,
            rfq_id: n.id,
            best_quote: { amount: n.best && n.best.expiresAtMs > Date.now() ? n.best.amount : null, expires_at: n.best && n.best.expiresAtMs > Date.now() ? n.best.expiresAtMs * 1000 : null, quote_id: n.best && n.best.expiresAtMs > Date.now() ? n.best.quoteId : null },
          });
        }
        if (event === "cancel") {
          finish(n, "cancelled");
          return reply("ok", { cancelled: n.id });
        }
        if (event === "accept") {
          if (typeof payload.quote_id !== "string" || !/^[0-9a-f-]{36}$/i.test(payload.quote_id)) return reply("error", { reason: "malformed_id" });
          if (typeof payload.amount !== "string" || !/^\d+(\.\d+)?$/.test(payload.amount)) return reply("error", { reason: "malformed_money" });
          const how = S.acceptAs;
          if (how === "silence") return;
          if (how !== "bind") {
            S.acceptAs = "bind";
            if (how === "price_moved") return reply("error", { reason: "price_moved", quote_id: n.best?.quoteId ?? null, amount: n.best?.amount ?? null, expires_at: n.best ? n.best.expiresAtMs * 1000 : null });
            // the refusals that end a request at the venue; the rest leave it open
            if (how.startsWith("player_refused") || ["maker_refused", "leg_not_quotable", "unknown_leg", "expired", "cancelled"].includes(how)) finish(n, how.split(":")[0]);
            return reply("error", { reason: how });
          }
          const live = n.best && n.best.expiresAtMs > Date.now() ? n.best : null;
          // the member's amount is a floor: the best live answer binds when it is at least that
          if (!live || Number(live.amount) < Number(payload.amount)) return reply("error", { reason: "price_moved", quote_id: live?.quoteId ?? null, amount: live?.amount ?? null, expires_at: live ? live.expiresAtMs * 1000 : null });
          let price: number;
          let quantity: number;
          if (n.side === "buy") {
            // max_price x stake / (stake + amount), up to the tick; the size down to a whole contract
            price = Math.ceil(((n.stake as number) / ((n.stake as number) + Number(live.amount))) * 10_000 - 1e-9) / 10_000;
            quantity = Math.floor((n.stake as number) / price + 1e-9);
          } else {
            quantity = n.quantity as number;
            price = Math.floor((Number(live.amount) / quantity) * 10_000 + 1e-9) / 10_000;
          }
          if (quantity < 1) return reply("error", { reason: "below_one_contract" });
          const placed = hooks.bind({ side: n.side, marketId: n.marketId, legs: n.legs, price: price.toFixed(4), quantity });
          if (typeof placed === "string") {
            finish(n, "player_refused");
            return reply("error", { reason: `player_refused:${placed}` });
          }
          n.marketId = placed.marketId;
          n.over = true;
          const body = { market_id: placed.marketId, quantity: `${quantity}.00`, price: price.toFixed(4), order_id: placed.orderId };
          reply("ok", body);
          return send(ws, [null, null, topic, "placed", { ...body, rfq_id: n.id }]);
        }
        return reply("error", { reason: "malformed payload" });
      });
    });
  });
  return S;
}

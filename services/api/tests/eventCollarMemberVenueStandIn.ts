/**
 * A small stand-in for the member venue's REST API, for tests and for running the hosted page on
 * a laptop (scripts/memberAppLocal.ts): the OAuth code grant (an authorize page that approves at
 * once, the token endpoint with PKCE), the profile, the balance, positions, markets with their
 * books, orders that fill against the book as it stands, the fills. With `combos` it also runs
 * the venue's combo negotiation socket (eventCollarComboStandIn.ts): one scripted firm that
 * answers a cash out or a new combination, and binds as an order in the same account. With
 * `inPlayHold` an order on a game that has started is held first, as the venue's risk controls
 * describe: it comes back `delayed`, and is matched when the market's `in_play_delay_sec` is up,
 * against the book as it stands then. Nothing here is the venue's own behaviour beyond the shapes
 * the member app reads; a test sets the book and the fill mode.
 */

import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { RawMemberPosition } from "../src/eventCollar/crossVenue/memberApp";
import type { RawOutcomeMarket } from "../src/eventCollar/crossVenue/venueMarkets";
import { attachComboStandIn, type ComboStandIn } from "./eventCollarComboStandIn";

export interface VenueStandIn {
  base: string;
  close(): void;
  /** how much of an order fills: all the book takes, half of it, nothing */
  fillMode: "full" | "partial" | "none";
  /** the venue refuses every cancel and leaves the order open */
  cancelRefused: boolean;
  /** an order on a game that has started is held `delayed` for the market's in_play_delay_sec, then matched against the book as it stands */
  inPlayHold: boolean;
  /** every order received, as sent */
  orders: Array<Record<string, unknown>>;
  /** what the browser would bring back from the venue's authorize page */
  issueCode(authorizeUrl: string): { code: string; state: string };
  positions: RawMemberPosition[];
  /** markets whose position the venue does not list yet (a fill it is slow to show); the holding itself is unchanged */
  slowToShow: Set<string>;
  markets: Record<string, RawOutcomeMarket>;
  /** dollars, as the venue says it */
  balance: string;
  /** the venue's fee on a fill, dollars a contract ("0.00" unless set) */
  feePerContract: string;
  /** reads of the markets endpoint by id (the rules' watch is one of these a beat per member) */
  marketReads: number;
  /** combination tickets the venue will not take a cash out request on ("leg_not_quotable"), by market id */
  comboShut: Set<string>;
  /** the combo negotiation socket, when the stand-in was started with `combos`; null otherwise */
  combo: ComboStandIn | null;
  /** whether the order a combo bind places fills */
  comboFill: "full" | "none";
  /**
   * how a combination built through the socket is listed afterwards. True is the real venue's shape: no leg list, the picks
   * as words only (standInWordCombo). False lists the legs by market id, which no venue has been seen to do.
   */
  comboWords: boolean;
  /** the markets each combination built through the socket stands on, by its market id: the stand-in's own book-keeping, never on the wire */
  built: Record<string, string[]>;
}

/** The other club's market in the same game as `of`: the same event and start, the two clubs in each other's place. */
export function standInOther(of: RawOutcomeMarket, id: string, bids: Array<[string, string]>, offers: Array<[string, string]>): RawOutcomeMarket {
  return { ...of, market_id: id, rules: "away_winner", bids: bids.map(([price, quantity]) => ({ price, quantity })), offers: offers.map(([price, quantity]) => ({ price, quantity })) };
}

/** A combination ticket as the venue lists it: its picks by market id, each with its result once it is in ("won", "lost"). */
export function standInCombo(id: string, start: string, legs: Array<{ market_id: string; result?: string }>, over: Partial<RawOutcomeMarket> = {}): RawOutcomeMarket {
  return { ...standInMarket(id, "", "", start, [], []), rules: "combo", competition: "Combo", sport: "Combo", event_title: `${legs.length}-Leg Combo`, symbol: `${id} combo`, participants: [], legs, ...over } as RawOutcomeMarket;
}

/** the venue's short name for a club: its nickname, one word or two ("Trail Blazers", "Red Wings") */
const TWO_WORD_NICKNAMES = /\b(Trail Blazers|Red Wings|Maple Leafs|Blue Jackets|Golden Knights|Red Sox|White Sox|Blue Jays)$/;
export const standInNickname = (club: string): string => TWO_WORD_NICKNAMES.exec(club.trim())?.[1] ?? club.trim().split(/\s+/).pop() ?? club;

/**
 * A combination ticket as the real venue lists it (the demo account's wire, eventCollarMemberSale.test.ts): no leg list at
 * all. The picks are words in the question and the description, the specifier counts them, and the first trade is the buy.
 */
export function standInWordCombo(id: string, start: string, clubs: string[], boughtIso: string = new Date().toISOString()): RawOutcomeMarket {
  const nicks = clubs.map(standInNickname);
  return {
    market_id: id,
    rules: "combo_rule",
    event_type: "combo",
    competition: "Combo",
    sport: "Combo",
    grouping_name: "Combo",
    group_title: "Combo",
    status: "open",
    trading: true,
    result: "pending",
    max_price: "1.00",
    event_title: `${clubs.length}-Leg Combo`,
    event_start: start,
    symbol: `STXCOMBO-${id.toUpperCase()}`,
    question: nicks.join(", "),
    description: `A combination settling into its ceiling only if every leg lands: ${nicks.map((n) => `${n} Won`).join(", ")}.`,
    specifier: clubs.map(() => "WON").join("|"),
    bids: [],
    offers: [],
    participants: [],
    recent_trades: [{ timestamp: boughtIso, quantity: "1.00", price: "0.1000" }],
  } as RawOutcomeMarket;
}

/** A game winner market as the venue lists it: `winner` to win, bids and offers as [price, quantity] in dollars and contracts. */
export function standInMarket(id: string, winner: string, other: string, start: string, bids: Array<[string, string]>, offers: Array<[string, string]>, over: Partial<RawOutcomeMarket> = {}): RawOutcomeMarket {
  return {
    market_id: id,
    event_id: `ev-${id}`,
    rules: "home_winner",
    status: "open",
    trading: true,
    event_start: start,
    event_title: `${other} at ${winner}`,
    competition: "NBA",
    sport: "basketball",
    max_price: "1.00",
    bids: bids.map(([price, quantity]) => ({ price, quantity })),
    offers: offers.map(([price, quantity]) => ({ price, quantity })),
    participants: [
      { name: winner, role: "home" },
      { name: other, role: "away" },
    ],
    ...over,
  };
}

export async function venueStandIn(port = 0, opts: { combos?: boolean } = {}): Promise<VenueStandIn> {
  const codes = new Map<string, string>();
  const access = new Set<string>();
  const refresh = new Set<string>();
  const orders = new Map<string, Record<string, unknown> & { fills: Array<{ price: string; filled: string }> }>();
  let seq = 0;
  const issue = (challenge: string): string => {
    const code = `code-${++seq}`;
    codes.set(code, challenge);
    return code;
  };
  const V: VenueStandIn = {
    base: "",
    close: () => undefined,
    fillMode: "full",
    cancelRefused: false,
    inPlayHold: false,
    orders: [],
    issueCode: (u) => {
      const url = new URL(u);
      return { code: issue(url.searchParams.get("code_challenge") ?? ""), state: url.searchParams.get("state") ?? "" };
    },
    positions: [],
    slowToShow: new Set<string>(),
    markets: {},
    balance: "250.00",
    feePerContract: "0.00",
    marketReads: 0,
    comboShut: new Set<string>(),
    combo: null,
    comboFill: "full",
    comboWords: false,
    built: {},
  };
  const json = (res: ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };
  const readBody = (req: IncomingMessage) =>
    new Promise<string>((resolve) => {
      let s = "";
      req.on("data", (c) => (s += c));
      req.on("end", () => resolve(s));
    });
  const grant = (res: ServerResponse) => {
    const at = `stxapp_at_${++seq}_${"x".repeat(20)}`;
    const rt = `stxapp_rt_${seq}_${"y".repeat(20)}`;
    access.add(at);
    refresh.add(rt);
    json(res, 200, { access_token: at, refresh_token: rt, token_type: "Bearer", expires_in: 3600, scope: "profile.read balance.read portfolio.read orders.read orders.write" });
  };
  const server = createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? "/", "http://stand-in");
      if (url.pathname === "/oauth/authorize") {
        // the venue's consent page, approving at once: back to the app with a code bound to the challenge
        const back = new URL(url.searchParams.get("redirect_uri") ?? "http://127.0.0.1/");
        back.searchParams.set("code", issue(url.searchParams.get("code_challenge") ?? ""));
        back.searchParams.set("state", url.searchParams.get("state") ?? "");
        res.writeHead(302, { location: back.toString() });
        res.end();
        return;
      }
      if (url.pathname === "/oauth/token" && req.method === "POST") {
        const form = new URLSearchParams(await readBody(req));
        if (form.get("grant_type") === "refresh_token") {
          if (!refresh.delete(form.get("refresh_token") ?? "")) return json(res, 400, { error: "invalid_grant" });
          return grant(res);
        }
        const challenge = codes.get(form.get("code") ?? "");
        const made = createHash("sha256").update(form.get("code_verifier") ?? "", "ascii").digest("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
        if (form.get("grant_type") !== "authorization_code" || challenge === undefined || challenge !== made) return json(res, 400, { error: "invalid_grant" });
        codes.delete(form.get("code") ?? "");
        return grant(res);
      }
      if (url.pathname === "/oauth/revoke") {
        const form = new URLSearchParams(await readBody(req));
        access.delete(form.get("token") ?? "");
        refresh.delete(form.get("token") ?? "");
        return json(res, 200, {});
      }
      if (!access.has((req.headers.authorization ?? "").replace(/^Bearer /, ""))) return json(res, 401, { error: "Missing or invalid OAuth access token" });
      if (url.pathname === "/api/v1/me") return json(res, 200, { me: { user_id: "u1", account_id: "a1", handle: "courtside" } });
      if (url.pathname === "/api/v1/account/balance") return json(res, 200, { balance: { account_balance: V.balance, available_balance: V.balance } });
      if (url.pathname === "/api/v1/positions") return json(res, 200, { positions: V.positions.filter((p) => !V.slowToShow.has(p.market_id)) });
      if (url.pathname === "/api/v1/portfolio/settlements") return json(res, 200, { settlements: [] });
      if (url.pathname === "/api/v1/markets") {
        const competitions = url.searchParams.get("competitions");
        if (competitions) return json(res, 200, { cursor: null, markets: Object.values(V.markets).filter((m) => m.competition === competitions) });
        V.marketReads += 1;
        const ids = (url.searchParams.get("market_ids") ?? "").split(",");
        return json(res, 200, { markets: ids.map((id) => V.markets[id]).filter(Boolean) });
      }
      if (url.pathname === "/api/v1/orders" && req.method === "POST") {
        const body = JSON.parse(await readBody(req)) as Record<string, unknown>;
        V.orders.push(body);
        const id = `ord-${++seq}`;
        const want = Number(body.quantity);
        const sell = body.action === "sell";
        const o = { id, status: "open", action: String(body.action), market_id: String(body.market_id), order_type: "limit", price: String(body.price), quantity: String(want), filled: "0", avg_price: null as string | null, client_order_id: String(body.client_order_id ?? ""), fills: [] as Array<{ price: string; filled: string }> };
        orders.set(id, o);
        // matched against the book as it stands when this runs: at once, or when the in-play hold is up
        const match = () => {
          const m = V.markets[String(body.market_id)];
          const fills = o.fills;
          let left = V.fillMode === "none" ? 0 : V.fillMode === "partial" ? Math.floor(want / 2) : want;
          for (const l of (sell ? m?.bids : m?.offers) ?? []) {
            if (left <= 0) break;
            if (sell ? Number(l.price) < Number(body.price) : Number(l.price) > Number(body.price)) continue;
            const q = Math.min(left, Number(l.quantity));
            fills.push({ price: String(l.price), filled: String(q) });
            left -= q;
          }
          const filled = fills.reduce((s, f) => s + Number(f.filled), 0);
          const moved = fills.reduce((s, f) => s + Number(f.filled) * Number(f.price), 0);
          o.status = filled >= want ? "filled" : "open";
          o.filled = String(filled);
          o.avg_price = filled > 0 ? (moved / filled).toFixed(4) : null;
          if (filled > 0) {
            const pos = V.positions.find((p) => p.market_id === body.market_id);
            const fee = filled * Number(V.feePerContract);
            if (sell) {
              if (pos) pos.position = (Number(pos.position) - filled).toFixed(2);
              V.positions = V.positions.filter((p) => Number(p.position) > 0);
              V.balance = (Number(V.balance) + moved - fee).toFixed(2);
            } else {
              if (pos) pos.position = (Number(pos.position) + filled).toFixed(2);
              else V.positions.push({ market_id: String(body.market_id), position: filled.toFixed(2), average_open_premium: (-(moved / filled)).toFixed(4) });
              V.balance = (Number(V.balance) - moved - fee).toFixed(2);
            }
          }
        };
        const game = V.markets[String(body.market_id)];
        const holdMs = V.inPlayHold && game && Date.parse(String(game.event_start ?? "")) <= Date.now() ? Math.round((Number(game.in_play_delay_sec) || 0) * 1000) : 0;
        if (holdMs > 0) {
          o.status = "delayed";
          setTimeout(() => {
            if (o.status === "delayed") match();
          }, holdMs).unref();
        } else match();
        const { fills: _f, ...pub } = o;
        return json(res, 201, { order: pub });
      }
      const one = /^\/api\/v1\/orders\/([^/]+)$/.exec(url.pathname);
      if (one) {
        const o = orders.get(decodeURIComponent(one[1]));
        if (!o) return json(res, 404, { error: "not found" });
        if (req.method === "DELETE") {
          if (V.cancelRefused) return json(res, 409, { error: "cancel refused" });
          if (o.status === "open" || o.status === "delayed") o.status = Number(o.filled) > 0 ? "partially_cancelled" : "cancelled";
        }
        const { fills: _f, ...pub } = o;
        return json(res, 200, req.method === "DELETE" ? { order_id: o.id, status: o.status } : { order: pub });
      }
      if (url.pathname === "/api/v1/fills") {
        const ids = (url.searchParams.get("order_ids") ?? "").split(",");
        return json(res, 200, {
          fills: ids.flatMap((id) => (orders.get(id)?.fills ?? []).map((f, i) => ({ trade_id: `${id}-t${i}`, order_id: id, action: orders.get(id)?.action, price: f.price, filled: f.filled, trade_fee: (Number(f.filled) * Number(V.feePerContract)).toFixed(2), time: new Date().toISOString() }))),
        });
      }
      return json(res, 404, { error: "not found" });
    })().catch((err: unknown) => json(res, 500, { error: String(err) }));
  });
  if (opts.combos) {
    const isCombo = (m: RawOutcomeMarket | undefined) => Boolean(m && /combo/i.test(String(m.rules ?? "")));
    V.combo = attachComboStandIn(server, {
      userId: "u1",
      tokenOk: (t) => access.has(t),
      holding: (id) => {
        const pos = V.positions.find((p) => p.market_id === id);
        return isCombo(V.markets[id]) && pos ? Number(pos.position) : null;
      },
      legOpen: (id) => V.markets[id]?.status === "open" && V.markets[id]?.trading !== false,
      legShut: (id) => V.comboShut.has(id),
      balanceCents: () => Math.round(Number(V.balance) * 100),
      // a bind is the venue's own placement in the member's account: it posts like any order
      bind: (o) => {
        const id = `ord-${++seq}`;
        let marketId = o.marketId;
        if (!marketId) {
          marketId = `m-built-${seq}`;
          const start = o.legs.map((l) => String(V.markets[l.market_id]?.event_start ?? "")).sort().at(-1) ?? new Date().toISOString();
          V.built[marketId] = o.legs.map((l) => l.market_id);
          const clubOf = (id: string): string => {
            const m = V.markets[id];
            const role = m?.rules === "away_winner" ? "away" : "home";
            return String(m?.participants?.find((x) => x.role === role)?.name ?? id);
          };
          V.markets[marketId] = V.comboWords ? standInWordCombo(marketId, start, o.legs.map((l) => clubOf(l.market_id))) : standInCombo(marketId, start, o.legs.map((l) => ({ market_id: l.market_id })));
        }
        const filled = V.comboFill === "none" ? 0 : o.quantity;
        const fills = filled > 0 ? [{ price: o.price, filled: String(filled) }] : [];
        orders.set(id, { id, status: filled >= o.quantity ? "filled" : "open", action: o.side, market_id: marketId, order_type: "limit", price: o.price, quantity: String(o.quantity), filled: String(filled), avg_price: filled > 0 ? o.price : null, client_order_id: null, fills });
        const moved = filled * Number(o.price);
        const pos = V.positions.find((x) => x.market_id === marketId);
        if (pos) pos.position = (Number(pos.position) + (o.side === "sell" ? -filled : filled)).toFixed(2);
        else if (o.side === "buy" && filled > 0) V.positions.push({ market_id: marketId, position: filled.toFixed(2), average_open_premium: `-${o.price}` });
        V.positions = V.positions.filter((p) => Number(p.position) > 0);
        V.balance = (Number(V.balance) + (o.side === "sell" ? moved : -moved)).toFixed(2);
        return { orderId: id, marketId };
      },
    });
  }
  await new Promise<void>((r) => server.listen(port, "127.0.0.1", () => r()));
  V.base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  V.close = () => {
    V.combo?.close();
    server.close();
  };
  return V;
}

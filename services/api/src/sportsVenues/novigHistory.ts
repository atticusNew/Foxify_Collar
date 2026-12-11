/**
 * The signed half of the Novig record (novig.ts): a settled market and its event, read from the
 * venue's history with an API key. It is here and not in novig.ts so the service, which only
 * reads the finished record, does not load the signing code. Only the build script calls it.
 */

import { VenueApiError, signedHeaders, type VenueSigner } from "../eventCollar/crossVenue/venuePositions";
import { NOVIG_API_HOST, novigFactsOf, type NovigGameFacts } from "./novig";

export interface NovigHistoryConfig {
  signer: VenueSigner;
  host?: string;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  /** how many times a read is tried when the venue says wait or fails */
  tries?: number;
}

/**
 * Reads a settled market and its event from the history. GET only, on two paths; a key of any
 * scope answers them. A 429 waits as long as the venue says and tries again; a 404 is null.
 */
export class NovigHistory {
  private readonly host: string;
  private readonly fetchImpl: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly tries: number;
  requests = 0;

  constructor(private readonly cfg: NovigHistoryConfig) {
    this.host = (cfg.host ?? NOVIG_API_HOST).replace(/\/+$/, "");
    this.fetchImpl = cfg.fetchImpl ?? fetch;
    this.sleep = cfg.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.tries = cfg.tries ?? 6;
  }

  private async get(path: string): Promise<unknown | null> {
    for (let attempt = 1; ; attempt += 1) {
      this.requests += 1;
      const headers = { accept: "application/json", ...signedHeaders(this.cfg.signer, { method: "GET", path, query: "", body: "" }) };
      const r = await this.fetchImpl(`${this.host}${path}`, { method: "GET", headers });
      const body = await r.text();
      if (r.ok) return JSON.parse(body) as unknown;
      if (r.status === 404) return null;
      const wait = r.status === 429 ? Math.max(1, Number(r.headers.get("retry-after")) || 2 ** attempt) : r.status >= 500 ? 2 ** attempt : 0;
      if (!wait || attempt >= this.tries) {
        let code = `http_${r.status}`;
        let message = `novig history ${r.status} on ${path.replace(/[0-9a-f-]{36}$/, "{id}")}`;
        try {
          const b = JSON.parse(body) as { code?: string; message?: string };
          if (b.code) code = b.code;
          if (b.message) message = `${message}: ${b.message}`;
        } catch {
          // the status says enough
        }
        throw new VenueApiError(r.status, code, message);
      }
      await this.sleep(wait * 1000);
    }
  }

  market(id: string): Promise<unknown | null> {
    return this.get(`/v3/history/markets/${encodeURIComponent(id)}`);
  }
  event(id: string): Promise<unknown | null> {
    return this.get(`/v3/history/events/${encodeURIComponent(id)}`);
  }

  /** The facts of a market, or null when it is not settled yet or the history does not have it. */
  async facts(marketId: string): Promise<NovigGameFacts | null> {
    const m = (await this.market(marketId)) as { eventId?: unknown; status?: unknown } | null;
    if (!m || m.status !== "SETTLED" || typeof m.eventId !== "string") return null;
    return novigFactsOf(m, await this.event(m.eventId));
  }
}

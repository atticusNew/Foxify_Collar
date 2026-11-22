/**
 * Crypto.com's public market data, the few things every reader of it shares: the host, one GET
 * with the exchange's own envelope read, and the weighted fee's coefficient.
 *
 * Kept apart from cryptocom.ts (the reader of single games, which matches teams against the
 * event lane's league tables) so that the combos keeper, which runs alone on a small machine,
 * loads none of that.
 */

export const CRYPTOCOM_PUBLIC_HOST = "https://api.crypto.com/fcm/v1/public";

export function cryptocomHost(env: NodeJS.ProcessEnv = process.env): string {
  return (env.CRYPTOCOM_PUBLIC_HOST ?? CRYPTOCOM_PUBLIC_HOST).trim().replace(/\/+$/, "");
}

/** The schedule's price-weighted alternative: 0.07 x p x (1 - p) per contract. */
export const CRYPTOCOM_WEIGHTED_THETA = 0.07;

/** The venue saying an argument names nothing (HTTP 400): a series, an event or a contract it does not know. */
export class BadArgument extends Error {}

/** One GET. A 400 is the venue saying the argument names nothing: not retried. Anything else is tried once more. */
export async function getResult(url: string, fetchImpl: typeof fetch): Promise<{ data: unknown[]; next: string }> {
  let last: unknown;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const res = await fetchImpl(url, { headers: { accept: "application/json", "user-agent": "atticus-event-demo" }, signal: AbortSignal.timeout(15_000) });
      if (res.status === 400) throw new BadArgument(`HTTP 400 for ${url}`);
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
      const body = (await res.json()) as { code?: number; result?: { data?: unknown[]; next_cursor?: string | null } };
      if (body.code !== 0 || !Array.isArray(body.result?.data)) throw new Error(`Crypto.com answered code ${String(body.code)} for ${url}`);
      return { data: body.result.data, next: body.result.next_cursor ? String(body.result.next_cursor) : "" };
    } catch (err) {
      if (err instanceof BadArgument) throw err;
      last = err;
      if (attempt === 0) await new Promise((r) => setTimeout(r, 400));
    }
  }
  throw last;
}

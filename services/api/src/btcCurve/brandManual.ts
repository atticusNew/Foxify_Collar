/**
 * The manual a partner is sent (partner/atticus-feed-manual.html), as the service hands it out
 * at <base>/manual under the brand's key.
 *
 * It is one finished page with nothing of the method in it and no key in the file. A box on it
 * takes the two keys and puts them into the copy that is printed; opened from its own link, the
 * feed key is the one already in the address. The page is allowed no network call at all, here
 * by header as well as in the file, so what is typed into it goes nowhere. It is not framed:
 * a page that keys are typed into is not one to sit inside another.
 *
 * It lives under src and not under docs because the service serves it: a change to it has to
 * redeploy, and docs/** does not.
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const FILE = join(dirname(fileURLToPath(import.meta.url)), "partner", "atticus-feed-manual.html");

export const MANUAL_HEADERS = {
  "content-type": "text/html; charset=utf-8",
  "cache-control": "no-store",
  "referrer-policy": "no-referrer",
  "x-robots-tag": "noindex, nofollow",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
};

let page: string | null | undefined;

/** The manual as it is on disk, read once; null when the file is not there. */
export function partnerManual(): string | null {
  if (page === undefined) {
    try {
      page = readFileSync(FILE, "utf8");
    } catch {
      page = null;
    }
  }
  return page;
}

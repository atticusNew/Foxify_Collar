/**
 * A rendered page's elements that carry an id, for running the page's script in a test the way
 * a browser runs it. Two things a hand-made stub gets wrong and a browser does not:
 *
 *   - an id used twice answers with the FIRST element on the page, so a box and a result cell
 *     sharing an id means the script writes into the box and the cell never changes;
 *   - an id the script asks for that is not on the page answers null.
 *
 * Not a test file: the lane's glob (tests/sports*.test.ts) does not run it.
 */

const unescape = (s: string): string => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

export interface PageElement {
  tag: string;
  id: string;
  value: string;
  textContent: string;
  onclick: null | ((this: PageElement) => void);
  oninput: null | ((this: PageElement) => void);
  onchange: null | ((this: PageElement) => void);
  scrolled: number;
  form: { at: { value: string }; paid: { value: string }; submitted: number; submit(): void };
  classList: { toggle(c: string, on?: boolean): boolean; has(c: string): boolean };
  scrollIntoView(): void;
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
}

function element(tag: string, id: string, attrs: Map<string, string>, text: string, firstOption: string | null): PageElement {
  const classes = new Set<string>();
  return {
    tag,
    id,
    // a select starts on its first option, a box on its value attribute
    value: tag === "select" ? (firstOption ?? "") : (attrs.get("value") ?? ""),
    textContent: text,
    onclick: null,
    oninput: null,
    onchange: null,
    scrolled: 0,
    form: {
      at: { value: "x" },
      paid: { value: "x" },
      submitted: 0,
      submit() {
        this.submitted += 1;
      },
    },
    classList: { toggle: (c, on) => ((on ?? !classes.has(c)) ? classes.add(c) : classes.delete(c), classes.has(c)), has: (c) => classes.has(c) },
    scrollIntoView() {
      this.scrolled += 1;
    },
    getAttribute: (name) => attrs.get(name) ?? null,
    setAttribute: (name, value) => void attrs.set(name, value),
  };
}

export interface PageDom {
  /** As document.getElementById: the first element with the id, or null. */
  getElementById(id: string): PageElement | null;
  /** The one element with this id; throws when there is none or more than one. */
  only(id: string): PageElement;
  /** Ids on more than one element, with the tags that carry them. */
  duplicates(): string[];
  /** Sets a box as typing does: its value, then its input and change handlers. */
  type(id: string, value: string): void;
  ids(): string[];
  /** Elements carrying this attribute, in the page's order (those with an id). */
  withAttribute(name: string): PageElement[];
  /** The page's body, for the classes a script puts on it. */
  body: PageElement;
}

export function pageDom(html: string): PageDom {
  const body = html.replace(/<script[\s\S]*?<\/script>/g, "").replace(/<style[\s\S]*?<\/style>/g, "");
  const all: PageElement[] = [];
  for (const m of body.matchAll(/<([a-z][a-z0-9]*)\b([^<>]*)>([^<]*)/g)) {
    const attrs = new Map<string, string>();
    for (const a of m[2].matchAll(/([a-z-]+)(?:="([^"]*)")?/g)) attrs.set(a[1], unescape(a[2] ?? ""));
    const id = attrs.get("id");
    if (!id) continue;
    const after = body.slice((m.index ?? 0) + m[0].length);
    const firstOption = m[1] === "select" ? (/^\s*<option value="([^"]*)"/.exec(after)?.[1] ?? null) : null;
    all.push(element(m[1], id, attrs, unescape(m[3]), firstOption));
  }
  const withId = (id: string) => all.filter((e) => e.id === id);
  const dom: PageDom = {
    getElementById: (id) => withId(id)[0] ?? null,
    only(id) {
      const found = withId(id);
      if (found.length !== 1) throw new Error(`#${id} is on ${found.length} elements of the page${found.length ? ` (${found.map((e) => e.tag).join(", ")})` : ""}`);
      return found[0];
    },
    duplicates: () => [...new Set(all.map((e) => e.id))].filter((id) => withId(id).length > 1).map((id) => `${id}: ${withId(id).map((e) => e.tag).join(" and ")}`),
    type(id, value) {
      const e = dom.only(id);
      e.value = value;
      e.oninput?.call(e);
      e.onchange?.call(e);
    },
    ids: () => all.map((e) => e.id),
    withAttribute: (name) => all.filter((e) => e.getAttribute(name) !== null),
    body: element("body", "", new Map(), "", null),
  };
  return dom;
}

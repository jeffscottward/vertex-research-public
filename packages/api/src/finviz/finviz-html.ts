// Reads parts of a Finviz page. Pure. The page is untrusted input, so each step takes linear time and
// markup is removed from every text. Shared by the stock, list and industry pages.

const ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  apos: "'",
  gt: ">",
  lt: "<",
  nbsp: " ",
  quot: '"',
  rarr: "→",
};

const codePoint = (code: number): string =>
  Number.isInteger(code) && code > 0 && code <= 0x10_ff_ff
    ? String.fromCodePoint(code)
    : "";

const decode = (value: string): string =>
  value.replace(
    /&(?:#(\d{1,7})|#x([\da-f]{1,6})|([a-z]{2,6}));/giu,
    (whole, decimal?: string, hex?: string, name?: string) => {
      if (decimal !== undefined) return codePoint(Number(decimal));
      if (hex !== undefined) return codePoint(Number.parseInt(hex, 16));
      return ENTITIES[String(name).toLowerCase()] ?? whole;
    }
  );

/** Text of at most `max` characters without NUL and half surrogate pairs: jsonb cannot store them. */
export const storable = (text: string, max: number): string =>
  text.slice(0, max).replace(/[\0\p{Surrogate}]/gu, "");

/** Visible text of a fragment: tags out, entities decoded, white space collapsed, length capped. */
export const plain = (fragment: string, max = 300): string =>
  storable(
    decode(fragment.replace(/<[^<>]*>/gu, " "))
      .replace(/\s+/gu, " ")
      .trim(),
    max
  );

export type Element = Readonly<{ attributes: string; body: string }>;

/**
 * The innermost elements of one tag, in page order. The page is untrusted, so the time must stay
 * linear: one forward scan for the tags, and each character is in at most one element.
 */
export const elements = (
  html: string,
  tag: "a" | "table" | "td" | "th" | "tr"
) => {
  const found: Element[] = [];
  let open = -1;
  for (const { 0: token, index } of html.matchAll(
    new RegExp(`<${tag}(?=[\\s>])|</${tag}>`, "gu")
  )) {
    if (!token.startsWith("</")) {
      open = index;
      continue;
    }
    if (open === -1) continue;
    const element = html.slice(open, index);
    // The first ">" outside a quoted attribute value.
    const start = /^(?:[^>"]|"[^"]*")*>/u.exec(element)?.[0].length ?? 0;
    found.push({
      attributes: element.slice(0, start),
      body: element.slice(start),
    });
    open = -1;
  }
  return found;
};

/** Decoded value of `name="..."` in the attributes of one tag, or null. */
export const attribute = (attributes: string, name: string): string | null => {
  const start = attributes.indexOf(` ${name}="`);
  if (start === -1) return null;
  const from = start + name.length + 3;
  return decode(attributes.slice(from, attributes.indexOf('"', from)));
};

export const property = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)[key]
    : undefined;

export const list = (value: unknown): readonly unknown[] =>
  Array.isArray(value) ? value : [];

export const finite = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

/** Cell texts of the rows of the table whose first header cells are `headers`. */
export const tableRows = (
  html: string,
  headers: readonly string[]
): string[][] => {
  const table = elements(html, "table").find(({ body }) => {
    const shown = elements(body, "th").map((header) => plain(header.body));
    return headers.every((header, index) => shown[index] === header);
  });
  return elements(table?.body ?? "", "tr").map((row) =>
    elements(row.body, "td").map(({ body }) => body)
  );
};

/** From the first `open` up to the next `close`, or "" when one of them is missing. */
export const firstPart = (
  html: string,
  open: string,
  close: string
): string => {
  const start = html.indexOf(open);
  const end = html.indexOf(close, start);
  return start === -1 || end === -1 ? "" : html.slice(start, end);
};

/** A ticker as Finviz writes it (BRK-B). */
export const TICKER = /^[A-Z][A-Z0-9-]{0,11}$/u;

/**
 * other_page: not the page that was asked for (a bot check, a login page or a notice).
 * unreadable: the right page, but not in the known form.
 */
export type FinvizPageResult<T> =
  | Readonly<{ type: "detail"; detail: T }>
  | Readonly<{ type: "unreadable" }>
  | Readonly<{ type: "other_page" }>;

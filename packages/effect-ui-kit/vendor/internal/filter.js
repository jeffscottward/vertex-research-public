const defaults = {
  usage: "search",
  sensitivity: "base",
  ignorePunctuation: true
};
const cache = /*#__PURE__*/new Map();
const uneven = /[^\p{L}\p{N}]|\P{ASCII}/u;
const marked = /\p{M}/u;
const cluster = /\P{M}\p{M}*|\p{M}+/gu;
const anywhere = (at, text, query) => {
  for (let i = 0; i <= text - query; i++) {
    if (at(i)) return true;
  }
  return false;
};
const atStart = at => at(0);
const atEnd = (at, text, query) => text >= query && at(text - query);
const make = (locale, options) => {
  const collator = new Intl.Collator(locale, options);
  const same = (a, b) => collator.compare(a, b) === 0;
  // Ignored punctuation and marks make a match's length differ from the
  // query's, so such text is compared again by cluster: a letter with its
  // marks, as in Swedish "ö" is a different letter from "o".
  const ignored = new Map();
  const clusters = text => (text.match(cluster) ?? []).filter(part => {
    let skip = ignored.get(part);
    if (skip === undefined) {
      ignored.set(part, skip = collator.compare(part, "") === 0);
    }
    return !skip;
  });
  // Composed, so either Unicode form matches the same. A plain slice could
  // split a letter from its mark, so it only runs on text without marks.
  const match = where => (text, query) => {
    if (query === "") return true;
    const composed = text.normalize("NFC");
    const composedQuery = query.normalize("NFC");
    if (!marked.test(composed) && where(from => same(composed.slice(from, from + composedQuery.length), composedQuery), composed.length, composedQuery.length)) return true;
    if (!uneven.test(composed) && !uneven.test(composedQuery)) return false;
    const parts = clusters(composedQuery);
    if (parts.length === 0) return false;
    const all = clusters(composed);
    const joined = parts.join("");
    return where(from => same(all.slice(from, from + parts.length).join(""), joined), all.length, parts.length);
  };
  return {
    contains: match(anywhere),
    startsWith: match(atStart),
    endsWith: match(atEnd)
  };
};
export const textFilter = (locale, options) => {
  const key = options === undefined ? String(locale) : JSON.stringify([locale ?? null, options]);
  let filter = cache.get(key);
  if (filter === undefined) {
    cache.set(key, filter = make(locale, {
      ...defaults,
      ...options
    }));
  }
  return filter;
};

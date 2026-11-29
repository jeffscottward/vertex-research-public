/**
 * What the runtime matches an owner by: the key it adopts, else its definition. A key is its own.
 *
 * @internal
 */
export const keyOf = owner => {
  const at = typeof owner === "function" ? owner.definition : owner;
  return at.sharedKey ?? at;
};
const none = [];
const cache = /*#__PURE__*/new WeakMap();
/**
 * A definition's `reads` entries, in order. `self` is the component `make` built from it, which an
 * entry for `"self"` names: `make` reads them first, and every later read is of the ones it kept.
 *
 * @internal
 */
export const readsOf = (definition, self) => {
  const declared = definition.reads;
  if (declared === undefined) return none;
  let reads = cache.get(declared);
  if (reads === undefined) {
    reads = Object.entries(declared).map(([name, entry]) => {
      const long = "owner" in entry ? entry : {
        owner: entry
      };
      const owner = long.owner === "self" ? self : long.owner;
      return {
        name,
        owner,
        key: keyOf(owner),
        optional: long.optional === true,
        report: long.report,
        onChange: long.onChange
      };
    });
    cache.set(declared, reads);
  }
  return reads;
};
const missing = (name, read) => {
  throw new Error(`${name} reads the shared state of ${read.key.name}, and nothing supplies it: render it below a ${read.key.name}`);
};
/** @internal */
export const values = (name, reads, lookup) => {
  const out = {};
  for (const read of reads) {
    out[read.name] = lookup !== undefined ? lookup(read.owner, read.optional) : read.optional ? undefined : missing(name, read);
  }
  return out;
};
/**
 * What an owner shares, reading the owners above it through `lookup`.
 *
 * @internal
 */
export const ownerValue = (definition, model, props, lookup) => definition.shares({
  model,
  props,
  reads: values(definition.name, readsOf(definition), lookup)
});
/** @internal */
export const record = (component, lookup) => {
  const reads = readsOf(component.definition);
  return reads.length === 0 ? undefined : values(component.definition.name, reads, lookup);
};
/** @internal */
export const unsupplied = (name, reads) => {
  const out = {};
  for (const read of reads) {
    if (read.optional) out[read.name] = undefined;else {
      Object.defineProperty(out, read.name, {
        enumerable: true,
        get: () => missing(name, read)
      });
    }
  }
  return Object.freeze(out);
};
/**
 * Throws for a definition whose `reads` gives one owner two `onChange`s: a reader gets one message per
 * round of an owner. Aliases of an owner with one `onChange` among them are fine. Throws too for an
 * entry for `"self"` that isn't optional, or in a component that shares nothing.
 *
 * @internal
 */
export const check = definition => {
  const {
    name,
    reads: declared
  } = definition;
  if (declared === undefined) return;
  const handled = new Map();
  for (const [key, entry] of Object.entries(declared)) {
    if (!("owner" in entry)) continue;
    if (entry.owner === "self") {
      if (definition.shares === undefined) {
        throw new Error(`${name} reads its own kind under ${key}, so it must share state: add shares`);
      }
      if (entry.optional !== true) {
        throw new Error(`${name} reads its own kind under ${key}, and the outermost one has none above it: add optional: true`);
      }
    }
    if (entry.onChange === undefined) continue;
    const owner = keyOf(entry.owner === "self" ? definition : entry.owner);
    const before = handled.get(owner);
    if (before !== undefined) {
      throw new Error(`${name} lists ${owner.name} under ${before} and ${key}, each with an onChange. A reader gets one message per change of an owner: keep one onChange.`);
    }
    handled.set(owner, key);
  }
};

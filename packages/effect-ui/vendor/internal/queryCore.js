/**
 * The part of `Query` every app carries: its host signals, its problems sink,
 * its key format and the cache's service key. The rest of the module is
 * reached through `loaded`, which `Query` sets when an app imports it, so an
 * app without queries doesn't bundle the cache.
 *
 * @internal
 */
import * as Context from "effect/Context";
import * as Equal from "effect/Equal";
import * as AsyncResult from "effect/reactivity/AsyncResult";
/** Copies a span's ids, so a stored context doesn't keep the span alive. */
export const spanContextOf = span => ({
  traceId: span.traceId,
  spanId: span.spanId,
  sampled: span.sampled
});
/**
 * `Query`'s functions, once an app has imported it. A query, a bound
 * `queries` record and a snapshot can only exist after that.
 *
 * @internal
 */
export let loaded;
/** @internal */
export const load = module => {
  loaded = module;
};
// -----------------------------------------------------------------------------
// What a component and a watch carry
// -----------------------------------------------------------------------------
/**
 * A component's bound `queries`. `undefined` without any.
 *
 * @internal
 */
export const boundOf = component => component["~queries"];
/** @internal */
export const markerKey = "~@effect/ui/Component/watchMarker";
/** @internal */
export const groupKey = "~@effect/ui/Component/watchGroup";
/** @internal */
export const markerOf = subscription => subscription[markerKey];
/** @internal */
export const groupOf = subscription => subscription[groupKey];
/** @internal */
export const isWatchKey = key => key.startsWith("~query/");
// -----------------------------------------------------------------------------
// The cache
// -----------------------------------------------------------------------------
/** @internal */
export const CacheTypeId = "~@effect/ui/Query/Cache";
/** @internal */
export const CacheCellTypeId = "~@effect/ui/Query/CacheCell";
/**
 * The key of `Query.Cache`, to provide the service without importing `Query`.
 *
 * @internal
 */
export const CacheKey = /*#__PURE__*/Context.Service("@effect/ui/Query/Cache");
/** Adds a listener to a set. Returns its removal. */
export const addListener = (listeners, listener) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
/**
 * A settable signal, for tests and for host Layers.
 *
 * @internal
 */
export const makeSignal = (initial = true) => {
  let current = initial;
  const listeners = new Set();
  // The changes being delivered, each with the listeners subscribed when it
  // was set. A `set` made by a listener waits here for the ones before it.
  let queue;
  return {
    get: () => current,
    subscribe: listener => addListener(listeners, {
      listener
    }),
    set: value => {
      if (value === current) return;
      current = value;
      const change = [value, Array.from(listeners)];
      if (queue !== undefined) return void queue.push(change);
      queue = [change];
      try {
        for (const [next, subscribed] of queue) {
          for (const sub of subscribed) {
            if (listeners.has(sub)) sub.listener(next);
          }
        }
      } finally {
        queue = undefined;
      }
    }
  };
};
const alwaysTrue = {
  get: () => true,
  subscribe: () => () => {}
};
/** @internal */
export const Visibility = /*#__PURE__*/Context.Reference("@effect/ui/Query/Visibility", {
  defaultValue: () => alwaysTrue
});
/** @internal */
export const Connectivity = /*#__PURE__*/Context.Reference("@effect/ui/Query/Connectivity", {
  defaultValue: () => alwaysTrue
});
/** @internal */
export const Problems = /*#__PURE__*/Context.Reference("@effect/ui/Query/Problems", {
  // oxlint-disable-next-line no-console
  defaultValue: () => problem => console.warn(problem.message)
});
/** @internal */
export const Shipped = /*#__PURE__*/Context.Reference("@effect/ui/Query/Shipped", {
  defaultValue: () => undefined
});
/** @internal */
export const Persistence = /*#__PURE__*/Context.Reference("@effect/ui/Query/Persistence", {
  defaultValue: () => undefined
});
/**
 * `Equal.equals`, except that two Failures also compare their previous
 * Success, which AsyncResult's own equality ignores.
 *
 * @internal
 */
export const sameResult = (a, b) => Equal.equals(a, b) && !(AsyncResult.isAsyncResult(a) && a._tag === "Failure" && !Equal.equals(a.previousSuccess, b.previousSuccess));
/** @internal */
export const report = (ctx, problem) => {
  try {
    Context.get(ctx, Problems)(problem);
  } catch {}
};
// -----------------------------------------------------------------------------
// Keys
// -----------------------------------------------------------------------------
// A fixed name for the kind of a leaf. Never its value, nor anything the value can set, such as its string tag: a
// key can hold a secret.
const kindOf = leaf => {
  switch (typeof leaf) {
    case "number":
      return "a non-finite number";
    case "undefined":
      return "undefined";
    case "object":
      return "a class instance";
    default:
      return "a " + typeof leaf;
  }
};
/** @internal */
export class NonJsonLeaf {
  kind;
  constructor(leaf) {
    this.kind = kindOf(leaf);
  }
}
/**
 * Canonical JSON: sorted object keys, `undefined` properties dropped, no
 * whitespace, `-0` kept apart from `0`. It parses back with `JSON.parse`.
 * Throws a `NonJsonLeaf` on a leaf JSON can't carry.
 *
 * @internal
 */
export const canonical = u => {
  if (u === null || typeof u === "boolean") return String(u);
  if (typeof u === "string") return JSON.stringify(u);
  if (typeof u === "number") {
    if (!Number.isFinite(u)) throw new NonJsonLeaf(u);
    return Object.is(u, -0) ? "-0" : String(u);
  }
  if (Array.isArray(u)) {
    const parts = [];
    // Not `map`: a hole must throw too.
    for (let i = 0; i < u.length; i++) parts.push(canonical(u[i]));
    return "[" + parts.join(",") + "]";
  }
  if (typeof u === "object") {
    const proto = Object.getPrototypeOf(u);
    if (proto !== Object.prototype && proto !== null) throw new NonJsonLeaf(u);
    const o = u;
    const parts = [];
    for (const key of Object.keys(o).sort()) {
      if (o[key] !== undefined) {
        parts.push(JSON.stringify(key) + ":" + canonical(o[key]));
      }
    }
    return "{" + parts.join(",") + "}";
  }
  throw new NonJsonLeaf(u);
};

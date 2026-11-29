import * as Schema from "effect/Schema";
/**
 * The axis a list runs along, which decides which arrow keys move through it.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export const Orientation = /*#__PURE__*/Schema.Literals(["horizontal", "vertical"]);
/**
 * What `step` and `target` do at the ends of a list.
 *
 * - `"none"`: stay on the first or last item.
 * - `"wrap"`: jump from the last item to the first and back.
 * - `"escape"`: return `-1` past either end, so a highlight can clear before
 *   entering the other end on the next press.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export const Loop = /*#__PURE__*/Schema.Literals(["none", "wrap", "escape"]);
/**
 * Returns `true` when an item is defined and not disabled.
 *
 * @stability experimental
 * @category guards
 * @since 0.1.0
 */
export const available = item => item !== undefined && item.disabled !== true;
/**
 * Returns the `next` and `previous` arrow key names for an `orientation` and
 * reading direction.
 *
 * @stability experimental
 * @category navigation
 * @since 0.1.0
 */
export const arrowKeys = (orientation, rtl = false) => orientation === "vertical" ? {
  next: "ArrowDown",
  previous: "ArrowUp"
} : {
  next: rtl ? "ArrowLeft" : "ArrowRight",
  previous: rtl ? "ArrowRight" : "ArrowLeft"
};
/**
 * Moves an index by one step (`1` or `-1`) within `[0, last]`, following
 * `loop` at the ends. Returns `-1` when `last < 0` or when `loop` is
 * `"escape"` and the step leaves the list.
 *
 * @stability experimental
 * @category navigation
 * @since 0.1.0
 */
export const step = (at, last, direction, loop = "wrap") => {
  if (last < 0) return -1;
  if (at === -1) return direction === 1 ? 0 : last;
  const next = at + direction;
  if (next >= 0 && next <= last) return next;
  return loop === "none" ? at : loop === "escape" ? -1 : direction === 1 ? 0 : last;
};
/**
 * Resolves a key press to the next list index, or `undefined` when `key` is
 * not a navigation key for the given `orientation`.
 *
 * Handles `Home`, `End`, and the arrow keys of `orientation` (swapped when
 * `rtl` is `true` for `"horizontal"`). Returns `-1` when the list is empty
 * (`last < 0`) or when `loop` is `"escape"` and the press leaves the list.
 *
 * @stability experimental
 * @category navigation
 * @since 0.1.0
 */
export const target = (key, options) => {
  const {
    at,
    last,
    loop
  } = options;
  const {
    next,
    previous
  } = arrowKeys(options.orientation ?? "vertical", options.rtl);
  if (key === "Home") return last < 0 ? -1 : 0;
  if (key === "End") return last < 0 ? -1 : last;
  if (key === next) return step(at, last, 1, loop);
  if (key === previous) return step(at, last, -1, loop);
  return undefined;
};
/**
 * Returns `true` when a keydown payload is an unmodified, non-composing
 * navigation key (`Home`, `End`, or the arrow keys for `orientation`).
 *
 * Use it in a view or `parts` `keydown` handler with `{ preventDefault: true }`
 * to cancel the browser default only for matching keys.
 *
 * @stability experimental
 * @category guards
 * @since 0.1.0
 */
export const isKey = (event, orientation = "vertical") => {
  if (event.composing || event.alt || event.ctrl || event.meta || event.shift) return false;
  const {
    next,
    previous
  } = arrowKeys(orientation, false);
  return event.key === next || event.key === previous || event.key === "Home" || event.key === "End";
};

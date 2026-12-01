/**
 * Matches typed prefixes against enabled items in a labelled list, with
 * repeated-letter cycling. Use it to add type-to-jump navigation to a picker.
 *
 * Keep `Typeahead.State` in your component's Model, call `Typeahead.step` in
 * `update`, and use `Typeahead.waitReset` to send a message that resets the
 * buffer after a pause.
 *
 * **Example** (Typing to jump and cycling on repeated letters)
 *
 * ```ts import.meta.vitest
 * import { Typeahead } from "@effect/ui-kit"
 *
 * const items = [
 *   { label: "Apple" },
 *   { label: "Apricot", disabled: true },
 *   { label: "Avocado" },
 *   { label: "Banana" }
 * ]
 *
 * const first = Typeahead.step(Typeahead.initial, "a", items, -1)
 * if (first.index !== 0) throw new Error("should match Apple")
 *
 * // Repeating the same letter cycles past disabled Apricot to Avocado.
 * const second = Typeahead.step(first.state, "a", items, first.index)
 * if (second.index !== 2) throw new Error("should cycle to Avocado")
 *
 * // Resetting clears the buffer so typing starts fresh.
 * const cleared = Typeahead.reset(second.state)
 * if (Typeahead.isTyping(cleared)) throw new Error("buffer should be cleared")
 * ```
 *
 * @stability experimental
 * @since 0.1.0
 */
import * as Command from "@effect/ui/Command";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { available } from "./ListNavigation.js";
const defaultDelay = 750;
/**
 * The typeahead buffer stored in a component's Model.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export const State = /*#__PURE__*/Schema.Struct({
  typed: Schema.String,
  typedFrom: Schema.Number,
  matched: Schema.Number
});
/**
 * The initial empty `State`.
 *
 * @stability experimental
 * @category constants
 * @since 0.1.0
 */
export const initial = {
  typed: "",
  typedFrom: -1,
  matched: -1
};
const matchOf = (items, text, start) => {
  if (items.length === 0) return -1;
  const lower = text.toLowerCase();
  const from = (start % items.length + items.length) % items.length;
  for (let offset = 0; offset < items.length; offset++) {
    const index = (from + offset) % items.length;
    const item = items[index];
    if (available(item) && item.label.toLowerCase().startsWith(lower)) {
      return index;
    }
  }
  return -1;
};
/**
 * Appends `key` to the buffer and returns the next state and matching index
 * (`-1` if no item matches). A new search starts after `from` (the start of
 * `items` when `from` is `-1`).
 *
 * Matching is case-insensitive and skips disabled items. Pressing the same
 * single letter repeatedly cycles through items starting with that letter,
 * unless an enabled item's label begins with that letter doubled (such as
 * `"Aaron"`). A space that fails to extend a match is kept in the buffer so
 * multi-word labels can still match; any other unmatched key clears it.
 *
 * @stability experimental
 * @category matching
 * @since 0.1.0
 */
export const step = (state, key, items, from = -1) => {
  let typed = state.typed;
  let typedFrom = typed === "" ? from : state.typedFrom;
  if (typed.toLowerCase() === key.toLowerCase() && matchOf(items, typed + key, 0) === -1) {
    typed = "";
    typedFrom = state.matched;
  }
  typed += key;
  const index = matchOf(items, typed, typedFrom + 1);
  if (index !== -1) {
    return {
      state: {
        typed,
        typedFrom,
        matched: index
      },
      index
    };
  }
  return {
    state: {
      typed: key === " " ? typed : "",
      typedFrom,
      matched: state.matched
    },
    index
  };
};
/**
 * Clears the buffered text so the next key starts a fresh search.
 *
 * @stability experimental
 * @category matching
 * @since 0.1.0
 */
export const reset = state => state.typed === "" ? state : {
  ...state,
  typed: ""
};
/**
 * Returns `true` while characters are buffered in `state`.
 *
 * Use it to distinguish a Space pressed mid-word (part of typeahead) from a
 * standalone Space (which activates the highlighted item or opens a trigger).
 *
 * @stability experimental
 * @category guards
 * @since 0.1.0
 */
export const isTyping = state => state.typed !== "";
/**
 * Returns `true` when a keydown payload is a single printable character that
 * is not part of an IME composition and has no `Alt`, `Ctrl` or `Meta`
 * modifier.
 *
 * @stability experimental
 * @category guards
 * @since 0.1.0
 */
export const isPrintable = event => !event.composing && event.key.length === 1 && !event.alt && !event.ctrl && !event.meta;
/**
 * The reset timer Command. In stories, resolve it with
 * `.resolve(Typeahead.WaitReset, undefined)`.
 *
 * Waits `delay` milliseconds (750 ms when omitted). Each new
 * run interrupts the previous one in the same component instance.
 *
 * @stability experimental
 * @category commands
 * @since 0.1.0
 */
export const WaitReset = /*#__PURE__*/Command.make("Typeahead.waitReset", {
  args: {
    delay: /*#__PURE__*/Schema.optional(Schema.Number)
  },
  mode: "switch"
}, ({
  delay
}) => Effect.sleep(Duration.millis(delay ?? defaultDelay)));
/**
 * Creates a Command that sends `onComplete`'s message after `delay`
 * milliseconds (default: 750). Running it again restarts the timer.
 *
 * @stability experimental
 * @category commands
 * @since 0.1.0
 */
export const waitReset = (onComplete, delay) => Command.map(WaitReset.make(delay === undefined ? {} : {
  delay
}), onComplete);

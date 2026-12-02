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
import type * as Html from "@effect/ui/html/Html";
import * as Schema from "effect/Schema";
/**
 * A labelled item for `step`. Disabled items are skipped.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface Item {
    readonly label: string;
    readonly disabled?: boolean | undefined;
}
/**
 * The typeahead buffer stored in a component's Model.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const State: Schema.Struct<{
    readonly typed: Schema.String;
    readonly typedFrom: Schema.Number;
    readonly matched: Schema.Number;
}>;
/**
 * The typeahead buffer stored in a component's Model.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type State = typeof State.Type;
/**
 * The result of `step`: the next `State` to store in the Model, and `index`,
 * the index of the matched item in `items` or `-1` when nothing matched.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface Step {
    readonly state: State;
    readonly index: number;
}
/**
 * The subset of `Html.KeyPayload` that `isPrintable` inspects.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type KeyEvent = Pick<Html.KeyPayload, "key" | "alt" | "ctrl" | "meta" | "composing">;
/**
 * The initial empty `State`.
 *
 * @stability experimental
 * @category constants
 * @since 0.1.0
 */
export declare const initial: State;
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
export declare const step: (state: State, key: string, items: ReadonlyArray<Item>, from?: number) => Step;
/**
 * Clears the buffered text so the next key starts a fresh search.
 *
 * @stability experimental
 * @category matching
 * @since 0.1.0
 */
export declare const reset: (state: State) => State;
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
export declare const isTyping: (state: State) => boolean;
/**
 * Returns `true` when a keydown payload is a single printable character that
 * is not part of an IME composition and has no `Alt`, `Ctrl` or `Meta`
 * modifier.
 *
 * @stability experimental
 * @category guards
 * @since 0.1.0
 */
export declare const isPrintable: (event: KeyEvent) => boolean;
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
export declare const WaitReset: Command.Factory<{
    readonly delay?: number | undefined;
}, void>;
/**
 * Creates a Command that sends `onComplete`'s message after `delay`
 * milliseconds (default: 750). Running it again restarts the timer.
 *
 * @stability experimental
 * @category commands
 * @since 0.1.0
 */
export declare const waitReset: <Msg>(onComplete: () => Msg, delay?: number | undefined) => Command.Mapped<Command.Issued<void, never, void, "Effect">, Msg>;
//# sourceMappingURL=Typeahead.d.ts.map
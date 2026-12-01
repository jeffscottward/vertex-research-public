import type * as Component from "@effect/ui/Component";
import * as UiSchema from "@effect/ui/UiSchema";
import * as View from "@effect/ui/View";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
/**
 * Which characters a one-time code field accepts: digits, letters, both, or
 * anything that isn't whitespace.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const OTPFieldValidationType: Schema.Literals<readonly ["numeric", "alpha", "alphanumeric", "none"]>;
/**
 * Which characters a one-time code field accepts.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type OTPFieldValidationType = typeof OTPFieldValidationType.Type;
/**
 * The virtual keyboard a one-time code field asks for, as the `inputmode`
 * attribute names them.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const OTPFieldInputMode: Schema.Literals<readonly ["none", "text", "tel", "url", "email", "numeric", "decimal", "search"]>;
/**
 * The virtual keyboard a one-time code field asks for.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type OTPFieldInputMode = typeof OTPFieldInputMode.Type;
/**
 * Props for the state of an `OTPField`.
 *
 * **Details**
 *
 * - `value`: the code, a `Redacted<string>`. The slots show it with
 *   whitespace and the characters `validationType` rejects removed, cut to
 *   `length`.
 * - `length`: the number of slots, a positive whole number.
 * - `id`: the first slot's id. The others get `id-2`, `id-3` and so on,
 *   so a `<label for>` focuses the first slot. Left out, each slot keeps
 *   the id the consumer gave it.
 * - `validationType`: `"numeric"` by default, `"alpha"`,
 *   `"alphanumeric"`, or `"none"` to accept any character and leave the
 *   rule to the consumer's `update`.
 * - `mask`: draws each slot as a password input, unless the slot has a
 *   `type` of its own.
 * - `inputMode`: the virtual keyboard. By default `"numeric"` for a
 *   numeric field, `"text"` for letters, and none for `"none"`.
 * - `autoComplete`: the `autocomplete` of the first slot and the hidden
 *   input, `"one-time-code"` by default. The other slots get `"off"`.
 * - `autoSubmit`: submits the form the field belongs to once the stored
 *   code is complete.
 * - `disabled`: disables every slot and the hidden input, so the field
 *   takes no focus, reports nothing and submits nothing.
 * - `readOnly`: keeps focus and the navigation keys, and drops every edit.
 * - `required`: the form doesn't submit while the code is empty.
 * - `name`: the name the form submits the code under.
 * - `form`: the id of the form the field belongs to, when it isn't inside
 *   it.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const OTPFieldProps: Schema.Struct<{
    readonly value: Schema.Redacted<Schema.String>;
    readonly length: Schema.Number;
    readonly id: Schema.optional<Schema.String>;
    readonly validationType: Schema.optional<Schema.Literals<readonly ["numeric", "alpha", "alphanumeric", "none"]>>;
    readonly mask: Schema.optional<Schema.Boolean>;
    readonly inputMode: Schema.optional<Schema.Literals<readonly ["none", "text", "tel", "url", "email", "numeric", "decimal", "search"]>>;
    readonly autoComplete: Schema.optional<Schema.String>;
    readonly autoSubmit: Schema.optional<Schema.Boolean>;
    readonly disabled: Schema.optional<Schema.Boolean>;
    readonly readOnly: Schema.optional<Schema.Boolean>;
    readonly required: Schema.optional<Schema.Boolean>;
    readonly name: Schema.optional<Schema.String>;
    readonly form: Schema.optional<Schema.String>;
}>;
/**
 * The props of an `OTPField`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type OTPFieldProps = typeof OTPFieldProps.Type;
/**
 * How the user changed the code: `"input-change"` for typing, an input
 * method or autofill, `"input-clear"` for emptying a slot, `"input-paste"`
 * for a paste, and `"keyboard"` for Backspace and Delete.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const OTPFieldUpdateReason: Schema.Literals<readonly ["input-change", "input-clear", "input-paste", "keyboard"]>;
/**
 * How the user changed the code.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type OTPFieldUpdateReason = typeof OTPFieldUpdateReason.Type;
/**
 * How the user entered text: `"input-change"` for typing, an input method
 * or autofill, and `"input-paste"` for a paste.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const OTPFieldEntryReason: Schema.Literals<readonly ["input-change", "input-paste"]>;
/**
 * How the user entered text.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type OTPFieldEntryReason = typeof OTPFieldEntryReason.Type;
/**
 * What a one-time code field emits.
 *
 * **Details**
 *
 * - `Updated`: asks for the code in `value`. Store `value` and pass it back
 *   as the `value` prop, changed if need be, such as in upper case. Until
 *   then the slots go on showing the old code.
 * - `Completed`: the consumer answered text the user typed or pasted by
 *   storing a code that fills every slot. `value` is the stored code, so a
 *   consumer that synchronously changes or shortens what it stores gets the
 *   code it kept, or no event. If `value` doesn't change right away, the
 *   field still completes if the next `value` change stores the exact
 *   complete code it asked for before another edit arrives; an unrelated
 *   code or a newer edit discards it. A complete code pasted over the same
 *   code reports it again. Backspace and Delete never complete a code.
 * - `Rejected`: the text the user typed or pasted held characters the
 *   field dropped, or more characters than the field has slots. `value` is
 *   that text as entered. The accepted part, if any, is reported by
 *   `Updated`.
 *
 * Every `value` is a `Redacted<string>`.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const OTPFieldEvents: UiSchema.TaggedEnum<{
    readonly Completed: Schema.TaggedStruct<"Completed", {
        readonly value: Schema.Redacted<Schema.String>;
        readonly reason: Schema.Literals<readonly ["input-change", "input-paste"]>;
    }>;
    readonly Rejected: Schema.TaggedStruct<"Rejected", {
        readonly value: Schema.Redacted<Schema.String>;
        readonly reason: Schema.Literals<readonly ["input-change", "input-paste"]>;
    }>;
    readonly Updated: Schema.TaggedStruct<"Updated", {
        readonly value: Schema.Redacted<Schema.String>;
        readonly reason: Schema.Literals<readonly ["input-change", "input-clear", "input-paste", "keyboard"]>;
    }>;
}>;
/**
 * What an `OTPField` emits.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type OTPFieldEvents = typeof OTPFieldEvents.Type;
type SlotOf<B extends View.PartTarget<"input">> = ReturnType<B["attr"]>;
/**
 * A headless one-time code field. Call it with the consumer's `h`, the
 * `props`, an `onEmit` for its events, and a `view` closure that draws the
 * root with `otpField.root(h.div)` and, inside it, one
 * `otpField.input({ element: h.input, index })` for each slot.
 *
 * **Details**
 *
 * The parts also return `value`, a `Redacted<string>` of the code the slots
 * show, `length`, and `complete`, `filled`, `focused`, `disabled`,
 * `readOnly` and `required` as booleans, for markup that depends on them.
 *
 * The field's own attributes win over the ones the consumer set on the
 * builder before the part, including the ones a state leaves absent:
 *
 * - `root`: `role="group"`, `data-disabled`, `data-readonly`,
 *   `data-required`, `data-complete`, `data-filled` and `data-focused`
 * - `input`: the `value` property, `id` when the `id` prop is set,
 *   `inputmode`, `autocomplete`, `autocorrect`, `spellcheck`,
 *   `enterkeyhint`, `maxlength`, `tabindex`, `form`, `pattern`,
 *   `readonly`, `required`, `disabled`, `aria-disabled`, which it never
 *   sets, and the same data attributes as the root, with `data-filled` for
 *   the slot's own character
 *
 * A part writes them when it is applied, so an attribute the consumer
 * chains after the part is the consumer's to answer for. Two are left to
 * the consumer: a slot's own `type` is kept, and the field writes
 * `password` or `text` only on a slot with none; and a slot's
 * `aria-label` or `aria-labelledby` is kept, and the field names only a
 * slot with neither. A root with `aria-label` and no `aria-labelledby`
 * keeps its `id`, and gets one if it has none.
 *
 * A slot handles `input`, `compositionend`, `keydown`, `paste`,
 * `mousedown`, `focus` and `blur` on a layer of its own, so the
 * consumer's handlers for them still run. It cancels the keys it handles,
 * every paste, and the mouse press, which would otherwise put a caret
 * beside the character. A key held with Alt, and a navigation key held
 * with Shift, keep their default.
 *
 * The root has a mount, which reads its CSS `direction`. The field
 * follows the nearest `DirectionProvider` above it or, without one, that
 * direction, and swaps Left and Right in a right-to-left layout.
 *
 * History restore saves nothing of it: after Back, forward or a reload it
 * starts from `init`.
 *
 * @stability experimental
 * @category components
 * @since 0.1.0
 */
export declare const OTPField: Component.Headless<{
    readonly value: Redacted.Redacted<string>;
    readonly length: number;
    readonly id?: string | undefined;
    readonly validationType?: "alpha" | "alphanumeric" | "none" | "numeric" | undefined;
    readonly mask?: boolean | undefined;
    readonly inputMode?: "decimal" | "email" | "none" | "numeric" | "search" | "tel" | "text" | "url" | undefined;
    readonly autoComplete?: string | undefined;
    readonly autoSubmit?: boolean | undefined;
    readonly disabled?: boolean | undefined;
    readonly readOnly?: boolean | undefined;
    readonly required?: boolean | undefined;
    readonly name?: string | undefined;
    readonly form?: string | undefined;
}, {
    readonly _tag: "Completed";
    readonly value: Redacted.Redacted<string>;
    readonly reason: "input-change" | "input-paste";
} | {
    readonly _tag: "Rejected";
    readonly value: Redacted.Redacted<string>;
    readonly reason: "input-change" | "input-paste";
} | {
    readonly _tag: "Updated";
    readonly value: Redacted.Redacted<string>;
    readonly reason: "input-change" | "input-clear" | "input-paste" | "keyboard";
}, {
    value: Redacted.Redacted<string>;
    length: number;
    complete: boolean;
    filled: boolean;
    focused: boolean;
    disabled: boolean;
    readOnly: boolean;
    required: boolean;
    root: View.Part<string, [], never>;
    input: (<B extends View.PartTarget<"input">>({ element, index }: {
        readonly element: B;
        readonly index: number;
    }) => SlotOf<B>) & Pick<View.Part<"input", [index: number], never>, "~R">;
}, never, never, never, never, never, never>;
export {};
//# sourceMappingURL=OTPField.d.ts.map
import * as Schema from "effect/Schema";
/**
 * Props for the state of a `Fieldset`.
 *
 * **Details**
 *
 * - `disabled`: disables the `<fieldset>` with the native `disabled`
 *   attribute, which disables every control inside it, sets `data-disabled`
 *   on both parts, and disables each `Field` inside.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const FieldsetProps: Schema.Struct<{
    readonly disabled: Schema.optional<Schema.Boolean>;
}>;
/**
 * The props of a `Fieldset`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type FieldsetProps = typeof FieldsetProps.Type;
/**
 * A headless fieldset. Call it with the consumer's `h`, the `props`, and a
 * `view` closure that draws the root with `fieldset.root(h.fieldset)` and,
 * inside it, the legend with `fieldset.legend(h.div)` and the fields.
 *
 * **Details**
 *
 * The parts also return `disabled` as a boolean, for markup that depends
 * on it.
 *
 * The fieldset's own attributes win over the ones the consumer set on the
 * builder before the part, including the ones a state leaves absent:
 *
 * - `root`: `disabled`, `aria-disabled`, which it never sets, and
 *   `data-disabled`. `aria-labelledby` is a token list: the legend's id is
 *   added to the consumer's own.
 * - `legend`: `id` and `data-disabled`
 *
 * A part writes them when it is applied, so an attribute the consumer
 * chains after the part is the consumer's to answer for.
 *
 * The fieldset shares `{ disabled }` with the components in its `view`
 * closure, which is how a `Field` inside reads it.
 *
 * @stability experimental
 * @category components
 * @since 0.1.0
 */
export declare const Fieldset: import("@effect/ui/Component").Headless<{
    readonly disabled?: boolean | undefined;
}, never, {
    disabled: boolean;
    root: import("@effect/ui/View").Part<"fieldset", [], never>;
    legend: import("@effect/ui/View").Part<string, [], never>;
}, never, never, import("@effect/ui/Component").Shared<"Fieldset">, {
    readonly disabled: boolean;
}, never, never>;
//# sourceMappingURL=Fieldset.d.ts.map
import type * as Validation from "@effect/ui/Validation";
import * as View from "@effect/ui/View";
import * as Schema from "effect/Schema";
/**
 * Props for the state a field reports on its parts.
 *
 * **Details**
 *
 * - `id`: the control's `id` and the label's `for`; generated if omitted.
 *   If another component writes the control's ID, pass the same `id` to both.
 * - `disabled`: disables the control with the native `disabled`
 *   attribute, sets `data-disabled` on every part and hides the error.
 *   Left out, the control keeps its own `disabled`. A disabled `Fieldset`
 *   around the field does the same, whatever this prop says.
 * - `invalid`: `true` marks the field invalid, with `data-invalid` on
 *   every part and, while the field is enabled, `aria-invalid` on the
 *   control and the error shown. `false` marks it valid, with
 *   `data-valid`. Left out, the field is neither, as before it was
 *   validated.
 * - `described`: the field draws a `description`, so the control points
 *   at it with `aria-describedby`.
 * - `dirty`: sets `data-dirty`. The consumer knows the value the field
 *   started with, so it says whether the value differs.
 * - `filled`: sets `data-filled`. The consumer holds the value, so it
 *   says whether there is one.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const FieldProps: Schema.Struct<{
    readonly id: Schema.optional<Schema.String>;
    readonly disabled: Schema.optional<Schema.Boolean>;
    readonly invalid: Schema.optional<Schema.Boolean>;
    readonly described: Schema.optional<Schema.Boolean>;
    readonly dirty: Schema.optional<Schema.Boolean>;
    readonly filled: Schema.optional<Schema.Boolean>;
}>;
/**
 * The props of a `Field`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type FieldProps = typeof FieldProps.Type;
/**
 * Maps a `Validation.Field` from `@effect/ui` to `Field`'s `invalid` and
 * `filled` props.
 *
 * **Details**
 *
 * - `invalid`: `true` for `Invalid`, `false` for `Valid`, and `undefined`
 *   for `NotValidated` and `Validating`, so a field that hasn't shown yet or
 *   is waiting on a check shows neither `data-invalid` nor `data-valid`.
 * - `filled`: `true` unless the field is `empty`.
 *
 * **Example** (Mapping a validated field to `Field` props)
 *
 * ```ts import.meta.vitest
 * import { Validation } from "@effect/ui"
 * import { fieldValidationProps } from "@effect/ui-kit"
 *
 * const Login = Validation.make({
 *   email: { required: "Email is required", rules: [Validation.Rule.email()] }
 * })
 *
 * let state = Login.init({ email: "" })
 * let props = fieldValidationProps(Login.validate(state).fields.email)
 * if (props.invalid !== undefined || props.filled) throw new Error("a field not validated yet has a verdict")
 *
 * state = Login.submit(state)
 * props = fieldValidationProps(Login.validate(state).fields.email)
 * if (props.invalid !== true || props.filled) throw new Error("the empty field isn't invalid after submit")
 *
 * state = Login.change(state, "email", "ada@example.com")
 * props = fieldValidationProps(Login.validate(state).fields.email)
 * if (props.invalid !== false || !props.filled) throw new Error("the filled field isn't valid")
 * ```
 *
 * @stability experimental
 * @category helpers
 * @since 0.1.0
 */
export declare const fieldValidationProps: (field: Validation.Field<unknown>) => {
    readonly invalid: boolean | undefined;
    readonly filled: boolean;
};
/**
 * A headless field. Call it with the consumer's `h`, the `props`, and a
 * `view` closure that draws the root with `field.root(h.div)` and, inside it,
 * the label, the control, and the description and error when it has them.
 *
 * **Details**
 *
 * The parts also return `disabled`, `invalid`, `valid`, `touched`,
 * `dirty`, `filled` and `focused` as booleans, for markup that depends on
 * them.
 *
 * The field's own attributes win over the ones the consumer set on the
 * builder before the part, including the ones a state leaves absent:
 *
 * - every part: the data attributes
 * - `label`: `for`, the control's id
 * - `control`: `id` and `aria-invalid`
 * - `member`: `aria-invalid`
 * - `legend` and `description`: `id`
 * - `error`: `id` and `role="alert"`
 *
 * A part writes them when it is applied, so an attribute the consumer
 * chains after it is the consumer's to answer for. Leave the control's
 * `id` to the field: the label points at it.
 *
 * `control` and `member` add the ids of the description and the shown
 * error to the element's `aria-describedby`, next to the consumer's own,
 * set before the part or after it. `group` adds the legend's id to
 * `aria-labelledby` the same way.
 *
 * `group` sets `role="group"` when the element is built, unless it is a
 * `<fieldset>` or has a role of its own by then, such as one chained
 * after the part or another kit call's. `aria-invalid` isn't allowed on a
 * group, so it goes on the members only.
 *
 * A disabled field writes `disabled` and `data-disabled` on the control,
 * and on each member, when the element is built, so they win over what
 * the consumer chains and over another kit call on the same element. It
 * also leaves out the hidden input a checkbox or a switch drawn on the
 * control keeps its form value in, so a disabled field submits nothing.
 * An enabled field does none of it, so the control keeps its own.
 *
 * `control` handles `focus` and `blur` on a layer of its own, so the
 * consumer's handlers for them, and another kit call's, still run.
 * `focusWithin` and `group` do the same with `focusin` and `focusout`, and
 * `member` handles no focus event. A disabled field shows no focus, and
 * isn't touched until it is enabled and left. A field disabled while its
 * control has focus drops the focus, and shows it again only when the
 * control is focused again. A control that loses focus because something
 * disabled it, such as a `<fieldset disabled>` the field doesn't read,
 * doesn't touch the field either.
 *
 * The field reads the nearest `Fieldset` above it, if there is one, and is
 * disabled while that fieldset or its own `disabled` prop says so.
 *
 * History restore saves `touched` and not `focused`, so after Back, forward
 * or a reload the field shows as touched and unfocused.
 *
 * @stability experimental
 * @category components
 * @since 0.1.0
 */
export declare const Field: import("@effect/ui/Component").Headless<{
    readonly id?: string | undefined;
    readonly disabled?: boolean | undefined;
    readonly invalid?: boolean | undefined;
    readonly described?: boolean | undefined;
    readonly dirty?: boolean | undefined;
    readonly filled?: boolean | undefined;
}, never, {
    disabled: boolean;
    invalid: boolean;
    valid: boolean;
    touched: boolean;
    dirty: boolean;
    filled: boolean;
    focused: boolean;
    root: View.Part<string, [], never>;
    label: View.Part<"label", [], never>;
    control: View.Part<"button" | "input" | "select" | "textarea", [], never>;
    legend: View.Part<string, [], never>;
    focusWithin: View.Part<string, [], never>;
    group: View.Part<string, [], never>;
    member: View.Part<"button" | "input" | "select" | "textarea", [], never>;
    description: View.Part<string, [], never>;
    error: <B extends View.PartTarget<string>>(element: B) => ReturnType<B["attr"]> | undefined;
}, never, never, never, never, never, never>;
//# sourceMappingURL=Field.d.ts.map
import * as Component from "@effect/ui/Component";
import * as UiSchema from "@effect/ui/UiSchema";
import * as Schema from "effect/Schema";
/**
 * `Submitted` reports a submit of the form, with its named controls:
 * `fields` holds the first value of each name, and `entries` every name and
 * value in document order, for names used more than once. Files are left
 * out.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const FormEvents: UiSchema.TaggedEnum<{
    readonly Submitted: Schema.TaggedStruct<"Submitted", {
        fields: Schema.$Record<Schema.String, Schema.String>;
        entries: Schema.$Array<Schema.Tuple<readonly [Schema.String, Schema.String]>>;
    }>;
}>;
/**
 * What a `Form` emits.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type FormEvents = typeof FormEvents.Type;
/**
 * A headless form. Call it with the consumer's `h`, an `onEmit` for
 * `Submitted`, and a `view` closure that draws the root with
 * `form.root(h.form)` around the fields and the submit button.
 *
 * **Details**
 *
 * `root(form)` returns the builder it was given, so the consumer chains
 * classes, attributes and children on it. It takes only a `<form>`.
 *
 * The form's `novalidate` wins over the one the consumer set on the builder
 * before the part. The part writes it when it is applied, so an attribute the
 * consumer chains after `form.root(...)` is the consumer's to answer for.
 *
 * `root` handles `submit` on a layer of its own, so a `submit` handler the
 * consumer adds to the form still runs, after the form's.
 *
 * Every submit emits `Submitted`, and then, once the render is committed,
 * the form focuses the first control with `aria-invalid="true"`, inside it or
 * naming it with `form`.
 *
 * @stability experimental
 * @category components
 * @since 0.1.0
 */
export declare const Form: Component.Headless<{}, {
    readonly _tag: "Submitted";
    readonly fields: {
        readonly [x: string]: string;
    };
    readonly entries: readonly (readonly [string, string])[];
}, {
    root: import("@effect/ui/View").Part<"form", [], never>;
}, never, never, never, never, never, never>;
//# sourceMappingURL=Form.d.ts.map
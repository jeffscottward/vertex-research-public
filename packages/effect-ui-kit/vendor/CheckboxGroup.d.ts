import * as UiSchema from "@effect/ui/UiSchema";
import * as Schema from "effect/Schema";
/**
 * Props for the value of a `CheckboxGroup` and the checkboxes it holds.
 *
 * **Details**
 *
 * - `value`: the values of the ticked members. Required: the consumer owns
 *   it.
 * - `allValues`: the values of every member, in order. Needed for a parent
 *   checkbox: without it a `parent` checkbox follows its own `checked`.
 * - `disabled`: disables every checkbox in the group and sets
 *   `data-disabled` on the root.
 * - `name`: the form name of each member that has no `name` of its own.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const CheckboxGroupProps: Schema.Struct<{
    readonly value: Schema.$Array<Schema.String>;
    readonly allValues: Schema.optional<Schema.$Array<Schema.String>>;
    readonly disabled: Schema.optional<Schema.Boolean>;
    readonly name: Schema.optional<Schema.String>;
}>;
/**
 * The props of a `CheckboxGroup`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type CheckboxGroupProps = typeof CheckboxGroupProps.Type;
/**
 * `Updated` asks for the ticked values in `value`, after a member or the
 * parent was clicked. Store them and pass them back as `value`.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const CheckboxGroupEvents: UiSchema.TaggedEnum<{
    readonly Updated: Schema.TaggedStruct<"Updated", {
        readonly value: Schema.$Array<Schema.String>;
    }>;
}>;
/**
 * What a `CheckboxGroup` emits.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type CheckboxGroupEvents = typeof CheckboxGroupEvents.Type;
/**
 * A headless checkbox group. Call it with the consumer's `h`, the `props`,
 * and a `view` closure that draws the root with `checkboxGroup.root(h.div)` and the
 * checkboxes inside it.
 *
 * **Details**
 *
 * The parts also return `value` and `disabled`, for markup that depends on
 * them.
 *
 * The root writes `role="group"` and `data-disabled` over what the consumer
 * set on the builder before the part, including a `data-disabled` the state
 * leaves absent. An attribute the consumer chains after the part is the
 * consumer's to answer for.
 *
 * A click on a disabled group's checkboxes emits nothing.
 *
 * @stability experimental
 * @category components
 * @since 0.1.0
 */
export declare const CheckboxGroup: import("@effect/ui/Component").Headless<{
    readonly value: readonly string[];
    readonly allValues?: readonly string[] | undefined;
    readonly disabled?: boolean | undefined;
    readonly name?: string | undefined;
}, {
    readonly _tag: "Updated";
    readonly value: readonly string[];
}, {
    value: readonly string[];
    disabled: boolean;
    root: import("@effect/ui/View").Part<string, [], never>;
}, never, {
    readonly _tag: "ToggledItem";
    readonly value: string;
} | {
    readonly _tag: "ToggledParent";
}, import("@effect/ui/Component").Shared<"CheckboxGroup">, {
    readonly value: readonly string[];
    readonly disabled: boolean;
    readonly name: string | null;
    readonly parent: {
        readonly checked: boolean;
        readonly indeterminate: boolean;
        readonly controls: string;
    } | null;
}, {
    readonly value: string;
    readonly disabled: boolean;
    readonly id: string;
} | null, import("@effect/ui/Component").SharedKey<"CheckboxGroup", {
    readonly value: readonly string[];
    readonly disabled: boolean;
    readonly name: string | null;
    readonly parent: {
        readonly checked: boolean;
        readonly indeterminate: boolean;
        readonly controls: string;
    } | null;
}, {
    readonly _tag: "ToggledItem";
    readonly value: string;
} | {
    readonly _tag: "ToggledParent";
}, {
    readonly value: string;
    readonly disabled: boolean;
    readonly id: string;
} | null>>;
//# sourceMappingURL=CheckboxGroup.d.ts.map
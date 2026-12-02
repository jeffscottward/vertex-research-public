import * as UiSchema from "@effect/ui/UiSchema";
import * as Schema from "effect/Schema";
/**
 * The direction a toggle group's items run in, which picks its arrow keys.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const ToggleGroupOrientation: Schema.Literals<readonly ["horizontal", "vertical"]>;
/**
 * The direction a toggle group's items run in.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type ToggleGroupOrientation = typeof ToggleGroupOrientation.Type;
declare const itemSchema: <S extends Schema.Codec<string, string>>(value: S) => Schema.Struct<{
    readonly value: S;
    readonly disabled: Schema.optional<Schema.Boolean>;
}>;
/**
 * One item of a toggle group: the `value` its `item` part is drawn with,
 * and whether it is disabled.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const ToggleGroupItem: Schema.Struct<{
    readonly value: Schema.String;
    readonly disabled: Schema.optional<Schema.Boolean>;
}>;
/**
 * One item of a toggle group.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type ToggleGroupItem<V extends string = string> = ReturnType<typeof itemSchema<Schema.Codec<V, string>>>["Type"];
declare const propsSchema: <S extends Schema.Codec<string, string>>(value: S) => Schema.Struct<{
    readonly value: Schema.$Array<S>;
    readonly items: Schema.$Array<Schema.Struct<{
        readonly value: S;
        readonly disabled: Schema.optional<Schema.Boolean>;
    }>>;
    readonly disabled: Schema.optional<Schema.Boolean>;
    readonly multiple: Schema.optional<Schema.Boolean>;
    readonly orientation: Schema.optional<Schema.Literals<readonly ["horizontal", "vertical"]>>;
    readonly loopFocus: Schema.optional<Schema.Boolean>;
}>;
/**
 * Props for the state of a `ToggleGroup`.
 *
 * **Details**
 *
 * - `value`: the values of the pressed items. Required: the consumer owns
 *   it.
 * - `items`: every item, in the order they are drawn. Required. A disabled
 *   item ignores clicks and is skipped by the arrow keys.
 * - `disabled`: disables every item.
 * - `multiple`: lets several items be pressed at once. Off by default, so
 *   pressing an item releases the others.
 * - `orientation`: `"horizontal"` by default, which moves with Right and
 *   Left, or `"vertical"`, which moves with Down and Up.
 * - `loopFocus`: the arrow keys wrap from the last item to the first and
 *   back. On by default.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const ToggleGroupProps: Schema.Struct<{
    readonly value: Schema.$Array<Schema.String>;
    readonly items: Schema.$Array<Schema.Struct<{
        readonly value: Schema.String;
        readonly disabled: Schema.optional<Schema.Boolean>;
    }>>;
    readonly disabled: Schema.optional<Schema.Boolean>;
    readonly multiple: Schema.optional<Schema.Boolean>;
    readonly orientation: Schema.optional<Schema.Literals<readonly ["horizontal", "vertical"]>>;
    readonly loopFocus: Schema.optional<Schema.Boolean>;
}>;
/**
 * The props of a `ToggleGroup`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type ToggleGroupProps<V extends string = string> = ReturnType<typeof propsSchema<Schema.Codec<V, string>>>["Type"];
declare const eventsSchema: <S extends Schema.Codec<string, string>>(value: S) => UiSchema.TaggedEnum<{
    readonly Toggled: Schema.TaggedStruct<"Toggled", {
        readonly value: Schema.$Array<S>;
    }>;
}>;
/**
 * What a toggle group emits.
 *
 * **Details**
 *
 * - `Toggled`: asks for the group's value in `value`. Pressing an item
 *   gives `[value]` and pressing the pressed one gives `[]`. With
 *   `multiple`, the item's value is added at the end or removed. Store it
 *   and pass it back as the `value` prop. A disabled group or item emits
 *   nothing.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const ToggleGroupEvents: UiSchema.TaggedEnum<{
    readonly Toggled: Schema.TaggedStruct<"Toggled", {
        readonly value: Schema.$Array<Schema.String>;
    }>;
}>;
/**
 * What a `ToggleGroup` emits.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type ToggleGroupEvents<V extends string = string> = ReturnType<typeof eventsSchema<Schema.Codec<V, string>>>["Type"];
/**
 * Creates a toggle group whose selected values, items, `item` part and
 * `Toggled` event use the supplied string-valued schema.
 *
 * The schema must encode to a string. Create the component once at module
 * level: each call creates a new component. The existing `ToggleGroup` export
 * uses `Schema.String`.
 *
 * **Example** (A toggle group typed by a literal union)
 *
 * ```ts import.meta.vitest
 * import { UiSchema } from "@effect/ui"
 * import { Html, HtmlServer } from "@effect/ui/html"
 * import { makeToggleGroup } from "@effect/ui-kit"
 * import { Effect, Schema } from "effect"
 *
 * const Align = Schema.Literals(["left", "center", "right"])
 * const AlignToggleGroup = makeToggleGroup({ value: Align })
 * const items = Align.literals.map((value) => ({ value }))
 *
 * const Message = UiSchema.TaggedEnum({ Aligned: { align: Schema.Array(Align) } })
 *
 * const Editor = Html.component({
 *   name: "Editor",
 *   model: Schema.Struct({ align: Schema.Array(Align) }),
 *   message: Message
 * }).make({
 *   init: () => ({ align: ["left" as const] }),
 *   update: {
 *     Aligned: ($, { align }) => $.evolve({ align })
 *   },
 *   view: (h, model) =>
 *     AlignToggleGroup(h, {
 *       props: { value: model.align, items },
 *       // `value` is ReadonlyArray<"left" | "center" | "right">
 *       onEmit: ({ value }) => Message.Aligned({ align: value }),
 *       view: (toggleGroup) =>
 *         toggleGroup.root(h.div.attr("aria-label", "Alignment")).children(
 *           items.map(({ value }) =>
 *             toggleGroup.item({ element: h.button, value }).children(value)
 *           )
 *         )
 *     })
 * })
 *
 * const { html } = await Effect.runPromise(HtmlServer.renderToHtml(Editor, {}))
 * if (!html.includes('aria-pressed="true"')) throw new Error("no item is pressed")
 * ```
 *
 * @stability experimental
 * @category components
 * @since 0.1.0
 */
export declare const makeToggleGroup: <V extends string>(options: {
    readonly value: Schema.Codec<V, string>;
}) => import("@effect/ui/Component").Headless<{
    readonly value: readonly V[];
    readonly items: readonly {
        readonly value: V;
        readonly disabled?: boolean | undefined;
    }[];
    readonly disabled?: boolean | undefined;
    readonly multiple?: boolean | undefined;
    readonly orientation?: "horizontal" | "vertical" | undefined;
    readonly loopFocus?: boolean | undefined;
}, {
    readonly _tag: "Toggled";
    readonly value: readonly V[];
}, {
    value: readonly V[];
    disabled: boolean;
    multiple: boolean;
    orientation: "horizontal" | "vertical";
    root: import("@effect/ui/View").Part<"div", [], never>;
    item: (<B extends import("./internal/attributes.ts").Keyed<"button">>({ element, value }: {
        readonly element: B;
        readonly value: V;
    }) => ReturnType<B["attr"]>) & Pick<import("@effect/ui/View").Part<"button", [value: V], never>, "~R">;
}, never, never, never, never, never, never>;
/**
 * A headless toggle group. Call it with the consumer's `h`, the `props`,
 * an `onEmit` for `Toggled`, and a `view` closure that draws the root with
 * `toggleGroup.root(h.div)` and, inside it, one
 * `toggleGroup.item({ element: h.button, value })` for each item.
 *
 * **Details**
 *
 * The parts also return `value`, `disabled`, `multiple` and
 * `orientation`, resolved, for markup that depends on them.
 *
 * The group's own attributes win over the ones the consumer set on the
 * builder before the part, including the ones a state leaves absent:
 *
 * - `root`: `role="group"`, `data-orientation`, `data-disabled` and
 *   `data-multiple`
 * - `item`: `type="button"`, `aria-pressed`, `disabled`, `aria-disabled`,
 *   which it never sets, `tabindex`, `data-pressed` and `data-disabled`
 *
 * A part writes them when it is applied, so an attribute the consumer
 * chains after the part is the consumer's to answer for.
 *
 * An item handles `click`, `focus` and `keydown` on a layer of its own,
 * so the consumer's handlers for them still run. It cancels only the keys
 * it moves focus with.
 *
 * The group follows the nearest `DirectionProvider` above it or, without
 * one, the root's CSS `direction`. Inside a
 * `Toolbar`, an item writes no `tabindex` and handles no `focus` or
 * `keydown`. The toolbar's `disabled` disables the group, and a disabled
 * toolbar item disables the group's item with the same value.
 *
 * @stability experimental
 * @category components
 * @since 0.1.0
 */
export declare const ToggleGroup: import("@effect/ui/Component").Headless<{
    readonly value: readonly string[];
    readonly items: readonly {
        readonly value: string;
        readonly disabled?: boolean | undefined;
    }[];
    readonly disabled?: boolean | undefined;
    readonly multiple?: boolean | undefined;
    readonly orientation?: "horizontal" | "vertical" | undefined;
    readonly loopFocus?: boolean | undefined;
}, {
    readonly _tag: "Toggled";
    readonly value: readonly string[];
}, {
    value: readonly string[];
    disabled: boolean;
    multiple: boolean;
    orientation: "horizontal" | "vertical";
    root: import("@effect/ui/View").Part<"div", [], never>;
    item: (<B extends import("./internal/attributes.ts").Keyed<"button">>({ element, value }: {
        readonly element: B;
        readonly value: string;
    }) => ReturnType<B["attr"]>) & Pick<import("@effect/ui/View").Part<"button", [value: string], never>, "~R">;
}, never, never, never, never, never, never>;
export {};
//# sourceMappingURL=ToggleGroup.d.ts.map
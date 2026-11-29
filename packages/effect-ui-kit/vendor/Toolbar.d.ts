import * as Component from "@effect/ui/Component";
import * as View from "@effect/ui/View";
import * as Schema from "effect/Schema";
import { type Keyed } from "./internal/attributes.ts";
/**
 * The direction a toolbar's items run in, which picks its arrow keys.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const ToolbarOrientation: Schema.Literals<readonly ["horizontal", "vertical"]>;
/**
 * The direction a toolbar's items run in.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type ToolbarOrientation = typeof ToolbarOrientation.Type;
/**
 * One item of a toolbar: the `value` its part is drawn with, and its state.
 *
 * **Details**
 *
 * - `disabled`: the item is disabled.
 * - `focusableWhenDisabled`: a disabled item stays focusable and in the
 *   arrow keys' order. On by default.
 *
 * A link is never disabled, so leave both off a link's entry.
 * - `group`: the `value` of the entry in `groups` whose `group` part is drawn
 *   around the item, so a disabled group disables it.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const ToolbarItem: Schema.Struct<{
    readonly value: Schema.String;
    readonly disabled: Schema.optional<Schema.Boolean>;
    readonly focusableWhenDisabled: Schema.optional<Schema.Boolean>;
    readonly group: Schema.optional<Schema.String>;
}>;
/**
 * One item of a toolbar.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type ToolbarItem = typeof ToolbarItem.Type;
/**
 * One group of a toolbar: the `value` its `group` part is drawn with, and
 * whether it disables the items inside.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const ToolbarGroup: Schema.Struct<{
    readonly value: Schema.String;
    readonly disabled: Schema.optional<Schema.Boolean>;
}>;
/**
 * One group of a toolbar.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type ToolbarGroup = typeof ToolbarGroup.Type;
/**
 * Props for the state of a `Toolbar`.
 *
 * **Details**
 *
 * - `items`: every button, link and input, in the order they are drawn.
 *   Required.
 * - `groups`: every group drawn with the `group` part. None by default.
 * - `disabled`: disables every button and input.
 * - `orientation`: `"horizontal"` by default, which moves with Right and
 *   Left, or `"vertical"`, which moves with Down and Up.
 * - `loopFocus`: the arrow keys wrap from the last item to the first and
 *   back. On by default.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const ToolbarProps: Schema.Struct<{
    readonly items: Schema.$Array<Schema.Struct<{
        readonly value: Schema.String;
        readonly disabled: Schema.optional<Schema.Boolean>;
        readonly focusableWhenDisabled: Schema.optional<Schema.Boolean>;
        readonly group: Schema.optional<Schema.String>;
    }>>;
    readonly groups: Schema.optional<Schema.$Array<Schema.Struct<{
        readonly value: Schema.String;
        readonly disabled: Schema.optional<Schema.Boolean>;
    }>>>;
    readonly disabled: Schema.optional<Schema.Boolean>;
    readonly orientation: Schema.optional<Schema.Literals<readonly ["horizontal", "vertical"]>>;
    readonly loopFocus: Schema.optional<Schema.Boolean>;
}>;
/**
 * The props of a `Toolbar`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type ToolbarProps = typeof ToolbarProps.Type;
/**
 * A headless toolbar. Call it with the consumer's `h`, the `props`, and a `view`
 * closure that draws the root with `toolbar.root(h.div)` and, inside it, one
 * `toolbar.button`, `toolbar.link` or `toolbar.input` for each item.
 *
 * **Details**
 *
 * The parts also return `disabled` and `orientation`, resolved, and
 * `isDisabled(value)`, whether an item is disabled by its entry, its group or
 * the toolbar.
 *
 * The toolbar's own attributes win over the ones the consumer set on the
 * builder before the part, including the ones a state leaves absent:
 *
 * - `root`: `role="toolbar"`, `aria-orientation`, `data-orientation` and
 *   `data-disabled`
 * - `group`: `role="group"`, `data-orientation` and `data-disabled`
 * - `button`: `type="button"`, `tabindex`, `disabled`, `aria-disabled`,
 *   `data-orientation`, `data-disabled` and `data-focusable`
 * - `input`: the same but `type`, and `readonly` while it is disabled and
 *   focusable, which keeps the consumer's otherwise
 * - `link`: `tabindex` and `data-orientation`
 * - `separator`: `role="separator"`, `aria-orientation` and
 *   `data-orientation`
 *
 * A part writes them when it is applied. A button or input writes
 * `disabled`, `aria-disabled` and `data-disabled` again on the finished
 * element, over a `Button` stacked outside it.
 *
 * Each item handles `focus` and `keydown` on a layer of its own, so the
 * consumer's handlers for them still run. A button or link cancels only the
 * keys it moves focus with, and an input none. A disabled, focusable button
 * cancels its clicks, and replaces a click handler set outside its layer.
 *
 * The toolbar shares `{ disabled, orientation, disabledItems }` with the
 * components in its `view` closure, `disabledItems` holding the values of
 * the disabled items. A `ToggleGroup` inside reads all three, and a `Menu`
 * or `Select` its `orientation`. It follows the nearest
 * `DirectionProvider` above it or, without one, the root's CSS `direction`.
 *
 * @stability experimental
 * @category components
 * @since 0.1.0
 */
export declare const Toolbar: Component.Headless<{
    readonly items: readonly {
        readonly value: string;
        readonly disabled?: boolean | undefined;
        readonly focusableWhenDisabled?: boolean | undefined;
        readonly group?: string | undefined;
    }[];
    readonly groups?: readonly {
        readonly value: string;
        readonly disabled?: boolean | undefined;
    }[] | undefined;
    readonly disabled?: boolean | undefined;
    readonly orientation?: "horizontal" | "vertical" | undefined;
    readonly loopFocus?: boolean | undefined;
}, never, {
    disabled: boolean;
    orientation: "horizontal" | "vertical";
    isDisabled: (value: string) => boolean;
    root: View.Part<"div", [], never>;
    group: (<B extends View.PartTarget<"div">>({ element, value }: {
        readonly element: B;
        readonly value: string;
    }) => ReturnType<B["attr"]>) & Pick<View.Part<"div", [value: string], never>, "~R">;
    button: (<B extends Keyed<"button">>({ element, value }: {
        readonly element: B;
        readonly value: string;
    }) => ReturnType<B["attr"]>) & Pick<View.Part<"button", [value: string, off: boolean, focusable: boolean], never>, "~R">;
    link: (<B extends Keyed<"a">>({ element, value }: {
        readonly element: B;
        readonly value: string;
    }) => ReturnType<B["attr"]>) & Pick<View.Part<"a", [value: string], never>, "~R">;
    input: (<B extends Keyed<"input">>({ element, value }: {
        readonly element: B;
        readonly value: string;
    }) => ReturnType<B["attr"]>) & Pick<View.Part<"input", [value: string], never>, "~R">;
    separator: View.Part<"div", [], never>;
}, never, never, Component.Shared<"Toolbar">, {
    readonly disabled: boolean;
    readonly orientation: "horizontal" | "vertical";
    readonly disabledItems: readonly string[];
}, never, Component.SharedKey<"Toolbar", {
    readonly disabled: boolean;
    readonly orientation: "horizontal" | "vertical";
    readonly disabledItems: readonly string[];
}, never, never>>;
//# sourceMappingURL=Toolbar.d.ts.map
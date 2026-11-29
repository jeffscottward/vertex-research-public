import type * as Component from "@effect/ui/Component";
import * as UiSchema from "@effect/ui/UiSchema";
import * as View from "@effect/ui/View";
import * as Schema from "effect/Schema";
import { type Keyed } from "./internal/attributes.ts";
import { type TransitionStatus } from "./internal/transition.ts";
/**
 * Controls which item's panel is open, how the menu runs, and where the
 * popup appears.
 *
 * **Details**
 *
 * - `value`: the `value` of the trigger whose panel is open, or `null`.
 *   Required: the consumer owns it.
 * - `orientation`: `"horizontal"` by default, where Right and Left move
 *   focus and Down opens a panel. `"vertical"` uses Down and Up, and Right.
 * - `delay`: milliseconds the mouse rests on a trigger before its panel
 *   opens, 50 by default.
 * - `closeDelay`: milliseconds after the pointer leaves the triggers and the
 *   popup before a panel opened by hover closes, 50 by default.
 * - `side`, `align`, `sideOffset`, `alignOffset`, `collisionAvoidance`,
 *   `collisionBoundary`, `collisionPadding`, `sticky`, `arrowPadding`,
 *   `disableAnchorTracking`, `positionMethod`, `anchor` and `topLayer`: as
 *   `Positioning` describes them. The popup shows below the trigger by
 *   default.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const NavigationMenuProps: Schema.Struct<{
    readonly side: Schema.optional<Schema.Literals<readonly ["top", "bottom", "left", "right", "inline-start", "inline-end"]>>;
    readonly align: Schema.optional<Schema.Literals<readonly ["start", "center", "end"]>>;
    readonly sideOffset: Schema.optional<Schema.Number>;
    readonly alignOffset: Schema.optional<Schema.Number>;
    readonly collisionAvoidance: Schema.optional<Schema.Struct<{
        readonly side: Schema.optional<Schema.Literals<readonly ["flip", "shift", "none"]>>;
        readonly align: Schema.optional<Schema.Literals<readonly ["flip", "shift", "none"]>>;
        readonly fallbackAxisSide: Schema.optional<Schema.Literals<readonly ["start", "end", "none"]>>;
    }>>;
    readonly collisionBoundary: Schema.optional<Schema.Union<readonly [Schema.Literal<"clipping-ancestors">, Schema.Struct<{
        readonly id: Schema.String;
    }>, Schema.Struct<{
        readonly x: Schema.Number;
        readonly y: Schema.Number;
        readonly width: Schema.Number;
        readonly height: Schema.Number;
    }>]>>;
    readonly collisionPadding: Schema.optional<Schema.Union<readonly [Schema.Number, Schema.Struct<{
        readonly top: Schema.optional<Schema.Number>;
        readonly right: Schema.optional<Schema.Number>;
        readonly bottom: Schema.optional<Schema.Number>;
        readonly left: Schema.optional<Schema.Number>;
    }>]>>;
    readonly sticky: Schema.optional<Schema.Boolean>;
    readonly arrowPadding: Schema.optional<Schema.Number>;
    readonly positionMethod: Schema.optional<Schema.Literals<readonly ["absolute", "fixed"]>>;
    readonly disableAnchorTracking: Schema.optional<Schema.Boolean>;
    readonly anchor: Schema.optional<Schema.Union<readonly [Schema.String, Schema.Struct<{
        readonly x: Schema.Number;
        readonly y: Schema.Number;
        readonly width: Schema.Number;
        readonly height: Schema.Number;
    }>]>>;
    readonly topLayer: Schema.optional<Schema.Boolean>;
    readonly value: Schema.NullOr<Schema.String>;
    readonly orientation: Schema.optional<Schema.Literals<readonly ["horizontal", "vertical"]>>;
    readonly delay: Schema.optional<Schema.Number>;
    readonly closeDelay: Schema.optional<Schema.Number>;
}>;
/**
 * The props of a `NavigationMenu`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type NavigationMenuProps = typeof NavigationMenuProps.Type;
/**
 * Why a navigation menu asks to open a panel: a press on its trigger, the
 * mouse resting on it, or the key that opens it.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const NavigationMenuOpenReason: Schema.Literals<readonly ["trigger-press", "trigger-hover", "list-navigation"]>;
/**
 * Why a navigation menu asks to open a panel.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type NavigationMenuOpenReason = typeof NavigationMenuOpenReason.Type;
/**
 * Why a navigation menu asks to close: a second press on the trigger, the
 * pointer leaving a panel opened by hover, a press outside, Escape, focus
 * leaving, or a press on a link with `closeOnClick`.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const NavigationMenuDismissReason: Schema.Literals<readonly ["trigger-press", "trigger-hover", "outside-press", "escape-key", "focus-out", "link-press"]>;
/**
 * Why a navigation menu asks to close.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type NavigationMenuDismissReason = typeof NavigationMenuDismissReason.Type;
/**
 * `RequestedOpen` asks for the panel of the trigger with `value` to open,
 * with the reason. It is also emitted while another panel is open.
 * `RequestedClose` asks for the open panel to close, with the reason. The
 * consumer decides whether to change `value`. `Settled` reports that the
 * transitions and animations of an open or a close finished.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const NavigationMenuEvents: UiSchema.TaggedEnum<{
    readonly RequestedClose: Schema.TaggedStruct<"RequestedClose", {
        readonly reason: Schema.Literals<readonly ["trigger-press", "trigger-hover", "outside-press", "escape-key", "focus-out", "link-press"]>;
    }>;
    readonly RequestedOpen: Schema.TaggedStruct<"RequestedOpen", {
        readonly value: Schema.String;
        readonly reason: Schema.Literals<readonly ["trigger-press", "trigger-hover", "list-navigation"]>;
    }>;
    readonly Settled: Schema.TaggedStruct<"Settled", {
        readonly open: Schema.Boolean;
    }>;
}>;
/**
 * What a `NavigationMenu` emits.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type NavigationMenuEvents = typeof NavigationMenuEvents.Type;
/**
 * Where a navigation menu's popup is in its transitions: `"starting"` for
 * the first frame after it opens, `"ending"` while it closes, `null`
 * otherwise.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type NavigationMenuTransitionStatus = TransitionStatus;
/**
 * A headless navigation menu with panels. Call it with the consumer's `h`
 * and a `view` closure that draws the root, the list and its items with
 * triggers and links, and the portal with the parts inside it.
 *
 * **Details**
 *
 * `trigger({ element, value, disabled })` returns `element`: `value` names
 * the item, and is what `RequestedOpen` carries and `value` takes.
 * `link({ element, active, closeOnClick })` returns `element`: `active`
 * marks the link to the page being shown, as in `NavigationLinks`, and
 * `closeOnClick` asks to close the open panel, with `link-press`, when the
 * link is pressed, without returning focus to the trigger. Both are `false`
 * when left out.
 *
 * The parts also return plain values for markup that depends on them:
 * `value`, the item the popup shows, through its exit transition; `open`;
 * `mounted`, whether the popup shows; `transitionStatus`; `openReason`;
 * and `side` and `align`, where the popup is.
 *
 * Each part's attributes win over the ones the consumer set on the builder
 * it passes in, including the ones a state leaves absent: `type`,
 * `disabled`, `aria-expanded` and `aria-disabled` on the trigger;
 * `aria-current` on the link; `popover` or `hidden` on the portal; `id`
 * and `role` on the positioner; `id` on the popup; `id` and
 * `aria-hidden` on the arrow; the data attributes on every part; and
 * `data-navigation-item` and `data-navigation-menu-trigger`, which the list
 * tells its triggers and links by, and `data-navigation-menu`, which the
 * root is found by. The trigger adds the popup's id to the consumer's
 * `aria-controls` while its panel is open. The viewport's children are
 * drawn inside its `data-current` container. The portal's box and the
 * positioner's and the arrow's position are added after the consumer's inline
 * style. A handler
 * the consumer adds to a part runs after the menu's own.
 *
 * Two menus under one parent each need a `key`.
 *
 * It emits `RequestedOpen`, `RequestedClose` and `Settled`.
 *
 * On the server and on a host that doesn't run mounts, an open panel
 * renders, but isn't placed.
 *
 * History restore saves nothing of it: after Back, forward or a reload it
 * starts from `init`.
 *
 * @stability experimental
 * @category components
 * @since 0.1.0
 */
export declare const NavigationMenu: Component.Headless<{
    readonly side?: "bottom" | "inline-end" | "inline-start" | "left" | "right" | "top" | undefined;
    readonly align?: "center" | "end" | "start" | undefined;
    readonly sideOffset?: number | undefined;
    readonly alignOffset?: number | undefined;
    readonly collisionAvoidance?: {
        readonly side?: "flip" | "none" | "shift" | undefined;
        readonly align?: "flip" | "none" | "shift" | undefined;
        readonly fallbackAxisSide?: "end" | "none" | "start" | undefined;
    } | undefined;
    readonly collisionBoundary?: "clipping-ancestors" | {
        readonly id: string;
    } | {
        readonly x: number;
        readonly y: number;
        readonly width: number;
        readonly height: number;
    } | undefined;
    readonly collisionPadding?: number | {
        readonly top?: number | undefined;
        readonly right?: number | undefined;
        readonly bottom?: number | undefined;
        readonly left?: number | undefined;
    } | undefined;
    readonly sticky?: boolean | undefined;
    readonly arrowPadding?: number | undefined;
    readonly positionMethod?: "absolute" | "fixed" | undefined;
    readonly disableAnchorTracking?: boolean | undefined;
    readonly anchor?: string | {
        readonly x: number;
        readonly y: number;
        readonly width: number;
        readonly height: number;
    } | undefined;
    readonly topLayer?: boolean | undefined;
    readonly value: string | null;
    readonly orientation?: "horizontal" | "vertical" | undefined;
    readonly delay?: number | undefined;
    readonly closeDelay?: number | undefined;
}, {
    readonly _tag: "RequestedClose";
    readonly reason: "escape-key" | "focus-out" | "link-press" | "outside-press" | "trigger-hover" | "trigger-press";
} | {
    readonly _tag: "RequestedOpen";
    readonly value: string;
    readonly reason: "list-navigation" | "trigger-hover" | "trigger-press";
} | {
    readonly _tag: "Settled";
    readonly open: boolean;
}, {
    value: string | null;
    open: boolean;
    mounted: boolean;
    transitionStatus: TransitionStatus;
    openReason: "list-navigation" | "trigger-hover" | "trigger-press" | null;
    side: "bottom" | "inline-end" | "inline-start" | "left" | "right" | "top";
    align: "center" | "end" | "start";
    root: View.Part<"nav", [], never>;
    list: View.Part<"ul", [], never>;
    item: View.Part<"li", [], never>;
    trigger: (<B extends View.PartTarget<"button">>(options: {
        /** The trigger's element. */
        readonly element: B;
        /** The item the trigger opens, as `RequestedOpen` reports it. */
        readonly value: string;
        /** Whether the trigger ignores presses, hover and focus. */
        readonly disabled?: boolean | undefined;
    }) => ReturnType<B["attr"]>) & Pick<View.Part<"button", [item: string, disabled: boolean], never>, "~R">;
    link: (<B extends View.PartTarget<"a">>(options: {
        /** The link's element. */
        readonly element: B;
        /** Whether the link is to the page being shown. */
        readonly active?: boolean | undefined;
        /** Whether a press on the link asks to close the open panel. */
        readonly closeOnClick?: boolean | undefined;
    }) => ReturnType<B["attr"]>) & Pick<View.Part<"a", [active: boolean, close: boolean], never>, "~R">;
    portal: (<B extends View.PartTarget<"div">>(element: B) => ReturnType<B["attr"]> | undefined) & Pick<View.Part<"div", [], never>, "~R">;
    positioner: (<B extends Keyed<"div">>(element: B) => ReturnType<B["attr"]>) & Pick<View.Part<"div", [], never>, "~R">;
    popup: View.Part<"div", [], never>;
    viewport: View.Part<"div", [], never>;
    arrow: View.Part<"div", [], never>;
}, never, never, never, never, never, never>;
//# sourceMappingURL=NavigationMenu.d.ts.map
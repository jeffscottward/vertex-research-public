import type * as Component from "@effect/ui/Component";
import * as UiSchema from "@effect/ui/UiSchema";
import * as Schema from "effect/Schema";
/**
 * The side of the trigger a tooltip shows on.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const TooltipSide: Schema.Literals<readonly ["top", "bottom", "left", "right", "inline-start", "inline-end"]>;
/**
 * The side of the trigger a tooltip shows on.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type TooltipSide = typeof TooltipSide.Type;
/**
 * How a tooltip lines up with its trigger along the side it shows on.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const TooltipAlign: Schema.Literals<readonly ["start", "center", "end"]>;
/**
 * How a tooltip lines up with its trigger along the side it shows on.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type TooltipAlign = typeof TooltipAlign.Type;
/**
 * Controls whether the tooltip is open, how its trigger responds to input,
 * and where the popup appears.
 *
 * **Details**
 *
 * - `open`: whether the tooltip shows. Required: the consumer owns it.
 * - `disabled`: the tooltip never shows and emits nothing. The trigger
 *   stays enabled: disable the button itself if it should be.
 * - `delay`: milliseconds the pointer rests on the trigger before the
 *   tooltip opens, 600 by default.
 * - `closeDelay`: milliseconds after the pointer leaves the trigger, the
 *   positioner and the triangle between them before the tooltip closes, 0
 *   by default.
 * - `closeOnClick`: whether activating the trigger, by a click or the keys
 *   the element activates on, closes the tooltip, true by default.
 * - `disableHoverablePopup`: the pointer on the popup doesn't keep the
 *   tooltip open, and the positioner takes no pointer events.
 * - `describesTrigger`: makes the popup the trigger's accessible description
 *   unless `disabled`. Use it for text that adds to the trigger's label
 *   rather than repeating it. False by default.
 * - `side`: the side of the trigger the popup shows on, `"top"` by default.
 *   `"inline-start"` and `"inline-end"` follow the writing direction.
 * - `align`: how the popup lines up with the trigger along that side,
 *   `"center"` by default.
 * - `sideOffset`: the gap between the trigger and the popup, in pixels.
 * - `alignOffset`: pixels the popup moves along the side, toward the
 *   trigger's other end when aligned to the start or the end, and right or
 *   down when centred.
 * - `collisionAvoidance`: what happens when the popup doesn't fit: `side`
 *   and `align` each `"flip"`, `"shift"` or `"none"`, both `"flip"` by
 *   default, and `fallbackAxisSide`, the side on the other axis to try when
 *   neither side fits, `"end"` by default.
 * - `collisionBoundary`: the area the popup keeps inside, the viewport by
 *   default, an element's `{ id }`, or a rectangle in viewport coordinates.
 * - `collisionPadding`: pixels kept from the boundary's edges, 5 by
 *   default, as one number or per side.
 * - `sticky`: the popup stays in view when the trigger scrolls out of it.
 * - `arrowPadding`: pixels kept between the arrow and the popup's corners,
 *   5 by default.
 * - `positionMethod`: `"absolute"`, the default, or `"fixed"`, which
 *   doesn't make the page taller when the popup reaches past its end.
 * - `disableAnchorTracking`: the popup is placed only when it opens, when
 *   the window resizes and when its own size changes, not when the page
 *   scrolls or the trigger moves or changes size.
 * - `anchor`: the id of an element to place the popup against instead of
 *   the trigger.
 * - `topLayer`: `false` draws the positioner in place, out of the top
 *   layer, as the module describes. `true` when left out.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const TooltipProps: Schema.Struct<{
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
    readonly open: Schema.Boolean;
    readonly disabled: Schema.optional<Schema.Boolean>;
    readonly delay: Schema.optional<Schema.Number>;
    readonly closeDelay: Schema.optional<Schema.Number>;
    readonly closeOnClick: Schema.optional<Schema.Boolean>;
    readonly disableHoverablePopup: Schema.optional<Schema.Boolean>;
    readonly describesTrigger: Schema.optional<Schema.Boolean>;
}>;
/**
 * The props of a `Tooltip`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type TooltipProps = typeof TooltipProps.Type;
/**
 * `RequestedOpen` asks for the tooltip to open after the hover delay or when
 * the trigger receives keyboard focus. `RequestedClose` asks for it to close
 * when the pointer leaves, focus moves away, or the user activates the
 * trigger, presses Escape or presses outside the tooltip. The consumer
 * decides whether to change `open`.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const TooltipEvents: UiSchema.TaggedEnum<{
    readonly RequestedClose: Schema.TaggedStruct<"RequestedClose", {}>;
    readonly RequestedOpen: Schema.TaggedStruct<"RequestedOpen", {}>;
}>;
/**
 * What a `Tooltip` emits.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type TooltipEvents = typeof TooltipEvents.Type;
/**
 * The props of a `TooltipProvider`.
 *
 * **Details**
 *
 * - `timeout`: milliseconds after the last tooltip in the group closes
 *   during which hovering another opens it at once, 400 by default.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const TooltipProviderProps: Schema.Struct<{
    readonly timeout: Schema.optional<Schema.Number>;
}>;
/**
 * The props of a `TooltipProvider`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type TooltipProviderProps = typeof TooltipProviderProps.Type;
/**
 * Groups the tooltips below it, so that once one has been open, hovering
 * another opens it at once instead of after its `delay`.
 *
 * **Details**
 *
 * Wrap a toolbar or a row of buttons. The tooltips below need nothing
 * extra: each `Tooltip` reads the nearest provider if there is one, and
 * behaves as on its own if there isn't.
 *
 * Each tooltip reports whether it shows, from its `open` prop. So the group
 * follows the tooltips the consumer actually shows, not the `RequestedOpen` and
 * `RequestedClose` requests: a refused close keeps the group open, and a close
 * the consumer makes on its own starts the window. While any tooltip shows, and
 * for `timeout` milliseconds after the last one closes, a hover on another
 * trigger opens it with no delay, and its popup and arrow get
 * `data-instant="delay"`. A tooltip that closes while another in the group
 * shows gets it too, so the swap skips both transitions. After the window, the
 * next hover waits the tooltip's `delay` again.
 *
 * Only one tooltip of the group shows at a time. When a tooltip is shown,
 * every other one that still shows asks to close with one `RequestedClose`,
 * even if keyboard focus or `closeDelay` would hold it open. A consumer
 * that refuses keeps it on screen, and the request isn't repeated until yet
 * another tooltip takes over. A tooltip knows it was replaced by its turn:
 * each one takes the group's next turn once it is shown, however it was
 * opened, and the highest turn that shows is the newest. Two tooltips
 * shown in the same update take the same turn, so neither replaces the
 * other.
 *
 * The decision is made when the pointer enters the trigger: a hover
 * already waiting out its delay isn't cut short.
 *
 * Every tooltip below re-renders when the group opens, when another
 * tooltip takes over, when its last tooltip closes and when the window
 * ends. Wrap a toolbar or a row group, not a whole table.
 *
 * One Model field for which tooltip is open, such as
 * `tip: "bold" | "italic" | null` with `open: model.tip === "bold"`, closes
 * the previous tooltip in the same update that accepts the next one's
 * `RequestedOpen`. With a field per tooltip, the previous one's
 * `RequestedClose` closes it.
 *
 * History restore saves nothing of it: after Back, forward or a reload it
 * starts from `init`.
 *
 * @stability experimental
 * @category components
 * @since 0.1.0
 */
export declare const TooltipProvider: Component.Headless<{
    readonly timeout?: number | undefined;
}, never, {}, never, never, Component.Shared<"TooltipProvider">, {
    open: boolean;
    instant: boolean;
    turns: readonly number[];
    next: number;
}, number | null, never>;
/**
 * A headless tooltip. Call it with the consumer's `h` and a `view` closure
 * that draws the button the tooltip describes with `tooltip.trigger`, and the
 * popup's markup with `tooltip.positioner`, `tooltip.popup` and `tooltip.arrow`.
 *
 * **Details**
 *
 * The parts also return `open`, `side` and `align`, resolved, for markup
 * that depends on them. `open` is false while the tooltip is disabled.
 *
 * Every part takes the consumer's builder and returns it with the part
 * applied, so the consumer goes on chaining and adds the children. The
 * result is still a builder, so it can be another kit call's `element`,
 * such as a ui-kit Button's. The positioner and the popup can stay in the
 * view while the tooltip is closed: the popover hides them.
 *
 * With `describesTrigger`, unless `disabled`, the popup gets a generated
 * `id` and `role="tooltip"`. The trigger's `aria-describedby` includes that
 * ID alongside the consumer's own IDs. Keep the positioner and the popup
 * in the view while the tooltip is closed so the description remains
 * available to screen readers before the tooltip opens.
 *
 * The tooltip's own attributes win over the ones the consumer set on the
 * builder it passes in: the data attributes on every part, `popover` and
 * `role="presentation"` on the positioner, `aria-hidden` on the arrow, and
 * the popup's `id` and `role` with `describesTrigger` unless `disabled`.
 * That includes the ones a state leaves absent, so a `data-open` on the
 * consumer's popup is removed while the tooltip is closed. The
 * positioner's placement and the arrow's offset are added after the
 * consumer's inline style, including one chained after the part. Other
 * attributes the consumer chains after a part are the consumer's. A
 * handler the consumer adds to a part runs after the tooltip's own.
 *
 * History restore saves nothing of it: after Back, forward or a reload it
 * starts from `init`.
 *
 * @stability experimental
 * @category components
 * @since 0.1.0
 */
export declare const Tooltip: Component.Headless<{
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
    readonly open: boolean;
    readonly disabled?: boolean | undefined;
    readonly delay?: number | undefined;
    readonly closeDelay?: number | undefined;
    readonly closeOnClick?: boolean | undefined;
    readonly disableHoverablePopup?: boolean | undefined;
    readonly describesTrigger?: boolean | undefined;
}, {
    readonly _tag: "RequestedClose";
} | {
    readonly _tag: "RequestedOpen";
}, {
    open: boolean;
    side: "bottom" | "inline-end" | "inline-start" | "left" | "right" | "top";
    align: "center" | "end" | "start";
    trigger: import("@effect/ui/View").Part<"a" | "button", [], never>;
    positioner: import("@effect/ui/View").Part<"div", [], never>;
    popup: import("@effect/ui/View").Part<"div", [], never>;
    arrow: import("@effect/ui/View").Part<"div", [], never>;
}, never, never, never, never, never, never>;
//# sourceMappingURL=Tooltip.d.ts.map
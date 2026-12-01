import type * as Component from "@effect/ui/Component";
import * as UiSchema from "@effect/ui/UiSchema";
import * as View from "@effect/ui/View";
import * as Schema from "effect/Schema";
import { type DialogTransitionStatus, type DialogTriggerElement } from "./Dialog.ts";
import { type Keyed } from "./internal/attributes.ts";
/**
 * The side of the trigger a popover shows on.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const PopoverSide: Schema.Literals<readonly ["top", "bottom", "left", "right", "inline-start", "inline-end"]>;
/**
 * The side of the trigger a popover shows on.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type PopoverSide = typeof PopoverSide.Type;
/**
 * How a popover lines up with its trigger along the side it shows on.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const PopoverAlign: Schema.Literals<readonly ["start", "center", "end"]>;
/**
 * How a popover lines up with its trigger along the side it shows on.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type PopoverAlign = typeof PopoverAlign.Type;
/**
 * Controls whether the popover is open, how it treats the page behind it,
 * where focus goes, and where the popup appears.
 *
 * **Details**
 *
 * - `open`: whether the popover shows. Required: the consumer owns it.
 * - `modal`: `false` by default, `"trap-focus"` or `true`, as the module
 *   describes. A popover opened by hover is never modal.
 * - `triggerId`: the `id` of the trigger the popover is open for, from
 *   `RequestedOpen`. The popup is placed against it, only it gets
 *   `aria-expanded` and `data-popup-open`, and focus goes back to it. With
 *   none, the popover remembers the trigger that last asked to open it.
 * - `keepMounted`: the portal stays in the page while the popover is closed,
 *   hidden.
 * - `initialFocus`: `false` leaves focus where it is when the popover opens.
 * - `finalFocus`: `false` leaves focus where it is when the popover closes.
 * - `id`: the portal's `id`, generated when left out. Set it to pair the
 *   popover with a `PopoverTrigger` drawn somewhere else, as its `popupId`.
 * - `openMethod`: how the user opened the popover, when the consumer opens it
 *   by itself. It wins over the one a trigger's press records, and decides
 *   the focus of a touch open.
 * - `holdExit`: a closed popover stays shown, in its ending state, while this
 *   is `true`, for an exit animation that the consumer runs itself.
 * - `side`: the side of the trigger the popup shows on, `"bottom"` by
 *   default. `"inline-start"` and `"inline-end"` follow the writing direction.
 * - `align`: how the popup lines up with the trigger along that side,
 *   `"center"` by default.
 * - `sideOffset`: the gap between the trigger and the popup, in pixels.
 * - `alignOffset`: pixels the popup moves along the side.
 * - `collisionAvoidance`, `collisionBoundary`, `collisionPadding`, `sticky`,
 *   `arrowPadding`, `disableAnchorTracking`: as `Positioning` describes them.
 * - `positionMethod`: `"absolute"`, the default, which scrolls with the page,
 *   or `"fixed"`, which is placed again on every scroll and doesn't make the
 *   page taller when the popup reaches past its end.
 * - `anchor`: the id of an element, or a `Rect` in the viewport, to place
 *   the popup against instead of the trigger.
 * - `topLayer`: `false` draws the popover in place, out of the top layer,
 *   as the module's **In place** describes. `true` when left out.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const PopoverProps: Schema.Struct<{
    readonly open: Schema.Boolean;
    readonly modal: Schema.optional<Schema.Union<readonly [Schema.Boolean, Schema.Literal<"trap-focus">]>>;
    readonly triggerId: Schema.optional<Schema.NullOr<Schema.String>>;
    readonly keepMounted: Schema.optional<Schema.Boolean>;
    readonly initialFocus: Schema.optional<Schema.Boolean>;
    readonly finalFocus: Schema.optional<Schema.Boolean>;
    readonly id: Schema.optional<Schema.String>;
    readonly openMethod: Schema.optional<Schema.NullOr<Schema.Literals<readonly ["mouse", "touch", "pen", "keyboard"]>>>;
    readonly holdExit: Schema.optional<Schema.Boolean>;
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
}>;
/**
 * The props of a `Popover`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type PopoverProps = typeof PopoverProps.Type;
/**
 * Why a popover asks to open: a press on a trigger, or the mouse resting on
 * one with `openOnHover`.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const PopoverOpenReason: Schema.Literals<readonly ["trigger-press", "trigger-hover"]>;
/**
 * Why a popover asks to open.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type PopoverOpenReason = typeof PopoverOpenReason.Type;
/**
 * Why a popover asks to close: a `Dialog`'s reasons, or the pointer leaving a
 * popover that was opened by hover.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const PopoverDismissReason: Schema.Literals<readonly ["trigger-press", "outside-press", "escape-key", "close-press", "focus-out", "close-watcher", "trigger-hover"]>;
/**
 * Why a popover asks to close.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type PopoverDismissReason = typeof PopoverDismissReason.Type;
/**
 * `RequestedOpen` asks for the popover to open, with the `id` of the trigger
 * and the reason. It is also emitted while the popover is open, when another
 * trigger asks for it, or when a press keeps a popover that hover opened.
 * `RequestedClose` asks for it to close, with the reason. The consumer
 * decides whether to change `open`. `Settled` reports that the transitions and
 * animations of an open or a close finished.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const PopoverEvents: UiSchema.TaggedEnum<{
    readonly RequestedClose: Schema.TaggedStruct<"RequestedClose", {
        readonly reason: Schema.Literals<readonly ["trigger-press", "outside-press", "escape-key", "close-press", "focus-out", "close-watcher", "trigger-hover"]>;
    }>;
    readonly RequestedOpen: Schema.TaggedStruct<"RequestedOpen", {
        readonly triggerId: Schema.NullOr<Schema.String>;
        readonly reason: Schema.Literals<readonly ["trigger-press", "trigger-hover"]>;
    }>;
    readonly Settled: Schema.TaggedStruct<"Settled", {
        readonly open: Schema.Boolean;
    }>;
}>;
/**
 * What a `Popover` emits.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type PopoverEvents = typeof PopoverEvents.Type;
/**
 * Why a change of a popover skips its transition, as `data-instant` reports it.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type PopoverInstant = "click" | "dismiss" | "focus" | "trigger-change";
/**
 * The options of a `PopoverTrigger`.
 *
 * **Details**
 *
 * - `open`: whether the popover is open for this trigger.
 * - `popupId`: the popover's `id`.
 * - `pressed`: whether the popover is open by a press, from `RequestedOpen`'s
 *   reason, for `data-pressed`.
 * - `disabled`: the trigger takes no press and no hover.
 * - `openOnHover`, `delay`, `closeDelay`: as on the `trigger` part.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface PopoverTriggerProps {
    readonly open: boolean;
    readonly popupId: string;
    readonly pressed?: boolean | undefined;
    readonly disabled?: boolean | undefined;
    readonly openOnHover?: boolean | undefined;
    readonly delay?: number | undefined;
    readonly closeDelay?: number | undefined;
}
/**
 * A button that opens a popover drawn somewhere else, such as in another
 * component. Call it with the caller's `h`, whether the popover is open for
 * this trigger and the popover's `id` as `popupId`, then chain the label.
 *
 * **Details**
 *
 * Its presses and hovers reach the popover with that `id` by themselves, so the
 * popover emits `RequestedOpen` and `RequestedClose` for them as for its own
 * `trigger` part, with this trigger's `id`. Give the trigger an `id` and pass
 * the one `RequestedOpen` reports as the popover's `triggerId`, so the popup is
 * placed against it. Nothing happens while no popover with that `id` is drawn.
 *
 * It sets the trigger's `type`, `aria-haspopup="dialog"`, `aria-expanded`,
 * `data-popup-open`, `aria-controls` while the popover is open,
 * `data-pressed`, `disabled` and `data-disabled`, in `forward`, so they win
 * over the caller's. It takes the element's mount, so the caller can't set
 * another one on it.
 *
 * @stability experimental
 * @category components
 * @since 0.1.0
 */
export declare const PopoverTrigger: <Msg, R = never>(h: {
    readonly button: DialogTriggerElement<Msg>;
}, options: {
    /** The caller's `h.button`, to stack a part on it. `h.button` when left out. */
    readonly element?: DialogTriggerElement<Msg, R> | undefined;
    readonly props: PopoverTriggerProps;
}) => DialogTriggerElement<Msg, R>;
/**
 * A headless popover. Call it with the consumer's `h` and a `view` closure
 * that draws the trigger with `popover.trigger` and the popup with
 * `popover.portal` and the parts inside it.
 *
 * **Details**
 *
 * The parts also return plain values for markup that depends on them:
 * `open`, `mounted` (the popover shows, through its exit transition),
 * `transitionStatus`, `triggerId`, the `id` of the trigger the popover is
 * open for or last was, `openReason`, `openMethod` and `closeMethod`, `side`
 * and `align`, where the popup is, and `instant`.
 *
 * The `trigger` part takes `{ element, openOnHover, delay, closeDelay, disabled }`.
 * It reports the `id` the consumer gave the element in `RequestedOpen`, and
 * gives a trigger without one a generated `id`. Pressing the trigger the
 * popover is open for asks it to close, and pressing another one asks it to
 * open for that one.
 *
 * Each part's attributes win over the ones the consumer set on the builder
 * it passes in, including the ones a state leaves absent: on the trigger
 * `id`, `type`, `disabled`, `aria-haspopup`, `aria-expanded`, `aria-controls`,
 * `data-popup-open`, `data-pressed`, `data-disabled` and `data-dialog-trigger`;
 * on the portal `id`, `popover`, `open` and `aria-modal`; `role` and `id` on the
 * positioner; `id` and `aria-hidden` on the arrow; the data attributes on the
 * backdrop, positioner, popup, viewport and arrow; and what a `Dialog` owns on
 * the popup, title, description, close, `initialFocus` and `finalFocus` parts.
 * The viewport's children are drawn inside its `data-current` container.
 * The portal's box, the positioner's and the arrow's position and the
 * backdrop's `pointer-events` are added after the consumer's inline style. A
 * handler the consumer adds to a part runs after the popover's own.
 *
 * It emits `RequestedOpen`, `RequestedClose` and `Settled`.
 *
 * On a host that doesn't run mounts, such as `TestHost`, an open popover
 * shows, so `HtmlPlay` finds it. On the server, an open popover in place
 * renders `open`, and one in the top layer stays hidden until the client's
 * first commit. On both, the popover isn't placed and doesn't open on hover
 * from a `PopoverTrigger`.
 *
 * History restore saves nothing of it: after Back, forward or a reload it
 * starts from `init`.
 *
 * @stability experimental
 * @category components
 * @since 0.1.0
 */
export declare const Popover: Component.Headless<{
    readonly open: boolean;
    readonly modal?: "trap-focus" | boolean | undefined;
    readonly triggerId?: string | null | undefined;
    readonly keepMounted?: boolean | undefined;
    readonly initialFocus?: boolean | undefined;
    readonly finalFocus?: boolean | undefined;
    readonly id?: string | undefined;
    readonly openMethod?: "keyboard" | "mouse" | "pen" | "touch" | null | undefined;
    readonly holdExit?: boolean | undefined;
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
}, {
    readonly _tag: "RequestedClose";
    readonly reason: "close-press" | "close-watcher" | "escape-key" | "focus-out" | "outside-press" | "trigger-hover" | "trigger-press";
} | {
    readonly _tag: "RequestedOpen";
    readonly triggerId: string | null;
    readonly reason: "trigger-hover" | "trigger-press";
} | {
    readonly _tag: "Settled";
    readonly open: boolean;
}, {
    open: boolean;
    mounted: boolean;
    transitionStatus: DialogTransitionStatus;
    triggerId: string | null;
    openReason: "trigger-hover" | "trigger-press" | null;
    openMethod: "keyboard" | "mouse" | "pen" | "touch" | null;
    closeMethod: "keyboard" | "mouse" | "pen" | "touch" | null;
    side: "bottom" | "inline-end" | "inline-start" | "left" | "right" | "top";
    align: "center" | "end" | "start";
    instant: PopoverInstant | undefined;
    trigger: (<B extends View.PartTarget<"button">>(options: {
        /** The trigger's element. */
        readonly element: B;
        /** Whether the mouse resting on the trigger opens the popover. */
        readonly openOnHover?: boolean | undefined;
        /** Milliseconds the mouse rests on the trigger before the popover opens, 300 by default. */
        readonly delay?: number | undefined;
        /** Milliseconds after the pointer leaves before a popover opened by hover closes, 0 by default. */
        readonly closeDelay?: number | undefined;
        /** Whether the trigger takes no press and no hover. */
        readonly disabled?: boolean | undefined;
    }) => ReturnType<B["attr"]>) & Pick<View.Part<"button", [key: string, hover: {
        readonly delay: number;
        readonly closeDelay: number;
    } | null, disabled: boolean], never>, "~R">;
    portal: <B extends View.PartTarget<"dialog">>(element: B) => ReturnType<ReturnType<B["attr"]>["attr"]> | undefined;
    backdrop: <B extends Keyed<"div">>(element: B) => ReturnType<B["attr"]> | undefined;
    positioner: (<B extends Keyed<"div">>(element: B) => ReturnType<B["attr"]>) & Pick<View.Part<"div", [], never>, "~R">;
    popup: <B extends View.PartTarget<"div">>(element: B) => ReturnType<ReturnType<B["attr"]>["attr"]>;
    arrow: View.Part<"div", [], never>;
    viewport: View.Part<"div", [], never>;
    title: (<B extends View.PartTarget<"h1" | "h2" | "h3" | "h4" | "h5" | "h6">>(element: B) => ReturnType<B["attr"]>) & Pick<View.Part<"h1" | "h2" | "h3" | "h4" | "h5" | "h6", [id: string], never>, "~R">;
    description: (<B extends View.PartTarget<"p">>(element: B) => ReturnType<B["attr"]>) & Pick<View.Part<"p", [id: string], never>, "~R">;
    close: View.Part<"button", [], never>;
    initialFocus: View.Part<string, [], never>;
    finalFocus: View.Part<string, [], never>;
}, never, never, Component.Shared<"Dialog">, never, never, never>;
//# sourceMappingURL=Popover.d.ts.map
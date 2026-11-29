import type * as Component from "@effect/ui/Component";
import * as Html from "@effect/ui/html/Html";
import * as UiSchema from "@effect/ui/UiSchema";
import * as View from "@effect/ui/View";
import * as Schema from "effect/Schema";
import { type Keyed } from "./internal/attributes.ts";
import { type TransitionStatus } from "./internal/transition.ts";
/**
 * The side of the trigger a preview card shows on.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const PreviewCardSide: Schema.Literals<readonly ["top", "bottom", "left", "right", "inline-start", "inline-end"]>;
/**
 * The side of the trigger a preview card shows on.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type PreviewCardSide = typeof PreviewCardSide.Type;
/**
 * How a preview card lines up with its trigger along the side it shows on.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const PreviewCardAlign: Schema.Literals<readonly ["start", "center", "end"]>;
/**
 * How a preview card lines up with its trigger along the side it shows on.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type PreviewCardAlign = typeof PreviewCardAlign.Type;
/**
 * Controls whether the preview card is open, which trigger it is open for,
 * and where the popup appears.
 *
 * **Details**
 *
 * - `open`: whether the card shows. Required: the consumer owns it.
 * - `triggerId`: the `id` of the trigger the card is open for, from
 *   `RequestedOpen`. The popup is placed against it, and only it gets
 *   `data-popup-open`. With none, the card remembers the trigger that last
 *   asked to open it.
 * - `keepMounted`: the portal stays in the page while the card is closed,
 *   hidden.
 * - `holdExit`: a closed card stays shown, in its ending state, while this
 *   is `true`, for an exit animation that the consumer runs itself.
 * - `id`: the portal's `id`, generated when left out. Set it to pair the
 *   card with a `PreviewCardTrigger` drawn somewhere else, as its `popupId`.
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
 * - `topLayer`: `false` draws the portal in place, out of the top layer, as
 *   the module describes. `true` when left out.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const PreviewCardProps: Schema.Struct<{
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
    readonly triggerId: Schema.optional<Schema.NullOr<Schema.String>>;
    readonly keepMounted: Schema.optional<Schema.Boolean>;
    readonly holdExit: Schema.optional<Schema.Boolean>;
    readonly id: Schema.optional<Schema.String>;
}>;
/**
 * The props of a `PreviewCard`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type PreviewCardProps = typeof PreviewCardProps.Type;
/**
 * Why a preview card asks to open: the mouse resting on a trigger, or the
 * keyboard focusing one.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const PreviewCardOpenReason: Schema.Literals<readonly ["trigger-hover", "trigger-focus"]>;
/**
 * Why a preview card asks to open.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type PreviewCardOpenReason = typeof PreviewCardOpenReason.Type;
/**
 * Why a preview card asks to close: the pointer left, focus left, a press
 * outside, Escape, or the trigger it is open for left the page.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const PreviewCardDismissReason: Schema.Literals<readonly ["trigger-hover", "trigger-focus", "outside-press", "escape-key", "trigger-removed"]>;
/**
 * Why a preview card asks to close.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type PreviewCardDismissReason = typeof PreviewCardDismissReason.Type;
/**
 * `RequestedOpen` asks for the card to open, with the `id` of the trigger and
 * the reason. It is also emitted while the card is open, when another
 * trigger asks for it. `RequestedClose` asks for it to close, with the reason.
 * The consumer decides whether to change `open`. `Settled` reports that the
 * transitions and animations of an open or a close finished.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const PreviewCardEvents: UiSchema.TaggedEnum<{
    readonly RequestedClose: Schema.TaggedStruct<"RequestedClose", {
        readonly reason: Schema.Literals<readonly ["trigger-hover", "trigger-focus", "outside-press", "escape-key", "trigger-removed"]>;
    }>;
    readonly RequestedOpen: Schema.TaggedStruct<"RequestedOpen", {
        readonly triggerId: Schema.NullOr<Schema.String>;
        readonly reason: Schema.Literals<readonly ["trigger-hover", "trigger-focus"]>;
    }>;
    readonly Settled: Schema.TaggedStruct<"Settled", {
        readonly open: Schema.Boolean;
    }>;
}>;
/**
 * What a `PreviewCard` emits.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type PreviewCardEvents = typeof PreviewCardEvents.Type;
/**
 * Why a change of a preview card skips its transition, as `data-instant`
 * reports it: `focus` for an open by keyboard focus, `dismiss` for a close
 * by Escape.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type PreviewCardInstant = "focus" | "dismiss";
/**
 * Where a preview card is in its transitions: `"starting"` for the first
 * frame after it opens, `"ending"` while it closes, `null` otherwise.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type PreviewCardTransitionStatus = TransitionStatus;
/**
 * An `<a>` builder: what a preview card's trigger accepts as `element`, from
 * the caller's `h.a`, and what it returns.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type PreviewCardTriggerElement<Msg, R = never> = Html.Element<Msg, R, Html.EventsOf<"a">, HTMLAnchorElement, "a">;
/**
 * The options of a `PreviewCardTrigger`.
 *
 * **Details**
 *
 * - `open`: whether the card is open for this trigger.
 * - `popupId`: the card's `id`.
 * - `delay`: milliseconds the mouse rests on the link, or keyboard focus
 *   stays on it, before the card opens, 600 by default.
 * - `closeDelay`: milliseconds after the pointer leaves the link and the
 *   card before the card closes, 300 by default.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface PreviewCardTriggerProps {
    readonly open: boolean;
    readonly popupId: string;
    readonly delay?: number | undefined;
    readonly closeDelay?: number | undefined;
}
/**
 * A link that opens a preview card drawn somewhere else, such as in another
 * component. Call it with the caller's `h`, whether the card is open for this
 * link and the card's `id` as `popupId`, then chain the `href` and the label.
 *
 * **Details**
 *
 * Its hovers and focus reach the card with that `id` by themselves, so the card
 * emits `RequestedOpen` and `RequestedClose` for them as for its own `trigger`
 * part, with this link's `id`. Give the link an `id` and pass the one
 * `RequestedOpen` reports as the card's `triggerId`, so the popup is placed
 * against it. Nothing happens while no card with that `id` is drawn.
 *
 * The card isn't next to this link in the page, so Tab from the link skips
 * the card's content and the card closes. Anything interactive in the card
 * must also be reachable from the link's own page.
 *
 * It sets `data-popup-open` and the attribute the card finds its triggers by,
 * in `forward`, so they win over the caller's. It takes the element's mount,
 * so the caller can't set another one on it.
 *
 * @stability experimental
 * @category components
 * @since 0.1.0
 */
export declare const PreviewCardTrigger: <Msg, R = never>(h: {
    readonly a: PreviewCardTriggerElement<Msg>;
}, options: {
    /** The caller's `h.a`, to stack a part on it. `h.a` when left out. */
    readonly element?: PreviewCardTriggerElement<Msg, R> | undefined;
    readonly props: PreviewCardTriggerProps;
}) => PreviewCardTriggerElement<Msg, R>;
/**
 * A headless preview card. Call it with the consumer's `h` and a `view`
 * closure that draws the link with `previewCard.trigger` and the card with
 * `previewCard.portal` and the parts inside it.
 *
 * **Details**
 *
 * The parts also return plain values for markup that depends on them:
 * `open`, `mounted` (the card shows, through its exit transition),
 * `transitionStatus`, `triggerId`, the `id` of the trigger the card is open
 * for or last was, `openReason`, `side` and `align`, where the popup is,
 * and `instant`.
 *
 * The `trigger` part takes `{ element, delay, closeDelay }`. It reports the
 * `id` the consumer gave the element in `RequestedOpen`, and gives a trigger
 * without one a generated `id`.
 *
 * Each part's attributes win over the ones the consumer set on the builder
 * it passes in, including the ones a state leaves absent: `id`,
 * `data-popup-open` and `data-preview-card-trigger` on the trigger; `id` and
 * `popover` on the portal; `role` on the backdrop; `id` and `role` on the
 * positioner; `id` and `tabindex` on the popup; `id` and `aria-hidden` on
 * the arrow; and the data attributes on every part. The viewport's children
 * are drawn inside its `data-current` container. The portal's box, the
 * positioner's and the arrow's position and the backdrop's `pointer-events`
 * are added after the consumer's inline style. A handler the consumer adds
 * to a part runs after the card's own. The trigger takes the element's
 * mount.
 *
 * It emits `RequestedOpen`, `RequestedClose` and `Settled`.
 *
 * On the server and on a host that doesn't run mounts, the card renders
 * closed and isn't placed.
 *
 * History restore saves nothing of it: after Back, forward or a reload it
 * starts from `init`.
 *
 * @stability experimental
 * @category components
 * @since 0.1.0
 */
export declare const PreviewCard: Component.Headless<{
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
    readonly triggerId?: string | null | undefined;
    readonly keepMounted?: boolean | undefined;
    readonly holdExit?: boolean | undefined;
    readonly id?: string | undefined;
}, {
    readonly _tag: "RequestedClose";
    readonly reason: "escape-key" | "outside-press" | "trigger-focus" | "trigger-hover" | "trigger-removed";
} | {
    readonly _tag: "RequestedOpen";
    readonly triggerId: string | null;
    readonly reason: "trigger-focus" | "trigger-hover";
} | {
    readonly _tag: "Settled";
    readonly open: boolean;
}, {
    open: boolean;
    mounted: boolean;
    transitionStatus: TransitionStatus;
    triggerId: string | null;
    openReason: "trigger-focus" | "trigger-hover" | null;
    side: "bottom" | "inline-end" | "inline-start" | "left" | "right" | "top";
    align: "center" | "end" | "start";
    instant: PreviewCardInstant | undefined;
    trigger: (<B extends View.PartTarget<"a">>(options: {
        /** The trigger's element. */
        readonly element: B;
        /** Milliseconds the mouse rests on the link, or keyboard focus stays on it, before the card opens, 600 by default. */
        readonly delay?: number | undefined;
        /** Milliseconds after the pointer leaves the link and the card before the card closes, 300 by default. */
        readonly closeDelay?: number | undefined;
    }) => ReturnType<B["attr"]>) & Pick<View.Part<"a", [key: string, delays: {
        readonly delay: number;
        readonly closeDelay: number;
    }], never>, "~R">;
    portal: (<B extends View.PartTarget<"div">>(element: B) => ReturnType<B["attr"]> | undefined) & Pick<View.Part<"div", [], never>, "~R">;
    backdrop: (<B extends Keyed<"div">>(element: B) => ReturnType<B["attr"]>) & Pick<View.Part<"div", [], never>, "~R">;
    positioner: (<B extends Keyed<"div">>(element: B) => ReturnType<B["attr"]>) & Pick<View.Part<"div", [], never>, "~R">;
    popup: View.Part<"div", [], never>;
    arrow: View.Part<"div", [], never>;
    viewport: View.Part<"div", [], never>;
}, never, never, never, never, never, never>;
//# sourceMappingURL=PreviewCard.d.ts.map
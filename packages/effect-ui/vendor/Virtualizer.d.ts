/**
 * The arithmetic behind a virtual list: which items to render as the list
 * scrolls, how much room to leave for the others, and where a scroll request
 * puts the viewport.
 *
 * A virtual list component keeps a {@link Model}, sends it the
 * {@link Message}s its host reports, such as the scroll offset and the
 * measured size of each rendered item, and draws what {@link plan} returns:
 * the ranges of items to render and the space to leave before, between and
 * after them. Nothing here reads a host. `VirtualList` in `@effect/ui-kit`
 * draws a plan with the DOM, and `VirtualList` in `@effect/ui-native/kit`
 * with native views, so apps use one of those rather than this module.
 *
 * Offsets and sizes are along the scroll axis, in the host's units, and are
 * measured from the start of the first item. `height` is the viewport's size
 * along that axis and `width` its size across it, whichever way the list
 * scrolls.
 *
 * @stability experimental
 * @since 0.1.0
 */
import * as Schema from "effect/Schema";
import * as UiSchema from "./UiSchema.ts";
/**
 * How close to an edge counts as at it when `followEnd` doesn't say.
 *
 * @stability experimental
 * @category constants
 * @since 0.1.0
 */
export declare const edgeThreshold = 1;
/**
 * Where a scroll request goes: an item by index or by key, a distance from the
 * start of the list, or the end of the list.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export declare const ScrollTarget: UiSchema.TaggedEnum<{
    readonly End: Schema.TaggedStruct<"End", {}>;
    readonly Index: Schema.TaggedStruct<"Index", {
        readonly index: Schema.Number;
    }>;
    readonly Key: Schema.TaggedStruct<"Key", {
        readonly key: Schema.String;
    }>;
    readonly Offset: Schema.TaggedStruct<"Offset", {
        readonly offset: Schema.Number;
    }>;
}>;
/**
 * Where a scroll request goes.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type ScrollTarget = typeof ScrollTarget.Type;
/**
 * The alignment of a requested item within the viewport.
 * `"nearest"` leaves an item that is in full view where it is, and otherwise
 * brings in its nearest edge.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export declare const Align: Schema.Literals<readonly ["start", "center", "end", "nearest"]>;
/**
 * The alignment of a requested item within the viewport.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type Align = typeof Align.Type;
/**
 * A scroll request. A list scrolls once for each request that differs from
 * the last one it received, so change `id` to go to the same target again.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export declare const ScrollTo: Schema.Struct<{
    readonly target: UiSchema.TaggedEnum<{
        readonly End: Schema.TaggedStruct<"End", {}>;
        readonly Index: Schema.TaggedStruct<"Index", {
            readonly index: Schema.Number;
        }>;
        readonly Key: Schema.TaggedStruct<"Key", {
            readonly key: Schema.String;
        }>;
        readonly Offset: Schema.TaggedStruct<"Offset", {
            readonly offset: Schema.Number;
        }>;
    }>;
    /** Where an item ends up. `"start"` when omitted, and unused for an offset or the end. */
    readonly align: Schema.optional<Schema.Literals<readonly ["start", "center", "end", "nearest"]>>;
    /** Tells apart two requests for the same target. */
    readonly id: Schema.optional<Schema.Union<readonly [Schema.String, Schema.Number]>>;
}>;
/**
 * A scroll request.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type ScrollTo = typeof ScrollTo.Type;
/**
 * The props every virtual list takes. A kit adds the props of its host.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export declare const Props: Schema.Struct<{
    /** How many items the list has. Ignored when `keys` is passed, which has one key per item. 0 when omitted. */
    readonly count: Schema.optional<Schema.Number>;
    /** The size of an item along the scroll axis until it's measured, or always with `measure: false`. */
    readonly itemSize: Schema.Number;
    /** The size of each item by index, in place of `itemSize`. */
    readonly sizes: Schema.optional<Schema.$Array<Schema.Number>>;
    /** Whether to measure the rendered items. `true` when omitted. */
    readonly measure: Schema.optional<Schema.Boolean>;
    /**
     * A stable key for each item by index, which also sets how many items the
     * list has. Sizes are kept by key, a scroll request can name an item by
     * key, and items added or removed before the visible ones leave them in
     * place.
     */
    readonly keys: Schema.optional<Schema.$Array<Schema.String>>;
    /**
     * How many rows to render on each side of the visible ones. After a
     * scroll, the list also renders as far ahead as that scroll moved, up to
     * the viewport's size.
     */
    readonly overscan: Schema.optional<Schema.Number>;
    /** How many items to render before the viewport is known. One row and the overscan when omitted. */
    readonly initialCount: Schema.optional<Schema.Number>;
    /** A name for the items, such as the search they answer. The list drops what it measured when it changes. */
    readonly dataset: Schema.optional<Schema.String>;
    /**
     * Scrolls to a target once it's rendered, and again for each request that
     * differs from the last. A request waits for its target until a newer one
     * replaces it or the user scrolls.
     */
    readonly scrollTo: Schema.optional<Schema.Struct<{
        readonly target: UiSchema.TaggedEnum<{
            readonly End: Schema.TaggedStruct<"End", {}>;
            readonly Index: Schema.TaggedStruct<"Index", {
                readonly index: Schema.Number;
            }>;
            readonly Key: Schema.TaggedStruct<"Key", {
                readonly key: Schema.String;
            }>;
            readonly Offset: Schema.TaggedStruct<"Offset", {
                readonly offset: Schema.Number;
            }>;
        }>;
        /** Where an item ends up. `"start"` when omitted, and unused for an offset or the end. */
        readonly align: Schema.optional<Schema.Literals<readonly ["start", "center", "end", "nearest"]>>;
        /** Tells apart two requests for the same target. */
        readonly id: Schema.optional<Schema.Union<readonly [Schema.String, Schema.Number]>>;
    }>>;
    /**
     * Keeps the end of the list in view as it grows or resizes while the user
     * is within `threshold` of it, 1 when omitted.
     */
    readonly followEnd: Schema.optional<Schema.Union<readonly [Schema.Boolean, Schema.Struct<{
        readonly threshold: Schema.optional<Schema.Number>;
    }>]>>;
    /**
     * Space held before the first item for items still to load before it, such
     * as older messages, so scrolling back doesn't stop at the start while they
     * load. 0 when omitted.
     */
    readonly reserveStart: Schema.optional<Schema.Number>;
    /**
     * Indices of items to keep mounted, such as section headers. The last one
     * at or before the viewport's start stays rendered at its own offset.
     * This does not pin the item to the viewport.
     */
    readonly sticky: Schema.optional<Schema.$Array<Schema.Number>>;
    /**
     * How the items are placed. `"flow"` leaves them in the list's own layout,
     * in rows of one or more lanes with a gap between rows. `"absolute"` places
     * each at its offset in a single lane, with no gap. `"flow"` when omitted.
     */
    readonly layout: Schema.optional<Schema.Literals<readonly ["flow", "absolute"]>>;
    /**
     * Emits `Scrolled` each time the scroll offset, the viewport's size or the
     * list's length changes, and not only when the visible items, an edge or
     * `scrolling` does. `false` when omitted.
     */
    readonly trackScroll: Schema.optional<Schema.Boolean>;
}>;
/**
 * The props every virtual list takes.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type Props = typeof Props.Type;
declare const Tracked: Schema.Struct<{
    readonly offset: Schema.Number;
    readonly height: Schema.Number;
    readonly length: Schema.Number;
}>;
type Tracked = typeof Tracked.Type;
/**
 * The events of a virtual list.
 *
 * **Details**
 *
 * `Scrolled` reports `first` and `last`, the first and last visible items,
 * `atStart` and `atEnd`, whether the list is scrolled to its start and to
 * its end, and `scrolling`, whether it's scrolling. It also reports
 * `offset`, how far the viewport's start is past the start of the first
 * item, in the units of an `Offset` scroll target, `height`, the viewport's
 * size, and `length`, the list's size from the start of its first item.
 *
 * It's emitted when `first`, `last`, `atStart`, `atEnd` or `scrolling`
 * changes, and with `trackScroll` also when `offset`, `height` or `length`
 * does.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export declare const Events: UiSchema.TaggedEnum<{
    readonly Scrolled: Schema.TaggedStruct<"Scrolled", {
        readonly first: Schema.Number;
        readonly last: Schema.Number;
        readonly atStart: Schema.Boolean;
        readonly atEnd: Schema.Boolean;
        readonly offset: Schema.Number;
        readonly height: Schema.Number;
        readonly length: Schema.Number;
        readonly scrolling: Schema.Boolean;
    }>;
}>;
/**
 * The events of a virtual list.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type Events = typeof Events.Type;
/**
 * An item by index, and by key when the list has `keys`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export declare const ItemRef: Schema.Struct<{
    readonly index: Schema.Number;
    readonly key: Schema.NullOr<Schema.String>;
}>;
/**
 * An item by index, and by key when the list has `keys`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type ItemRef = typeof ItemRef.Type;
/**
 * A scroll position as the item at the viewport's start and how far into it
 * the viewport starts, so it holds when the items before it change size.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export declare const Position: Schema.Struct<{
    readonly index: Schema.Number;
    readonly key: Schema.NullOr<Schema.String>;
    readonly offset: Schema.Number;
}>;
/**
 * A scroll position as an item and an offset into it.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type Position = typeof Position.Type;
/**
 * The state of a virtual list: its scroll position and viewport, the sizes
 * measured so far, the focused item and the latest scroll request.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export declare const Model: Schema.Struct<{
    readonly position: Schema.NullOr<Schema.Struct<{
        readonly index: Schema.Number;
        readonly key: Schema.NullOr<Schema.String>;
        readonly offset: Schema.Number;
    }>>;
    readonly height: Schema.Number;
    readonly atStart: Schema.Boolean;
    readonly atEnd: Schema.Boolean;
    readonly overflowing: Schema.Boolean;
    readonly lanes: Schema.Number;
    readonly gap: Schema.Number;
    readonly width: Schema.Number;
    readonly sizes: Schema.$Record<Schema.String, Schema.Number>;
    readonly dataset: Schema.NullOr<Schema.String>;
    readonly epoch: Schema.Number;
    readonly focused: Schema.NullOr<Schema.Struct<{
        readonly index: Schema.Number;
        readonly key: Schema.NullOr<Schema.String>;
    }>>;
    readonly scroll: Schema.NullOr<Schema.Struct<{
        readonly scrollTo: Schema.Struct<{
            readonly target: UiSchema.TaggedEnum<{
                readonly End: Schema.TaggedStruct<"End", {}>;
                readonly Index: Schema.TaggedStruct<"Index", {
                    readonly index: Schema.Number;
                }>;
                readonly Key: Schema.TaggedStruct<"Key", {
                    readonly key: Schema.String;
                }>;
                readonly Offset: Schema.TaggedStruct<"Offset", {
                    readonly offset: Schema.Number;
                }>;
            }>;
            /** Where an item ends up. `"start"` when omitted, and unused for an offset or the end. */
            readonly align: Schema.optional<Schema.Literals<readonly ["start", "center", "end", "nearest"]>>;
            /** Tells apart two requests for the same target. */
            readonly id: Schema.optional<Schema.Union<readonly [Schema.String, Schema.Number]>>;
        }>;
        readonly done: Schema.Boolean;
    }>>;
    readonly offset: Schema.Number;
    readonly length: Schema.Number;
    readonly scrolling: Schema.Boolean;
    readonly announced: Schema.NullOr<Schema.Struct<{
        readonly first: Schema.Number;
        readonly last: Schema.Number;
        readonly atStart: Schema.Boolean;
        readonly atEnd: Schema.Boolean;
        readonly offset: Schema.Number;
        readonly height: Schema.Number;
        readonly length: Schema.Number;
        readonly scrolling: Schema.Boolean;
    }>>;
    readonly lead: Schema.Number;
}>;
/**
 * The state of a virtual list.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type Model = typeof Model.Type;
/**
 * A rendered item as its host measured it: `top` and `size` along the scroll
 * axis from the start of the first item, and `left` across it.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export declare const MeasuredItem: Schema.Struct<{
    readonly index: Schema.Number;
    readonly key: Schema.NullOr<Schema.String>;
    readonly top: Schema.Number;
    readonly left: Schema.Number;
    readonly size: Schema.Number;
}>;
/**
 * A rendered item as its host measured it.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type MeasuredItem = typeof MeasuredItem.Type;
/**
 * What a host reports to a virtual list.
 *
 * **Details**
 *
 * - `MovedViewport`: the viewport's start, size and edges, the item at its
 *   start when the host knows it, and the request the host has just scrolled
 *   to, if any.
 * - `RequestedScroll`: a request taken from `scrollTo`, so it's kept after
 *   the prop is dropped.
 * - `ScrolledByUser`: the user scrolled, which drops a waiting request.
 * - `MeasuredItems`: the sizes of rendered items, for the `epoch` they were
 *   rendered in, and the width they were laid out at. A new width drops the
 *   sizes measured before.
 * - `FocusedItem` and `BlurredItems`: the item that holds the focus, which
 *   stays rendered.
 * - `ScrolledViewport`: the scroll offset, viewport size and length, and
 *   whether a scroll is going on.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export declare const Message: UiSchema.TaggedEnum<{
    readonly BlurredItems: Schema.TaggedStruct<"BlurredItems", {}>;
    readonly FocusedItem: Schema.TaggedStruct<"FocusedItem", {
        readonly index: Schema.Number;
        readonly key: Schema.NullOr<Schema.String>;
    }>;
    readonly MeasuredItems: Schema.TaggedStruct<"MeasuredItems", {
        readonly epoch: Schema.Number;
        readonly width: Schema.Number;
        readonly items: Schema.$Array<Schema.Struct<{
            readonly index: Schema.Number;
            readonly key: Schema.NullOr<Schema.String>;
            readonly top: Schema.Number;
            readonly left: Schema.Number;
            readonly size: Schema.Number;
        }>>;
    }>;
    readonly MovedViewport: Schema.TaggedStruct<"MovedViewport", {
        readonly start: Schema.Number;
        readonly height: Schema.Number;
        readonly anchor: Schema.NullOr<Schema.Struct<{
            readonly index: Schema.Number;
            readonly key: Schema.NullOr<Schema.String>;
            readonly offset: Schema.Number;
        }>>;
        readonly atStart: Schema.Boolean;
        readonly atEnd: Schema.Boolean;
        readonly overflowing: Schema.Boolean;
        readonly length: Schema.Number;
        readonly scrolled: Schema.NullOr<Schema.Struct<{
            readonly target: UiSchema.TaggedEnum<{
                readonly End: Schema.TaggedStruct<"End", {}>;
                readonly Index: Schema.TaggedStruct<"Index", {
                    readonly index: Schema.Number;
                }>;
                readonly Key: Schema.TaggedStruct<"Key", {
                    readonly key: Schema.String;
                }>;
                readonly Offset: Schema.TaggedStruct<"Offset", {
                    readonly offset: Schema.Number;
                }>;
            }>;
            /** Where an item ends up. `"start"` when omitted, and unused for an offset or the end. */
            readonly align: Schema.optional<Schema.Literals<readonly ["start", "center", "end", "nearest"]>>;
            /** Tells apart two requests for the same target. */
            readonly id: Schema.optional<Schema.Union<readonly [Schema.String, Schema.Number]>>;
        }>>;
    }>;
    readonly RequestedScroll: Schema.TaggedStruct<"RequestedScroll", {
        readonly scrollTo: Schema.Struct<{
            readonly target: UiSchema.TaggedEnum<{
                readonly End: Schema.TaggedStruct<"End", {}>;
                readonly Index: Schema.TaggedStruct<"Index", {
                    readonly index: Schema.Number;
                }>;
                readonly Key: Schema.TaggedStruct<"Key", {
                    readonly key: Schema.String;
                }>;
                readonly Offset: Schema.TaggedStruct<"Offset", {
                    readonly offset: Schema.Number;
                }>;
            }>;
            /** Where an item ends up. `"start"` when omitted, and unused for an offset or the end. */
            readonly align: Schema.optional<Schema.Literals<readonly ["start", "center", "end", "nearest"]>>;
            /** Tells apart two requests for the same target. */
            readonly id: Schema.optional<Schema.Union<readonly [Schema.String, Schema.Number]>>;
        }>;
    }>;
    readonly ScrolledByUser: Schema.TaggedStruct<"ScrolledByUser", {}>;
    readonly ScrolledViewport: Schema.TaggedStruct<"ScrolledViewport", {
        readonly offset: Schema.Number;
        readonly height: Schema.Number;
        readonly length: Schema.Number;
        readonly scrolling: Schema.Boolean;
    }>;
}>;
/**
 * What a host reports to a virtual list.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type Message = typeof Message.Type;
/**
 * A scroll request with its target resolved: the item's index, or the
 * offset. Both are `null` for the end.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export declare const ScrollRequest: Schema.Struct<{
    readonly scrollTo: Schema.Struct<{
        readonly target: UiSchema.TaggedEnum<{
            readonly End: Schema.TaggedStruct<"End", {}>;
            readonly Index: Schema.TaggedStruct<"Index", {
                readonly index: Schema.Number;
            }>;
            readonly Key: Schema.TaggedStruct<"Key", {
                readonly key: Schema.String;
            }>;
            readonly Offset: Schema.TaggedStruct<"Offset", {
                readonly offset: Schema.Number;
            }>;
        }>;
        /** Where an item ends up. `"start"` when omitted, and unused for an offset or the end. */
        readonly align: Schema.optional<Schema.Literals<readonly ["start", "center", "end", "nearest"]>>;
        /** Tells apart two requests for the same target. */
        readonly id: Schema.optional<Schema.Union<readonly [Schema.String, Schema.Number]>>;
    }>;
    readonly index: Schema.NullOr<Schema.Number>;
    readonly offset: Schema.NullOr<Schema.Number>;
}>;
/**
 * A scroll request with its target resolved.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type ScrollRequest = typeof ScrollRequest.Type;
/**
 * The span of offsets a row covers. `start` is `null` for the first row and
 * `end` for the last, since they reach past the list's edges.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export declare const Bounds: Schema.NullOr<Schema.Struct<{
    readonly start: Schema.NullOr<Schema.Number>;
    readonly end: Schema.NullOr<Schema.Number>;
}>>;
/**
 * The span of offsets a row covers.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type Bounds = typeof Bounds.Type;
/**
 * Whether `offset` falls within `bounds`, give or take half a unit.
 *
 * @stability experimental
 * @category predicates
 * @since 0.1.0
 */
export declare const within: (bounds: Bounds, offset: number) => boolean;
/**
 * Whether two scroll requests are the same.
 *
 * @stability experimental
 * @category predicates
 * @since 0.1.0
 */
export declare const sameScrollTo: (a: ScrollTo, b: ScrollTo) => boolean;
/**
 * Whether two offsets or sizes are the same, give or take half a unit.
 *
 * @stability experimental
 * @category predicates
 * @since 0.1.0
 */
export declare const same: (a: number, b: number) => boolean;
/**
 * Whether two reports of the scroll offset, viewport size and length are the
 * same.
 *
 * @stability experimental
 * @category predicates
 * @since 0.1.0
 */
export declare const sameTracked: (a: Tracked, b: Tracked) => boolean;
/**
 * The key of the item at `index`, or `null` when the list has no `keys`.
 *
 * @stability experimental
 * @category getters
 * @since 0.1.0
 */
export declare const keyOf: (props: Props, index: number) => string | null;
/**
 * The key the Model keeps the size of the item at `index` under.
 *
 * @stability experimental
 * @category getters
 * @since 0.1.0
 */
export declare const sizeKey: (props: Props, index: number) => string;
/**
 * How close to the end counts as at the end while `followEnd` is on, or
 * `null` when it's off.
 *
 * @stability experimental
 * @category getters
 * @since 0.1.0
 */
export declare const endThreshold: (props: Props) => number | null;
/**
 * A `scrollTo` prop the Model hasn't recorded yet, to send back as
 * `RequestedScroll`.
 *
 * @stability experimental
 * @category getters
 * @since 0.1.0
 */
export declare const freshOf: (model: Model, props: Props) => ScrollTo | null;
/**
 * The request that is waiting to be scrolled to, if any.
 *
 * @stability experimental
 * @category getters
 * @since 0.1.0
 */
export declare const waitingOf: (model: Model, props: Props) => ScrollTo | null;
/**
 * Where the viewport starts to show the span from `top` to `bottom` as
 * `align` says, given that it starts at `view` and is `height` long.
 *
 * @stability experimental
 * @category utils
 * @since 0.1.0
 */
export declare const alignedStart: (top: number, bottom: number, view: number, height: number, align: Align) => number;
/**
 * A Model after an update, and the events to emit.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface Updated<M extends Model> {
    readonly model: M;
    readonly events: ReadonlyArray<Events>;
}
/**
 * The Model of a list that hasn't been laid out yet.
 *
 * @stability experimental
 * @category constructors
 * @since 0.1.0
 */
export declare const init: (props: Props) => Model;
/**
 * A Model restored from history: what was measured and the position, without
 * the focus or a scroll in progress.
 *
 * @stability experimental
 * @category constructors
 * @since 0.1.0
 */
export declare const restore: <M extends Model>(model: M) => M;
/**
 * Applies a message to the Model, keeping any fields a kit adds to it.
 *
 * @stability experimental
 * @category updates
 * @since 0.1.0
 */
export declare const update: <M extends Model>(stored: M, props: Props, message: Message) => Updated<M>;
/**
 * What a host draws for a list: the items to render, the space to leave for
 * the others, and the scroll request to apply.
 *
 * **Details**
 *
 * - `items`: the indices to render, in order. They're in one range around
 *   the viewport, `window`, from its first index up to its end, and more
 *   ranges for the focused item and the active `sticky` item when they're
 *   outside it.
 * - `before`, `gaps` and `after`: the space before the first item, before
 *   each later range by its first index, and after the last item.
 * - `total`: the list's length.
 * - `first` and `last`: the offsets the first and last visible rows cover.
 *   While the viewport's start and end stay within them, the same items are
 *   visible.
 * - `fresh`: a `scrollTo` prop the Model hasn't recorded yet, to send back
 *   as `RequestedScroll`.
 * - `request`: the request to scroll to, resolved. `waiting` is `true`
 *   while a request is waiting, even one whose item isn't in the list yet.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface Plan {
    readonly epoch: number;
    readonly count: number;
    readonly lanes: number;
    readonly gap: number;
    readonly total: number;
    readonly items: Array<number>;
    readonly window: readonly [number, number];
    readonly before: number;
    readonly gaps: ReadonlyMap<number, number>;
    readonly after: number;
    readonly first: Bounds;
    readonly last: Bounds;
    readonly fresh: ScrollTo | null;
    readonly request: ScrollRequest | null;
    readonly waiting: boolean;
    /** The offset of the row that holds the item at `index`. */
    readonly offsetOf: (index: number) => number;
}
/**
 * Works out what to render for a Model and the props.
 *
 * @stability experimental
 * @category getters
 * @since 0.1.0
 */
export declare const plan: (stored: Model, props: Props) => Plan;
/**
 * Where a request puts the viewport's start, or `null` when its item isn't
 * in the list.
 *
 * @stability experimental
 * @category getters
 * @since 0.1.0
 */
export declare const targetOf: (stored: Model, props: Props, scrollTo: ScrollTo) => number | null;
export {};
//# sourceMappingURL=Virtualizer.d.ts.map
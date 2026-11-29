/**
 * A list that renders only the items near the visible part of its scroll
 * container, and leaves room for the others so the scrollbar covers the whole
 * list.
 *
 * `VirtualList` is a headless component: it keeps the rendered range, the
 * measured item sizes, the focused item and the scroll position, and a mount on
 * `list` follows scrolling, resizing and focus. Your view draws the scroll
 * container, the list and one element for each index in `items`.
 *
 * **Anatomy**
 *
 * | Part | Element |
 * | :-- | :-- |
 * | `viewport` | `<div>`, `<ul>` or `<ol>`: the element that scrolls. Leave it out and the list scrolls with `scrollContainer` or the page |
 * | `table` | `<table>`, for a list that is a `<tbody>`, or a `<div>` with `role="grid"` or `role="table"`: `aria-rowcount` |
 * | `list` | `<div>`, `<ul>`, `<ol>` or `<tbody>`, `role="list"` unless another role is set or it's a `<tbody>` |
 * | `item` | `<div>`, `<li>` or `<tr>`, `role="listitem"` unless another role is set or it's a `<tr>` |
 *
 * `item` takes `{ element, index }`. Draw one for each index in `items`, in
 * order, as children of `list`, and key each element by the item's own id.
 * `viewport` and `list` may be one element. Only a `<tbody>` list adds
 * markup: empty `<tr>` rows that stand in for the rows left out.
 *
 * **Data attributes**
 *
 * - `item`: `data-index`, the item's index, and `data-key`, its key when `keys`
 *   is given.
 * - `list`: `data-virtual-list-spacer` on each row a `<tbody>` list adds.
 *
 * **Keyboard**
 *
 * Every item says where it is in the whole set with `aria-posinset` and
 * `aria-setsize`, or a `<tr>` or `role="row"` item with `aria-rowindex` and
 * the `table` part with `aria-rowcount`. They count from `firstPosition` out
 * of `setSize`, so a page of a longer set or one whose size isn't known says
 * so. In a table, the header row takes a row index too: pass
 * `firstPosition: 2` for one header row, and count it in `setSize`. The item
 * that has the focus, or holds the element that has it, stays rendered with
 * the rows next to it wherever the list scrolls, so Tab and Shift+Tab go where
 * they would if every item were rendered.
 *
 * `viewport` sets `tabindex="0"` while its content overflows and
 * `tabindex="-1"` otherwise, allowing keyboard scrolling even without
 * focusable items. Removing the focused item moves focus to the item now at
 * its index, or the previous item if it was last. Focus goes to the item
 * itself or its first focusable descendant. If neither can receive focus,
 * including when the list is empty, focus moves to `viewport` or, without
 * that part, to the list.
 *
 * **Layout**
 *
 * Nothing about the layout is passed in: the mount reads it from the boxes of
 * the rendered items. The list is taken to be rows of items. Every item takes
 * one cell, each row has as many items as the others but the last, and the
 * items of one lane share a left edge. A row is as tall as its tallest item,
 * and the space between two rows is the same everywhere. A block, a flex
 * column and a CSS grid with equal columns are such lists, and a grid needs no
 * column count: the lanes follow its breakpoints. Items that span cells,
 * masonry and horizontal lists are not supported. Use `gap` for the space
 * between items, since a margin can collapse with the one the list writes.
 *
 * With `layout: "absolute"` the items are taken out of the flow and each is
 * placed with a `transform` in a single lane, the full width of the list, so
 * an item can animate and rendering more of them rewrites no padding. When
 * an item is measured and the size estimated for the items above changes,
 * every rendered item moves and the list scrolls by as much, so a
 * `transition` on `transform` shows that move too: pass `sizes` for the
 * items you can size up front.
 *
 * **Sizes**
 *
 * An item is `itemSize` tall, or `sizes[index]` when `sizes` is given, until
 * it's measured. An item that hasn't been measured takes the average of the
 * ones that have, when no `sizes` entry covers it. With `measure: false`
 * those numbers are exact, items aren't measured, and each item writes its
 * `block-size` with `box-sizing: border-box`, so its padding, border and
 * content can't make it taller. A CSS `min-height` above the size still
 * wins. Sizes are kept by index, or by key when `keys` is given, and dropped
 * when the list's width or its number of lanes changes, or when `dataset`
 * does.
 *
 * **Scrolling**
 *
 * When the rows above the visible ones change size, or `keys` puts items
 * before them, the mount scrolls by the difference before the browser paints,
 * so what the user sees stays in place. Content before the list that changes
 * size does the same once the list's top has scrolled past the viewport's,
 * and pushes the list down while it hasn't, as the browser's own scroll
 * anchoring does. `scrollTo` scrolls to an index, a
 * key, an offset or the end once it's rendered, and keeps it there as the
 * items around it are measured, until anything else scrolls the list. A
 * request waits for its target, such as the items of a list that is still
 * empty or the item with its key, even when the prop is dropped meanwhile,
 * until it's applied, a newer request replaces it, or the user scrolls.
 * `followEnd` keeps the end in
 * view while the user is there, and `contentAlignment: "end"` places a list
 * shorter than its viewport at the bottom, as a chat does. Neither reverses
 * the order of the elements.
 *
 * A browser that scrolls off the main thread, as Safari and Firefox do, can
 * show the rows past the rendered ones before the list renders again. So
 * after each scroll the list also renders ahead in the direction it moved, as
 * far as it moved, up to the viewport's height. A jump further than that, or
 * a `scrollTo`, renders only the rows around the new position.
 *
 * To load earlier items, such as older messages, as the user scrolls up,
 * pass `reserveStart`, space held above the first item while there are more,
 * and load a page when `Scrolled` reports a `first` near the start. Add the
 * page to the start of `keys` and the rows on screen stay put, and drop
 * `reserveStart` once the first item is the first of the set.
 *
 * **Sticky items**
 *
 * `sticky` lists item indices, such as section headers, to keep mounted.
 * The last one at or above the viewport's top stays at its own offset even
 * when surrounding items are unmounted. The prop does not pin the item;
 * positioning is up to the consumer's styles.
 *
 * **Styling**
 *
 * `list` writes `padding-block-start`, `padding-block-end` and
 * `overflow-anchor: none` inline, and the first item of a range kept apart
 * from the others writes `margin-block-start`: the padding and margin stand in for the items
 * left out, so pad an element around the list instead. A `<tbody>` list
 * writes neither and adds spacer rows instead, and with `layout: "absolute"`
 * the list writes `position: relative` and each item `position`, `inset-inline`,
 * `top` and `transform`. A `viewport` needs a bounded height and an
 * `overflow` that scrolls.
 *
 * **Limits**
 *
 * - `list` carries the component's mount, so it can't take a mount of your own.
 * - A list scrolls with its `viewport`, the element `scrollContainer` names,
 *   or the page, and not with another scrolling element around it.
 * - Without `keys`, items are known by index, so items added before the
 *   visible ones push them down.
 * - A `<tbody>` list is a single lane and can't use `layout: "absolute"`, and
 *   `layout: "absolute"` is a single lane whatever the CSS.
 * - Content before the list is watched for size and for the `class`, `style`,
 *   `hidden` and `open` attributes, and the elements around it for children.
 *   A change elsewhere that moves the list, such as a stylesheet loading, shows
 *   at the next scroll or resize.
 * - On the server, and on a host that doesn't run mounts, the first
 *   `initialCount` items are rendered, or those around a `scrollTo` target.
 *
 * **Example** (A list of a thousand rows in a scroll container)
 *
 * ```ts import.meta.vitest
 * import { Html, HtmlServer } from "@effect/ui/html"
 * import { VirtualList } from "@effect/ui-kit"
 * import { Effect, Schema } from "effect"
 *
 * const rows = Array.from({ length: 1000 }, (_, i) => ({ id: "row-" + i, label: "Row " + i }))
 *
 * const Rows = Html.component({
 *   name: "Rows",
 *   model: Schema.Struct({}),
 *   message: Schema.Never
 * }).make({
 *   init: () => ({}),
 *   update: ($) => $.model,
 *   view: (h) =>
 *     VirtualList(h, {
 *       props: { count: rows.length, itemSize: 32, initialCount: 20 },
 *       view: (virtualList) =>
 *         virtualList.viewport(h.div.class("scroller")).children(
 *           virtualList.list(h.ul.class("rows")).children(
 *             virtualList.items.map((index) =>
 *               virtualList.item({ element: h.li.key(rows[index]!.id), index }).children(rows[index]!.label)
 *             )
 *           )
 *         )
 *     })
 * })
 *
 * const { html } = await Effect.runPromise(HtmlServer.renderToHtml(Rows, {}))
 * if (!html.includes("Row 19") || html.includes("Row 20<") || !html.includes('aria-setsize="1000"')) {
 *   throw new Error("expected the first 20 rows of 1000")
 * }
 * ```
 *
 * @stability experimental
 * @since 0.1.0
 */
import type * as Component from "@effect/ui/Component";
import * as View from "@effect/ui/View";
import * as Virtualizer from "@effect/ui/Virtualizer";
import * as Schema from "effect/Schema";
/**
 * Where `scrollTo` goes: an item by index or by key, a distance in pixels
 * from the top of the list, or the end of the list.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export declare const VirtualListScrollTarget: import("@effect/ui/UiSchema").TaggedEnum<{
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
 * Where `scrollTo` goes.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type VirtualListScrollTarget = Virtualizer.ScrollTarget;
/**
 * Where an item `scrollTo` goes to ends up in the viewport. `"nearest"`
 * leaves an item that is in full view where it is, and otherwise brings in its
 * nearest edge.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export declare const VirtualListAlign: Schema.Literals<readonly ["start", "center", "end", "nearest"]>;
/**
 * Where an item `scrollTo` goes to ends up in the viewport.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type VirtualListAlign = Virtualizer.Align;
/**
 * A scroll request. The list scrolls once for each request that differs from
 * the last one it received, so change `id` to go to the same target again.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export declare const VirtualListScrollTo: Schema.Struct<{
    readonly target: import("@effect/ui/UiSchema").TaggedEnum<{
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
    readonly align: Schema.optional<Schema.Literals<readonly ["start", "center", "end", "nearest"]>>;
    readonly id: Schema.optional<Schema.Union<readonly [Schema.String, Schema.Number]>>;
}>;
/**
 * A scroll request.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type VirtualListScrollTo = Virtualizer.ScrollTo;
/**
 * The element that scrolls the list when no `viewport` part is applied:
 * `"nearest"`, the closest ancestor whose `overflow-y` scrolls, or the closest
 * ancestor that `selector` matches. The list looks for it again each time it
 * renders, the window resizes, or the `class`, `style`, `hidden` or `open`
 * of an ancestor changes, so a shell that starts or stops scrolling takes or
 * gives back the list.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export declare const VirtualListScrollContainer: Schema.Union<readonly [Schema.Literal<"nearest">, Schema.Struct<{
    readonly selector: Schema.String;
}>]>;
/**
 * The element that scrolls the list when no `viewport` part is applied.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type VirtualListScrollContainer = typeof VirtualListScrollContainer.Type;
/**
 * Schema for {@link VirtualListProps}.
 *
 * **Details**
 *
 * The props of `Virtualizer.Props`, with sizes and offsets in pixels and
 * `overscan` 3 when omitted. `initialCount` is also what the server renders.
 * `layout: "absolute"` positions each item with a transform.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export declare const VirtualListProps: Schema.Struct<{
    readonly count: Schema.optional<Schema.Number>;
    readonly itemSize: Schema.Number;
    readonly sizes: Schema.optional<Schema.$Array<Schema.Number>>;
    readonly measure: Schema.optional<Schema.Boolean>;
    readonly keys: Schema.optional<Schema.$Array<Schema.String>>;
    readonly overscan: Schema.optional<Schema.Number>;
    readonly initialCount: Schema.optional<Schema.Number>;
    readonly dataset: Schema.optional<Schema.String>;
    readonly scrollTo: Schema.optional<Schema.Struct<{
        readonly target: import("@effect/ui/UiSchema").TaggedEnum<{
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
        readonly align: Schema.optional<Schema.Literals<readonly ["start", "center", "end", "nearest"]>>;
        readonly id: Schema.optional<Schema.Union<readonly [Schema.String, Schema.Number]>>;
    }>>;
    readonly followEnd: Schema.optional<Schema.Union<readonly [Schema.Boolean, Schema.Struct<{
        readonly threshold: Schema.optional<Schema.Number>;
    }>]>>;
    readonly reserveStart: Schema.optional<Schema.Number>;
    readonly sticky: Schema.optional<Schema.$Array<Schema.Number>>;
    readonly layout: Schema.optional<Schema.Literals<readonly ["flow", "absolute"]>>;
    readonly trackScroll: Schema.optional<Schema.Boolean>;
    /** Where a list shorter than its viewport sits. `"start"` when omitted. */
    readonly contentAlignment: Schema.optional<Schema.Literals<readonly ["start", "end"]>>;
    /**
     * The element that scrolls the list when no `viewport` part is applied, such
     * as a layout's `<main>` or a dialog's body. The page when omitted, or when
     * nothing matches.
     */
    readonly scrollContainer: Schema.optional<Schema.Union<readonly [Schema.Literal<"nearest">, Schema.Struct<{
        readonly selector: Schema.String;
    }>]>>;
    /**
     * How many items the whole set has when the list holds only some of them,
     * for `aria-setsize`, or -1 when that isn't known. `count` when omitted.
     */
    readonly setSize: Schema.optional<Schema.Number>;
    /**
     * The position of the first item in the whole set, from 1, for
     * `aria-posinset`, or `aria-rowindex` for a row. 1 when omitted.
     */
    readonly firstPosition: Schema.optional<Schema.Number>;
}>;
/**
 * The props of a {@link VirtualList}.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type VirtualListProps = typeof VirtualListProps.Type;
/**
 * The events of a {@link VirtualList}.
 *
 * **Details**
 *
 * `Scrolled` reports `first` and `last`, the first and last visible items,
 * `atStart` and `atEnd`, whether the list is scrolled to its start and to
 * its end, and `scrolling`, whether it's scrolling. The end counts within
 * the `followEnd` threshold, and 1px otherwise. It also reports `offset`,
 * how far the top of the viewport is past the top of the first item, in the
 * units of an `Offset` scroll target, `height`, the viewport's height, and
 * `length`, the list's height from the top of its first item.
 *
 * It's emitted when `first`, `last`, `atStart`, `atEnd` or `scrolling`
 * changes, and with `trackScroll` also when `offset`, `height` or `length`
 * does. `scrolling` turns `true` at the first scroll event, from the user,
 * a `scrollTo` or the list keeping its rows in place, and `false` once the
 * scroll has ended and the list has stayed still for 100ms, so a burst of
 * wheel ticks reports one start and one end.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export declare const VirtualListEvents: import("@effect/ui/UiSchema").TaggedEnum<{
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
 * The events of a {@link VirtualList}.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type VirtualListEvents = Virtualizer.Events;
type ItemOf<B extends View.PartTarget<"div" | "li" | "tr">> = ReturnType<B["attr"]>;
/**
 * A headless virtual list. Call it with the consumer's `h`, its `props`, and
 * a `view` closure that draws an optional `viewport`, the `list`, and an `item`
 * for each index in `items`.
 *
 * **Details**
 *
 * The parts object also carries `items`, the indices to render in order,
 * `count`, `atStart` and `atEnd`, whether the list is scrolled to its
 * start and to its end, for a button that jumps back to the end, and
 * `scrolling`, whether it's scrolling, for rows that skip costly content
 * meanwhile.
 *
 * `item({ element, index })` returns `element`. `list` and `item` write
 * `role` only when no other role is set on the element, so a `role="feed"`
 * or another kit part's role stays. `item` owns `aria-posinset`,
 * `aria-setsize`, `aria-rowindex`, `data-index` and `data-key`, and
 * `viewport` owns `tabindex`. The list's padding and an
 * item's top margin are added after the consumer's inline style.
 *
 * It emits `Scrolled` when the visible items, an edge or `scrolling`
 * changes, so a parent can load more items near either end, react when it
 * reaches one, or save the position once a scroll ends. With `trackScroll`
 * it also emits it for each change of the scroll offset.
 *
 * History restore keeps the measured sizes and the position, so the list is
 * as tall as before when the page's scroll position comes back, and not the
 * focused item.
 *
 * @stability experimental
 * @category components
 * @since 0.1.0
 */
export declare const VirtualList: Component.Headless<{
    readonly count?: number | undefined;
    readonly itemSize: number;
    readonly sizes?: readonly number[] | undefined;
    readonly measure?: boolean | undefined;
    readonly keys?: readonly string[] | undefined;
    readonly overscan?: number | undefined;
    readonly initialCount?: number | undefined;
    readonly dataset?: string | undefined;
    readonly scrollTo?: {
        readonly target: {
            readonly _tag: "End";
        } | {
            readonly _tag: "Index";
            readonly index: number;
        } | {
            readonly _tag: "Key";
            readonly key: string;
        } | {
            readonly _tag: "Offset";
            readonly offset: number;
        };
        readonly align?: "center" | "end" | "nearest" | "start" | undefined;
        readonly id?: string | number | undefined;
    } | undefined;
    readonly followEnd?: boolean | {
        readonly threshold?: number | undefined;
    } | undefined;
    readonly reserveStart?: number | undefined;
    readonly sticky?: readonly number[] | undefined;
    readonly layout?: "absolute" | "flow" | undefined;
    readonly trackScroll?: boolean | undefined;
    readonly contentAlignment?: "end" | "start" | undefined;
    readonly scrollContainer?: "nearest" | {
        readonly selector: string;
    } | undefined;
    readonly setSize?: number | undefined;
    readonly firstPosition?: number | undefined;
}, {
    readonly _tag: "Scrolled";
    readonly first: number;
    readonly last: number;
    readonly atStart: boolean;
    readonly atEnd: boolean;
    readonly offset: number;
    readonly height: number;
    readonly length: number;
    readonly scrolling: boolean;
}, {
    items: number[];
    count: number;
    atStart: boolean;
    atEnd: boolean;
    scrolling: boolean;
    viewport: View.Part<"div" | "ol" | "ul", [], never>;
    table: View.Part<"div" | "table", [], never>;
    list: View.Part<"div" | "ol" | "tbody" | "ul", [], never>;
    item: (<B extends View.PartTarget<"div" | "li" | "tr">>({ element, index }: {
        readonly element: B;
        readonly index: number;
    }) => ItemOf<B>) & Pick<View.Part<"div" | "li" | "tr", [index: number], never>, "~R">;
}, never, never, never, never, never, never>;
export {};
//# sourceMappingURL=VirtualList.d.ts.map
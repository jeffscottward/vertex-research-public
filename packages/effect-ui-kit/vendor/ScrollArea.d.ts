/**
 * A native scroll container with custom scrollbars, overflow state, and
 * edge-fade CSS variables.
 *
 * `ScrollArea` is a headless component: it keeps hover, per-axis scrolling,
 * and overflow state, measures the viewport and content, and handles scrollbar
 * wheel, track press, and thumb dragging. Your view supplies the markup and
 * styles.
 *
 * **Anatomy**
 *
 * | Part | Element |
 * | :-- | :-- |
 * | `root` | `<div>`, `role="presentation"`, `position: relative` |
 * | `viewport` | `<div>`, scrollable container (`overflow: scroll; scrollbar-width: none`) |
 * | `content` | `<div>`, `role="presentation"`, `min-width: fit-content` |
 * | `scrollbar` | `<div>` track with its `thumb` `<div>` placed inside, after the track's existing children |
 * | `corner` | `<div>` at the intersection of both scrollbars |
 *
 * `scrollbar` takes `{ element, thumb, orientation?, keepMounted? }`:
 * `element` is the track and `thumb` is the draggable handle placed inside it.
 * `orientation` defaults to `"vertical"`. `scrollbar` returns `undefined` when
 * that axis does not overflow unless `keepMounted` is `true`. `corner` returns
 * `undefined` unless both axes overflow.
 *
 * **Styling and CSS variables**
 *
 * The viewport sets `scrollbar-width: none` inline to hide native scrollbars in
 * modern browsers. On older WebKit versions that do not support
 * `scrollbar-width`, add a `::-webkit-scrollbar { display: none; }` rule in
 * your stylesheet.
 *
 * The mount writes these CSS custom properties directly to inline styles so
 * scrolling does not re-render:
 *
 * - `root`: `--scroll-area-corner-width`, `--scroll-area-corner-height`
 * - `viewport`: `--scroll-area-overflow-x-start`, `--scroll-area-overflow-x-end`,
 *   `--scroll-area-overflow-y-start`, `--scroll-area-overflow-y-end`
 * - `scrollbar`: `--scroll-area-thumb-height` (vertical) or
 *   `--scroll-area-thumb-width` (horizontal)
 *
 * On browsers that support `CSS.registerProperty` (except WebKit), the four
 * `--scroll-area-overflow-*` properties are registered with `inherits: false` so
 * updating them on scroll does not invalidate styles across the viewport
 * subtree or leak into nested scroll areas. Children inside the viewport that
 * want to read them can opt in with `--scroll-area-overflow-y-start: inherit`.
 * On WebKit, those properties still inherit, so an outer scroll area's values
 * can reach a nested one until it measures.
 *
 * **Data attributes**
 *
 * Each present with an empty value or absent, except `data-orientation`:
 *
 * - `root`, `viewport`, `content`: `data-scrolling`, `data-has-overflow-x`,
 *   `data-has-overflow-y`, `data-overflow-x-start`, `data-overflow-x-end`,
 *   `data-overflow-y-start`, `data-overflow-y-end`
 * - `scrollbar`: `data-orientation` (`"vertical"` or `"horizontal"`),
 *   `data-hovering`, per-axis `data-scrolling`, and the overflow attributes above
 * - `thumb`: `data-orientation`, per-axis `data-scrolling`
 *
 * **Keyboard**
 *
 * `viewport` receives `tabindex="0"` when content overflows on either axis and
 * `tabindex="-1"` otherwise, so native keyboard scrolling (arrow keys, Page
 * Up/Down, Home/End, Space) works when focused.
 *
 * **Limits**
 *
 * - `root` carries the component's mount, so it cannot take a mount of your own.
 * - On the server, and on a host that does not run mounts, overflow is not
 *   measured.
 *
 * **Example** (A vertical scroll area with a custom scrollbar)
 *
 * ```ts import.meta.vitest
 * import { Html, HtmlServer } from "@effect/ui/html"
 * import { ScrollArea } from "@effect/ui-kit"
 * import { Effect, Schema } from "effect"
 *
 * const Panel = Html.component({
 *   name: "Panel",
 *   model: Schema.Struct({}),
 *   message: Schema.Never
 * }).make({
 *   init: () => ({}),
 *   update: ($) => $.model,
 *   view: (h) =>
 *     ScrollArea(h, {
 *       view: (scrollArea) =>
 *         scrollArea.root(h.div.class("area")).children(
 *           scrollArea.viewport(h.div.class("viewport")).children(
 *             scrollArea.content(h.div.class("content")).children(h.p("Long text"))
 *           ),
 *           scrollArea.scrollbar({
 *             element: h.div.class("bar"),
 *             thumb: h.div.class("thumb"),
 *             keepMounted: true
 *           })
 *         )
 *     })
 * })
 *
 * const { html } = await Effect.runPromise(HtmlServer.renderToHtml(Panel, {}))
 * if (!html.includes('class="area"') || !html.includes('role="presentation"')) {
 *   throw new Error("expected scroll area markup")
 * }
 * ```
 *
 * @stability experimental
 * @since 0.1.0
 */
import * as View from "@effect/ui/View";
import * as Schema from "effect/Schema";
/**
 * The orientation of a scrollbar.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export declare const ScrollAreaOrientation: Schema.Literals<readonly ["vertical", "horizontal"]>;
/**
 * The orientation of a scrollbar.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type ScrollAreaOrientation = typeof ScrollAreaOrientation.Type;
/**
 * The threshold in pixels that must be passed before the overflow edge
 * attributes are applied. Pass a single number for all four edges or an object
 * to configure them individually.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export declare const ScrollAreaOverflowEdgeThreshold: Schema.Union<readonly [Schema.Number, Schema.Struct<{
    readonly xStart: Schema.optional<Schema.Number>;
    readonly xEnd: Schema.optional<Schema.Number>;
    readonly yStart: Schema.optional<Schema.Number>;
    readonly yEnd: Schema.optional<Schema.Number>;
}>]>;
/**
 * The threshold in pixels that must be passed before the overflow edge
 * attributes are applied.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type ScrollAreaOverflowEdgeThreshold = typeof ScrollAreaOverflowEdgeThreshold.Type;
/**
 * Schema for {@link ScrollAreaProps}.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export declare const ScrollAreaProps: Schema.Struct<{
    readonly overflowEdgeThreshold: Schema.optional<Schema.Union<readonly [Schema.Number, Schema.Struct<{
        readonly xStart: Schema.optional<Schema.Number>;
        readonly xEnd: Schema.optional<Schema.Number>;
        readonly yStart: Schema.optional<Schema.Number>;
        readonly yEnd: Schema.optional<Schema.Number>;
    }>]>>;
}>;
/**
 * The props of a {@link ScrollArea}.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type ScrollAreaProps = typeof ScrollAreaProps.Type;
type ScrollbarOf<B extends View.PartTarget<"div">, T extends View.PartTarget<"div">> = View.WithRequirements<B, View.Requirements<T>>;
/**
 * A headless scroll area. Call it with the consumer's `h`, optional `props`,
 * and a `view` closure that draws `root`, `viewport`, `content`, one or two
 * `scrollbar` parts, and an optional `corner`.
 *
 * **Details**
 *
 * The parts object also carries `scrolling`, `scrollingX`, `scrollingY`,
 * `hovering`, `hasOverflowX`, `hasOverflowY`, `overflowXStart`,
 * `overflowXEnd`, `overflowYStart`, `overflowYEnd`, and `cornerHidden` for
 * markup that depends on state.
 *
 * `scrollbar({ element, thumb, orientation?, keepMounted? })` returns
 * `element` with `thumb` placed inside, or `undefined` when that axis does
 * not overflow unless `keepMounted` is `true`. The thumb comes after the
 * children already on `element` and before any chained on the result.
 * `corner` returns `undefined` unless both axes overflow. Both validate their element tags
 * before deciding whether to return `undefined`.
 *
 * The component's own attributes win over those set on a builder before the
 * part: `role` on `root` and `content`, `tabindex` on `viewport`,
 * `aria-hidden` on `scrollbar` and `corner`, and the data attributes on every
 * part. Layout and sizing inline styles are appended after the consumer's
 * inline `style`.
 *
 * History restore saves nothing of it: after Back, forward or a reload it
 * starts from `init`.
 *
 * @stability experimental
 * @category components
 * @since 0.1.0
 */
export declare const ScrollArea: import("@effect/ui/Component").Headless<{
    readonly overflowEdgeThreshold?: number | {
        readonly xStart?: number | undefined;
        readonly xEnd?: number | undefined;
        readonly yStart?: number | undefined;
        readonly yEnd?: number | undefined;
    } | undefined;
}, never, {
    scrolling: boolean;
    scrollingX: boolean;
    scrollingY: boolean;
    hovering: boolean;
    hasOverflowX: boolean;
    hasOverflowY: boolean;
    overflowXStart: boolean;
    overflowXEnd: boolean;
    overflowYStart: boolean;
    overflowYEnd: boolean;
    cornerHidden: boolean;
    root: View.Part<"div", [], never>;
    viewport: View.Part<"div", [], never>;
    content: View.Part<"div", [], never>;
    scrollbar: (<B extends View.PartTarget<"div">, T extends View.PartTarget<"div">>({ element, keepMounted, orientation, thumb }: {
        readonly element: B;
        readonly thumb: T;
        readonly orientation?: ScrollAreaOrientation | undefined;
        readonly keepMounted?: boolean | undefined;
    }) => ScrollbarOf<B, T> | undefined) & Pick<View.Part<"div", [orientation: "horizontal" | "vertical", thumb: View.Content<unknown, any>], never>, "~R">;
    corner: (<B extends View.PartTarget<"div">>(element: B) => ReturnType<B["attr"]> | undefined) & Pick<View.Part<"div", [], never>, "~R">;
}, never, never, never, never, never, never>;
export {};
//# sourceMappingURL=ScrollArea.d.ts.map
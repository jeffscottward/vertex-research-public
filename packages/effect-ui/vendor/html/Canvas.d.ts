import * as Schema from "effect/Schema";
import * as Mount from "../Mount.ts";
import * as UiSchema from "../UiSchema.ts";
import type * as View from "../View.ts";
import type * as Html from "./Html.ts";
/**
 * A point in scene coordinates.
 *
 * @stability experimental
 * @category shapes
 * @since 0.1.0
 */
export declare const Point: Schema.Struct<{
    readonly x: Schema.Number;
    readonly y: Schema.Number;
}>;
/**
 * A point in scene coordinates.
 *
 * @stability experimental
 * @category shapes
 * @since 0.1.0
 */
export interface Point extends Schema.Schema.Type<typeof Point> {
}
/**
 * A source rectangle in image pixels.
 *
 * @stability experimental
 * @category shapes
 * @since 0.1.0
 */
export declare const Crop: Schema.Struct<{
    readonly x: Schema.Number;
    readonly y: Schema.Number;
    readonly width: Schema.Number;
    readonly height: Schema.Number;
}>;
/**
 * A source rectangle in image pixels.
 *
 * @stability experimental
 * @category shapes
 * @since 0.1.0
 */
export interface Crop extends Schema.Schema.Type<typeof Crop> {
}
/**
 * How the ends of a stroked open path look.
 *
 * @stability experimental
 * @category shapes
 * @since 0.1.0
 */
export declare const LineCap: Schema.Literals<readonly ["butt", "round", "square"]>;
/**
 * How two stroked segments of a path meet.
 *
 * @stability experimental
 * @category shapes
 * @since 0.1.0
 */
export declare const LineJoin: Schema.Literals<readonly ["miter", "round", "bevel"]>;
/**
 * Where a `Text` sits across its `x`.
 *
 * @stability experimental
 * @category shapes
 * @since 0.1.0
 */
export declare const TextAlign: Schema.Literals<readonly ["left", "center", "right", "start", "end"]>;
/**
 * Where a `Text` sits across its `y`.
 *
 * @stability experimental
 * @category shapes
 * @since 0.1.0
 */
export declare const TextBaseline: Schema.Literals<readonly ["top", "middle", "bottom", "alphabetic", "hanging", "ideographic"]>;
declare const RectSchema: Schema.TaggedStruct<"Rect", {
    readonly x: Schema.Number;
    readonly y: Schema.Number;
    readonly width: Schema.Number;
    readonly height: Schema.Number;
    readonly fill: Schema.optional<Schema.String>;
    readonly stroke: Schema.optional<Schema.String>;
    readonly lineWidth: Schema.optional<Schema.Number>;
}>;
/**
 * A rectangle, filled, stroked or both.
 *
 * @stability experimental
 * @category shapes
 * @since 0.1.0
 */
export interface Rect extends Schema.Schema.Type<typeof RectSchema> {
}
/**
 * A rectangle's Schema, and its constructor, which doesn't validate:
 * `Canvas.Rect({ x: 0, y: 0, width: 600, height: 400, fill: "#000" })`.
 *
 * @stability experimental
 * @category shapes
 * @since 0.1.0
 */
export declare const Rect: typeof RectSchema & ((fields: Omit<Rect, "_tag">) => Rect);
declare const CircleSchema: Schema.TaggedStruct<"Circle", {
    readonly x: Schema.Number;
    readonly y: Schema.Number;
    readonly radius: Schema.Number;
    readonly fill: Schema.optional<Schema.String>;
    readonly stroke: Schema.optional<Schema.String>;
    readonly lineWidth: Schema.optional<Schema.Number>;
}>;
/**
 * A circle around `x` and `y`, filled, stroked or both.
 *
 * @stability experimental
 * @category shapes
 * @since 0.1.0
 */
export interface Circle extends Schema.Schema.Type<typeof CircleSchema> {
}
/**
 * A circle's Schema, and its constructor, which doesn't validate.
 *
 * @stability experimental
 * @category shapes
 * @since 0.1.0
 */
export declare const Circle: typeof CircleSchema & ((fields: Omit<Circle, "_tag">) => Circle);
/**
 * The steps of a `Path`, with a constructor per step that doesn't
 * validate: `MoveTo`, `LineTo`, `QuadTo` and `BezierTo`, which take
 * their control points before the end point, and `Close`, which draws back
 * to where the path started.
 *
 * @stability experimental
 * @category shapes
 * @since 0.1.0
 */
export declare const PathCommand: UiSchema.TaggedEnum<{
    readonly BezierTo: Schema.TaggedStruct<"BezierTo", {
        readonly cp1x: Schema.Number;
        readonly cp1y: Schema.Number;
        readonly cp2x: Schema.Number;
        readonly cp2y: Schema.Number;
        readonly x: Schema.Number;
        readonly y: Schema.Number;
    }>;
    readonly Close: Schema.TaggedStruct<"Close", {}>;
    readonly LineTo: Schema.TaggedStruct<"LineTo", {
        readonly x: Schema.Number;
        readonly y: Schema.Number;
    }>;
    readonly MoveTo: Schema.TaggedStruct<"MoveTo", {
        readonly x: Schema.Number;
        readonly y: Schema.Number;
    }>;
    readonly QuadTo: Schema.TaggedStruct<"QuadTo", {
        readonly cpx: Schema.Number;
        readonly cpy: Schema.Number;
        readonly x: Schema.Number;
        readonly y: Schema.Number;
    }>;
}>;
/**
 * A step of a `Path`.
 *
 * @stability experimental
 * @category shapes
 * @since 0.1.0
 */
export type PathCommand = typeof PathCommand.Type;
declare const PathSchema: Schema.TaggedStruct<"Path", {
    readonly commands: Schema.$Array<UiSchema.TaggedEnum<{
        readonly BezierTo: Schema.TaggedStruct<"BezierTo", {
            readonly cp1x: Schema.Number;
            readonly cp1y: Schema.Number;
            readonly cp2x: Schema.Number;
            readonly cp2y: Schema.Number;
            readonly x: Schema.Number;
            readonly y: Schema.Number;
        }>;
        readonly Close: Schema.TaggedStruct<"Close", {}>;
        readonly LineTo: Schema.TaggedStruct<"LineTo", {
            readonly x: Schema.Number;
            readonly y: Schema.Number;
        }>;
        readonly MoveTo: Schema.TaggedStruct<"MoveTo", {
            readonly x: Schema.Number;
            readonly y: Schema.Number;
        }>;
        readonly QuadTo: Schema.TaggedStruct<"QuadTo", {
            readonly cpx: Schema.Number;
            readonly cpy: Schema.Number;
            readonly x: Schema.Number;
            readonly y: Schema.Number;
        }>;
    }>>;
    readonly fill: Schema.optional<Schema.String>;
    readonly stroke: Schema.optional<Schema.String>;
    readonly lineWidth: Schema.optional<Schema.Number>;
    readonly lineCap: Schema.optional<Schema.Literals<readonly ["butt", "round", "square"]>>;
    readonly lineJoin: Schema.optional<Schema.Literals<readonly ["miter", "round", "bevel"]>>;
}>;
/**
 * A path drawn by its `commands`, filled, stroked or both.
 *
 * @stability experimental
 * @category shapes
 * @since 0.1.0
 */
export interface Path extends Schema.Schema.Type<typeof PathSchema> {
}
/**
 * A path's Schema, and its constructor, which doesn't validate.
 *
 * @stability experimental
 * @category shapes
 * @since 0.1.0
 */
export declare const Path: typeof PathSchema & ((fields: Omit<Path, "_tag">) => Path);
declare const TextSchema: Schema.TaggedStruct<"Text", {
    readonly x: Schema.Number;
    readonly y: Schema.Number;
    readonly content: Schema.String;
    readonly font: Schema.optional<Schema.String>;
    readonly fill: Schema.optional<Schema.String>;
    readonly stroke: Schema.optional<Schema.String>;
    readonly lineWidth: Schema.optional<Schema.Number>;
    readonly align: Schema.optional<Schema.Literals<readonly ["left", "center", "right", "start", "end"]>>;
    readonly baseline: Schema.optional<Schema.Literals<readonly ["top", "middle", "bottom", "alphabetic", "hanging", "ideographic"]>>;
}>;
/**
 * One line of text at `x` and `y`, filled, stroked or both. `font` is
 * a CSS font, such as `"16px sans-serif"`.
 *
 * @stability experimental
 * @category shapes
 * @since 0.1.0
 */
export interface Text extends Schema.Schema.Type<typeof TextSchema> {
}
/**
 * A text's Schema, and its constructor, which doesn't validate.
 *
 * @stability experimental
 * @category shapes
 * @since 0.1.0
 */
export declare const Text: typeof TextSchema & ((fields: Omit<Text, "_tag">) => Text);
declare const ImageSchema: Schema.TaggedStruct<"Image", {
    readonly src: Schema.String;
    readonly x: Schema.Number;
    readonly y: Schema.Number;
    readonly width: Schema.optional<Schema.Number>;
    readonly height: Schema.optional<Schema.Number>;
    readonly crop: Schema.optional<Schema.Struct<{
        readonly x: Schema.Number;
        readonly y: Schema.Number;
        readonly width: Schema.Number;
        readonly height: Schema.Number;
    }>>;
    readonly smoothing: Schema.optional<Schema.Boolean>;
}>;
/**
 * An image at `x` and `y`, optionally cropped from `crop` in image pixels,
 * sized to `width` and `height` (defaulting to the crop or image size), and
 * drawn with `smoothing` (`false` for crisp pixel art). Draws nothing until
 * loaded.
 *
 * @stability experimental
 * @category shapes
 * @since 0.1.0
 */
export interface Image extends Schema.Schema.Type<typeof ImageSchema> {
}
/**
 * An image's Schema, and its constructor, which doesn't validate.
 *
 * @stability experimental
 * @category shapes
 * @since 0.1.0
 */
export declare const Image: typeof ImageSchema & ((fields: Omit<Image, "_tag">) => Image);
/**
 * Shapes drawn together, moved by `translate`, then turned by `rotate` in
 * radians, then sized by `scale`, and faded by `opacity`. A group in a
 * group adds its own on top.
 *
 * @stability experimental
 * @category shapes
 * @since 0.1.0
 */
export interface Group {
    readonly _tag: "Group";
    readonly shapes: ReadonlyArray<Shape>;
    readonly translate?: Point | undefined;
    readonly rotate?: number | undefined;
    readonly scale?: Point | undefined;
    readonly opacity?: number | undefined;
}
declare const GroupSchema: Schema.TaggedStruct<"Group", {
    readonly shapes: Schema.$Array<Schema.suspend<Schema.Codec<Shape, Shape, never, never>>>;
    readonly translate: Schema.optional<Schema.Struct<{
        readonly x: Schema.Number;
        readonly y: Schema.Number;
    }>>;
    readonly rotate: Schema.optional<Schema.Number>;
    readonly scale: Schema.optional<Schema.Struct<{
        readonly x: Schema.Number;
        readonly y: Schema.Number;
    }>>;
    readonly opacity: Schema.optional<Schema.Number>;
}>;
/**
 * A group's Schema, and its constructor, which doesn't validate.
 *
 * @stability experimental
 * @category shapes
 * @since 0.1.0
 */
export declare const Group: typeof GroupSchema & ((fields: Omit<Group, "_tag">) => Group);
/**
 * Anything a scene holds.
 *
 * @stability experimental
 * @category shapes
 * @since 0.1.0
 */
export type Shape = Rect | Circle | Path | Text | Image | Group;
/**
 * The Schema of any shape.
 *
 * @stability experimental
 * @category shapes
 * @since 0.1.0
 */
export declare const Shape: Schema.Codec<Shape>;
/**
 * A 2D context `paint` draws on: a `<canvas>`'s or an `OffscreenCanvas`'s.
 *
 * @stability experimental
 * @category painting
 * @since 0.1.0
 */
export type Context2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
/**
 * A decoded image source `paint` can draw.
 *
 * @stability experimental
 * @category painting
 * @since 0.1.0
 */
export type ImageSource = HTMLImageElement | ImageBitmap | HTMLCanvasElement | OffscreenCanvas;
/**
 * Clears a `width` by `height` scene and draws `shapes` on `context`, in
 * order, so a later shape covers an earlier one.
 *
 * **When to use**
 *
 * Use to draw a scene outside `view`, such as on an `OffscreenCanvas` to
 * export an image. `Paint` calls it on each change.
 *
 * **Details**
 *
 * Each shape is drawn between `save` and `restore`, so its styles and a
 * group's transform don't reach the next one. The context's own transform
 * applies, which is how `Paint` scales a scene to its pixel ratio. Pass
 * `images` to resolve `Image` shapes by `src`; without it, or when it returns
 * `undefined`, an `Image` draws nothing.
 *
 * **Example** (Drawing on an `OffscreenCanvas`)
 *
 * ```ts
 * import { Canvas } from "@effect/ui/html"
 *
 * const offscreen = new OffscreenCanvas(100, 100)
 * Canvas.paint(offscreen.getContext("2d")!, {
 *   width: 100,
 *   height: 100,
 *   shapes: [Canvas.Rect({ x: 0, y: 0, width: 100, height: 100, fill: "navy" })]
 * })
 * ```
 *
 * @stability experimental
 * @category painting
 * @since 0.1.0
 */
export declare const paint: (context: Context2D, scene: {
    readonly width: number;
    readonly height: number;
    readonly shapes: ReadonlyArray<Shape>;
}, images?: (src: string) => ImageSource | undefined) => void;
/**
 * The pointer events a canvas reports.
 *
 * @stability experimental
 * @category mounts
 * @since 0.1.0
 */
export declare const PointerEvent: Schema.Literals<readonly ["pointerdown", "pointermove", "pointerup"]>;
/**
 * A pointer event a canvas reports.
 *
 * @stability experimental
 * @category mounts
 * @since 0.1.0
 */
export type PointerEvent = typeof PointerEvent.Type;
/**
 * What `Paint` reports: the event, and its pointer payload with `x` and
 * `y` in scene coordinates.
 *
 * @stability experimental
 * @category mounts
 * @since 0.1.0
 */
export interface Pointer extends Html.PointerPayload {
    readonly event: PointerEvent;
}
/**
 * How many backing-store pixels a canvas has per scene unit: a number, or
 * `"auto"` for the screen's `devicePixelRatio`.
 *
 * @stability experimental
 * @category mounts
 * @since 0.1.0
 */
export declare const PixelRatio: Schema.Union<readonly [Schema.Number, Schema.Literal<"auto">]>;
/**
 * How many backing-store pixels a canvas has per scene unit.
 *
 * @stability experimental
 * @category mounts
 * @since 0.1.0
 */
export type PixelRatio = typeof PixelRatio.Type;
/**
 * The mount `view` puts on its canvas. It paints the scene when the canvas
 * is added and whenever its args change, and reports the pointer events
 * `listen` names.
 *
 * **Details**
 *
 * - Args compare by the Schemas' equivalence, so a render that leaves the
 *   scene equal doesn't repaint.
 * - `Image` shapes load per canvas, draw nothing until loaded, and repaint
 *   when ready without sending a message.
 * - The backing store is `width` by `height` times the pixel ratio, and the
 *   context is scaled to match, so shapes stay in scene coordinates.
 *   `"auto"` reads `devicePixelRatio` as the mount paints.
 * - A pointer's `x` and `y` are in scene coordinates whatever size the
 *   canvas is shown at.
 * - With `pointermove` or `pointerup` listened for, a press captures the
 *   pointer, so a drag that ends outside the canvas still sends its
 *   `pointerup`. A `pointercancel`, such as a touch the browser turns into
 *   a scroll, is reported as `pointerup`.
 * - On a copy of the page that runs no mounts, such as DevTools time
 *   travel, it paints the scene once and reports nothing.
 *
 * A test asserts on the args with `expectMount` and sends a `Pointer`
 * with `mounted`.
 *
 * @stability experimental
 * @category mounts
 * @since 0.1.0
 */
export declare const Paint: Mount.Factory<{
    readonly width: number;
    readonly height: number;
    readonly shapes: readonly Shape[];
    readonly pixelRatio: number | "auto";
    readonly listen: readonly ("pointerdown" | "pointermove" | "pointerup")[];
}, Pointer, HTMLCanvasElement, never>;
/**
 * A `<canvas>` builder: what `view` takes from the caller's `h` and
 * returns.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type CanvasElement<Msg, R = never> = Html.Element<Msg, R, Html.EventsOf<"canvas">, HTMLCanvasElement, "canvas">;
/**
 * The options of `view`.
 *
 * **Details**
 *
 * - `width` and `height`: the scene's size, which is the canvas's size on
 *   the page unless CSS sizes it.
 * - `shapes`: the scene, drawn in order.
 * - `pixelRatio`: backing-store pixels per scene unit, `1` by default.
 *   `"auto"` follows the screen, for sharp lines on a high-density
 *   display.
 * - `onPointerDown`, `onPointerMove` and `onPointerUp`: a message, or a
 *   function of the pointer payload with `x` and `y` in scene
 *   coordinates. A drag released outside the canvas still sends its
 *   `onPointerUp`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface ViewOptions<Msg> {
    readonly width: number;
    readonly height: number;
    readonly shapes: ReadonlyArray<Shape>;
    readonly pixelRatio?: PixelRatio | undefined;
    readonly onPointerDown?: View.Handler<Msg, Html.PointerPayload> | undefined;
    readonly onPointerMove?: View.Handler<Msg, Html.PointerPayload> | undefined;
    readonly onPointerUp?: View.Handler<Msg, Html.PointerPayload> | undefined;
}
/**
 * A `<canvas>` that shows `shapes`. Chain classes, attributes and
 * fallback children on the builder it returns.
 *
 * **Details**
 *
 * It writes `width` and `height` and puts `Paint` on the canvas, which
 * takes the element's one mount. The server writes the canvas and its
 * fallback children, and nothing is drawn until the client mounts it.
 *
 * With a `pixelRatio` other than `1`, the backing store is larger than
 * the scene, and a canvas lays out at its backing store's size. So `view`
 * also writes an inline `width` and `height` at the scene's size. A
 * chained `style` replaces them, such as `.style({ width: "100%" })` for a
 * canvas that follows its container.
 *
 * **Example** (A sharp canvas that follows its container)
 *
 * ```ts
 * import { Canvas, type Html } from "@effect/ui/html"
 *
 * declare const h: Html.Tags<never>
 *
 * const chart = Canvas.view(h, {
 *   width: 600,
 *   height: 300,
 *   pixelRatio: "auto",
 *   shapes: [Canvas.Rect({ x: 0, y: 0, width: 600, height: 300, fill: "#111" })]
 * }).style({ width: "100%" }).children("A chart of sales")
 * ```
 *
 * @stability experimental
 * @category views
 * @since 0.1.0
 */
export declare const view: <Msg>(h: {
    readonly canvas: CanvasElement<Msg>;
}, options: ViewOptions<NoInfer<Msg>>) => CanvasElement<Msg>;
export {};
//# sourceMappingURL=Canvas.d.ts.map
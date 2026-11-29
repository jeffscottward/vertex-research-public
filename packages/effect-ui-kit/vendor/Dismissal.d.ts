/**
 * Lets custom widgets share Dialog's dismissal stack. `TrackDismissal`
 * reports close requests; the consumer decides whether to close the widget.
 * Ignoring a request does not pass it to the layer below. Focus trapping and
 * focus return remain separate responsibilities.
 *
 * **Layer ordering**
 *
 * Mount `TrackDismissal` on the widget's element while it is visible. A
 * nested layer takes precedence over its ancestor; otherwise, the later
 * mount takes precedence. `Dialog`, `AlertDialog`, `Popover` and `Drawer`
 * share this stack. They claim every reason, even when configured to ignore
 * it, such as an outside press with `disablePointerDismissal`.
 * A modal dialog still traps Tab while a custom layer inside it is open.
 *
 * Each event selects the topmost layer that accepts its reason. Closing
 * that layer during the event does not pass the event to another layer.
 *
 * **Dismissal reasons**
 *
 * - `escape-key`: Escape, unless already prevented or an input method is
 *   composing. The selected layer prevents the key's default behavior.
 * - `outside-press`: a primary-button press outside the element. Mouse and
 *   pen presses request dismissal on pointerdown; touch waits for a click
 *   so scrolling does not dismiss. Scrollbars and toasts do not count.
 * - `focus-out`: focus moving outside the element. Focus moved by the kit
 *   or by a claimed outside press, through its click, does not request
 *   dismissal from any layer.
 * - `close-watcher`: Android's back gesture in browsers that support
 *   `CloseWatcher`.
 *
 * **Example** (An inline editor that keeps unsaved changes)
 *
 * ```ts import.meta.vitest
 * import { Mount, UiSchema } from "@effect/ui"
 * import { Html, HtmlServer } from "@effect/ui/html"
 * import { Dismissal } from "@effect/ui-kit"
 * import { Effect, Schema } from "effect"
 *
 * const NoteMessage = UiSchema.TaggedEnum({
 *   RequestedDismiss: { request: Dismissal.Request }
 * })
 *
 * const Note = Html.component({
 *   name: "Note",
 *   model: Schema.Struct({ editing: Schema.Boolean, dirty: Schema.Boolean }),
 *   message: NoteMessage
 * }).make({
 *   init: () => ({ editing: true, dirty: false }),
 *   update: {
 *     // Refuse while there are unsaved changes: the layer below still doesn't hear it.
 *     RequestedDismiss: ($) => $.model.dirty ? $.model : $.evolve({ editing: false })
 *   },
 *   view: (h, model) =>
 *     h.div(
 *       h.button.attr("id", "edit").children("Edit"),
 *       model.editing
 *         ? h.div.class("editor").onMount(
 *           Dismissal.TrackDismissal({ insideSelector: "#edit", reasons: ["escape-key", "outside-press"] }).pipe(
 *             Mount.map((request) => NoteMessage.RequestedDismiss({ request }))
 *           )
 *         ).children(h.input)
 *         : null
 *     )
 * })
 *
 * const { html } = await Effect.runPromise(HtmlServer.renderToHtml(Note, {}))
 * if (!html.includes("class=\"editor\"")) throw new Error("the editor isn't drawn")
 * ```
 *
 * @stability experimental
 * @since 0.1.0
 */
import * as Mount from "@effect/ui/Mount";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
/**
 * Dismissal reasons shared with Dialog's `DialogDismissReason`.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const Reason: Schema.Literals<readonly ["escape-key", "outside-press", "focus-out", "close-watcher"]>;
/**
 * Why a layer is asked to close.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type Reason = typeof Reason.Type;
/**
 * A request to close a layer: the reason, and the press's pointer type for
 * `outside-press`, `""` otherwise.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const Request: Schema.Struct<{
    readonly reason: Schema.Literals<readonly ["escape-key", "outside-press", "focus-out", "close-watcher"]>;
    readonly pointerType: Schema.String;
}>;
/**
 * A request to close a layer.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type Request = typeof Request.Type;
/**
 * Options for `TrackDismissal`.
 *
 * **Details**
 *
 * - `insideSelector`: elements outside the layer's element that count as
 *   inside it, such as its anchor, its trigger or a part drawn elsewhere:
 *   `[id="${anchorId}"]`.
 * - `reasons`: accepted reasons, defaulting to all four. Omitted reasons
 *   remain available to lower layers.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const TrackDismissalArgs: Schema.Struct<{
    readonly insideSelector: Schema.optional<Schema.String>;
    readonly reasons: Schema.optional<Schema.$Array<Schema.Literals<readonly ["escape-key", "outside-press", "focus-out", "close-watcher"]>>>;
}>;
/**
 * The args of `TrackDismissal`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type TrackDismissalArgs = typeof TrackDismissalArgs.Type;
/**
 * Returns a stream of close requests for `node`. Running the stream registers
 * the layer; stopping it removes the layer.
 *
 * **Details**
 *
 * An element accepts one mount. To combine dismissal with positioning, use
 * `Mount.makeStream` and merge this stream with `Positioning.trackPosition`.
 *
 * @stability experimental
 * @category mounts
 * @since 0.1.0
 */
export declare const trackDismissal: (node: HTMLElement, args?: TrackDismissalArgs, changes?: Stream.Stream<TrackDismissalArgs>) => Stream.Stream<Request>;
/**
 * Registers its element in the dismissal stack for the mount's lifetime.
 * Map each emitted `Request` to a message so your update handler can decide
 * whether to close the widget.
 *
 * **Details**
 *
 * Argument updates apply from the next event. See the module documentation
 * for layer ordering and dismissal reasons.
 *
 * A `Scene` has no document, so send a `Request` there with
 * `mounted(Dismissal.TrackDismissal, request)`.
 *
 * @stability experimental
 * @category mounts
 * @since 0.1.0
 */
export declare const TrackDismissal: Mount.Factory<{
    readonly insideSelector?: string | undefined;
    readonly reasons?: readonly ("close-watcher" | "escape-key" | "focus-out" | "outside-press")[] | undefined;
}, {
    readonly reason: "close-watcher" | "escape-key" | "focus-out" | "outside-press";
    readonly pointerType: string;
}, HTMLElement, never>;
//# sourceMappingURL=Dismissal.d.ts.map
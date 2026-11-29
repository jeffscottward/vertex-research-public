import type * as Component from "@effect/ui/Component";
import * as UiSchema from "@effect/ui/UiSchema";
import * as View from "@effect/ui/View";
import * as Schema from "effect/Schema";
/**
 * The content of a toast, as a sender posts it in `RequestedAdd`.
 *
 * **Details**
 *
 * - `id`: required, and picked by the sender, so a later `RequestedUpdate`
 *   or `RequestedClose` can name the toast. Build it from domain data, such
 *   as `save-${note.id}`.
 * - `title` and `description`: the text the consumer draws, and the
 *   toast's accessible name and description.
 * - `type`: any string, shown as `data-type` on the parts, for the
 *   consumer's styles and icons. `"loading"` never times out.
 * - `timeout`: milliseconds before the toast closes on its own, the
 *   provider's `timeout` by default. `0` keeps it until it's closed.
 * - `priority`: `"high"` announces the toast at once, as an alert, and
 *   makes the root an `alertdialog`. `"low"`, the default, waits for the
 *   screen reader to be idle.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const ToastData: Schema.Struct<{
    readonly id: Schema.String;
    readonly title: Schema.optional<Schema.String>;
    readonly description: Schema.optional<Schema.String>;
    readonly type: Schema.optional<Schema.String>;
    readonly timeout: Schema.optional<Schema.Number>;
    readonly priority: Schema.optional<Schema.Literals<readonly ["low", "high"]>>;
}>;
/**
 * The content of a toast, as a sender posts it in `RequestedAdd`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type ToastData = typeof ToastData.Type;
/**
 * A toast as the parts' `toasts` list it: its content, with where it is in
 * its life.
 *
 * **Details**
 *
 * - `transitionStatus`: `"starting"` until the toast is measured after it
 *   first renders, `"ending"` from when it closes until its exit transition
 *   ends, and `undefined` in between.
 * - `limited`: the toast is past the provider's `limit`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface ToastItem extends ToastData {
    readonly transitionStatus: "starting" | "ending" | undefined;
    readonly limited: boolean;
}
/**
 * The props of a `ToastProvider`.
 *
 * **Details**
 *
 * - `timeout`: milliseconds before a toast without its own `timeout` closes,
 *   5000 by default. `0` keeps toasts until they're closed.
 * - `limit`: how many toasts show at once, 3 by default. The older ones
 *   stay in the list, marked `limited` and `inert`, until newer ones close.
 * - `topLayer`: `false` draws the viewport in place, as an ordinary element
 *   where the view puts it, instead of as a popover in the top layer, as
 *   the module's **Layering** describes. `true` when left out.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const ToastProviderProps: Schema.Struct<{
    readonly timeout: Schema.optional<Schema.Number>;
    readonly limit: Schema.optional<Schema.Number>;
    readonly topLayer: Schema.optional<Schema.Boolean>;
}>;
/**
 * The props of a `ToastProvider`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type ToastProviderProps = typeof ToastProviderProps.Type;
/**
 * `Dismissed` reports that the user closed the toast `id`, with its close
 * part or Escape, or that its timeout ran out. A `RequestedClose` sent to the
 * provider emits nothing. Handling it is optional.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const ToastProviderEvents: UiSchema.TaggedEnum<{
    readonly Dismissed: Schema.TaggedStruct<"Dismissed", {
        readonly id: Schema.String;
    }>;
}>;
/**
 * What a `ToastProvider` emits.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type ToastProviderEvents = typeof ToastProviderEvents.Type;
/**
 * Keeps the app's toasts, and draws them with the consumer's markup where it
 * places the viewport. Call it once near the root with a `view` closure that
 * holds the app's body and the toasts, drawn with `toastProvider.toasts` and the parts.
 *
 * **Details**
 *
 * The provider shares state with the components in its closure, so any
 * `update` below it can `$.send(ToastProvider, ...)` a `RequestedAdd`,
 * `RequestedUpdate` or `RequestedClose`. A component that sends to it needs it
 * above: rendered outside the closure, it doesn't compile. The component
 * that renders the provider reaches it the same way, from a component
 * inside the closure.
 *
 * The parts also return `toasts`, newest first, closing toasts included,
 * and `expanded`. Draw every toast in `toasts`, limited and closing
 * ones too: a toast leaves the list once its root's exit transition ends.
 * A message an action button sends goes to the component whose closure
 * draws it, and the toast's `id` says which toast it was.
 *
 * Every provider update re-runs the closure, so put the app's body in it as
 * one normal component, which skips the re-render when its props are equal.
 *
 * The provider's attributes win over the ones the consumer set on the
 * builder it passes in: the ARIA and data attributes, ids, `tabindex`,
 * `inert` and `type`. That includes the ones a state leaves absent.
 * `aria-label` on the viewport is the consumer's, `"Notifications"` when
 * it sets none. The CSS variables are added after the consumer's inline
 * style. A handler the consumer adds to a part runs after the provider's
 * own.
 *
 * History restore saves nothing of it: after Back, forward or a reload it
 * starts from `init`.
 *
 * @stability experimental
 * @category components
 * @since 0.1.0
 */
export declare const ToastProvider: Component.Headless<{
    readonly timeout?: number | undefined;
    readonly limit?: number | undefined;
    readonly topLayer?: boolean | undefined;
}, {
    readonly _tag: "Dismissed";
    readonly id: string;
}, {
    toasts: readonly ToastItem[];
    expanded: boolean;
    viewport: View.Part<"div", [], never>;
    root: (<B extends View.PartTarget<"div"> & {
        readonly key: (key: string) => View.PartTarget<"div">;
    }>({ element, toast }: {
        readonly element: B;
        readonly toast: ToastItem;
    }) => ReturnType<B["attr"]>) & Pick<View.Part<"div", [toast: ToastItem], never>, "~R">;
    content: (<B extends View.PartTarget<"div">>({ element, toast }: {
        readonly element: B;
        readonly toast: ToastItem;
    }) => ReturnType<B["attr"]>) & Pick<View.Part<"div", [toast: ToastItem], never>, "~R">;
    title: (<B extends View.PartTarget<string>>({ element, toast }: {
        readonly element: B;
        readonly toast: ToastItem;
    }) => ReturnType<B["attr"]>) & Pick<View.Part<string, [toast: ToastItem], never>, "~R">;
    description: (<B extends View.PartTarget<string>>({ element, toast }: {
        readonly element: B;
        readonly toast: ToastItem;
    }) => ReturnType<B["attr"]>) & Pick<View.Part<string, [toast: ToastItem], never>, "~R">;
    action: (<B extends View.PartTarget<"button">>({ element, toast }: {
        readonly element: B;
        readonly toast: ToastItem;
    }) => ReturnType<B["attr"]>) & Pick<View.Part<"button", [toast: ToastItem], never>, "~R">;
    close: (<B extends View.PartTarget<"button">>({ element, toast }: {
        readonly element: B;
        readonly toast: ToastItem;
    }) => ReturnType<B["attr"]>) & Pick<View.Part<"button", [toast: ToastItem], never>, "~R">;
}, never, {
    readonly _tag: "RequestedAdd";
    readonly toast: {
        readonly id: string;
        readonly title?: string | undefined;
        readonly description?: string | undefined;
        readonly type?: string | undefined;
        readonly timeout?: number | undefined;
        readonly priority?: "high" | "low" | undefined;
    };
} | {
    readonly _tag: "RequestedClose";
    readonly id: string;
} | {
    readonly _tag: "RequestedUpdate";
    readonly id: string;
    readonly title?: string | undefined;
    readonly description?: string | undefined;
    readonly type?: string | undefined;
    readonly timeout?: number | undefined;
    readonly priority?: "high" | "low" | undefined;
}, Component.Shared<"ToastProvider">, {}, never, never>;
//# sourceMappingURL=Toast.d.ts.map
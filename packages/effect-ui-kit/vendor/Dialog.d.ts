/**
 * A popup that opens on top of the page and asks for the user's attention,
 * such as a form, a confirmation or a detail view.
 *
 * `Dialog` is headless: it owns the ids, the ARIA, the data attributes, focus,
 * dismissal and the popup's place in the top layer, and the consumer draws
 * the markup. The consumer owns whether the dialog is open, passes it as
 * `open`, and stores what the `RequestedOpen` and `RequestedClose` events
 * ask for. The dialog stays as it is until `open` changes, so a consumer can
 * refuse a close, such as an editor with unsaved changes asking first.
 *
 * **Anatomy**
 *
 * | Part           | Element                                              |
 * | :------------- | :--------------------------------------------------- |
 * | `trigger`      | `<button>` that opens the dialog                       |
 * | `portal`       | `<dialog>` in the top layer, around the parts below  |
 * | `backdrop`     | `<div>` that covers the page                           |
 * | `viewport`     | `<div>` that positions the popup                       |
 * | `popup`        | `<div>` with the dialog's content                      |
 * | `title`        | a heading, `<h1>` to `<h6>`, that labels the dialog          |
 * | `description`  | `<p>` that describes the dialog                        |
 * | `close`        | `<button>` that closes the dialog                      |
 * | `initialFocus` | any element, focused when the dialog opens           |
 * | `finalFocus`   | any element, focused when the dialog closes          |
 *
 * Each part takes the consumer's builder and returns it with the part
 * applied, and the consumer adds the children:
 * `dialog.portal(h.dialog)?.children(dialog.popup(h.div).children(dialog.title(h.h2).children("Settings")))`.
 * The portal returns `undefined` while the dialog is closed, unless
 * `keepMounted`, and the backdrop returns `undefined` in a nested dialog, unless
 * `forceRenderBackdrop`. `backdrop` and `viewport` are optional. A part's result
 * is a builder, so it can also be another kit call's `element`, such as a
 * ui-kit Button's.
 *
 * The portal is a `<dialog>` shown as a manual popover, in every mode, so it
 * sits in the top layer and needs no portal to another place in the document.
 * With `topLayer: false` it stays in place instead, as **In place** below
 * describes.
 * The kit resets its box inline to an empty one at the viewport's corner,
 * with nothing visible of its own, so style the backdrop, viewport and popup
 * as fixed-position layers:
 * `.viewport { position: fixed; inset: 0; display: grid; place-items: center }`.
 * With `modal: true`, the kit draws a transparent layer over the whole
 * viewport as the portal's first child, before the consumer's children. It
 * takes the presses meant for the page behind. A closed `keepMounted` portal
 * keeps it, inert, so the children after it keep their elements when the
 * dialog opens.
 *
 * **Data attributes**
 *
 * Each present with an empty value or absent:
 *
 * - `trigger`: `data-popup-open`
 * - `backdrop`: `data-open` / `data-closed`, `data-starting-style`,
 *   `data-ending-style`
 * - `viewport` and `popup`: the backdrop's, and `data-nested` and
 *   `data-nested-dialog-open`
 *
 * The popup also sets the CSS variable `--nested-dialogs`, the number of
 * dialogs open inside this one. `data-starting-style` is present for the first
 * frame after the dialog opens and `data-ending-style` while it closes, so a
 * transition can start from and end in a hidden style. The dialog stays shown
 * until the popup's own transitions and animations finish, then closes and
 * emits `Settled`. One that loops, such as a spinner's, doesn't count. For an
 * exit the kit can't see, such as one run by an animation library, set
 * `holdExit` while it runs: the dialog stays in its ending state until it is
 * cleared.
 *
 * **Keyboard**
 *
 * The trigger and the close button are native buttons, so Enter and Space
 * press them. Escape asks the topmost open dialog to close, wherever focus is,
 * unless an input method is composing, focus is in a popover drawn above
 * the dialog, such as a toast, or something already cancelled it with
 * `preventDefault`. A refused close keeps the dialog open as often as Escape
 * is pressed.
 *
 * When the dialog opens, focus moves to the `initialFocus` element, or else
 * to the first element in the popup that Tab reaches, or else to the popup.
 * Focus already inside the popup stays. Opened by touch, it focuses the popup
 * instead of the first field, so the on-screen keyboard doesn't open, but
 * still focuses an `initialFocus` element. `initialFocus: false` leaves focus
 * where it is. When the focused element inside is removed or hidden, focus
 * moves to the popup.
 *
 * As soon as the close starts, focus moves to the `finalFocus` element,
 * unless the dialog closed because focus left it, or because a press outside
 * gave focus to an element of the page. Otherwise, if focus was inside the
 * dialog, it moves to the trigger that opened it, or else to what had focus
 * before it opened. Focus that a press outside gave to the page or to
 * another dialog stays there. A dialog removed while focus is inside gives
 * focus back the same way. A touch that closes the dialog moves focus
 * once the finger lifts, so a tap on a field of the page keeps the field
 * focused. The popup is `inert` while the dialog closes, so during the exit
 * transition Tab skips it and screen readers don't reach it. Tab stays
 * inside a dialog with `modal: true` or `modal: "trap-focus"`.
 *
 * **Modes**
 *
 * - `modal: true`, the default: the page behind takes no presses, the page
 *   doesn't scroll, focus stays inside, and the page is hidden from screen
 *   readers.
 * - `modal: "trap-focus"`: focus stays inside and the page is hidden from
 *   screen readers, but the page behind still scrolls and takes clicks.
 * - `modal: false`: the page stays usable, and the dialog asks to close when
 *   focus leaves it. The portal has `aria-modal="false"`, as Chromium takes
 *   any `<dialog>` in the top layer as modal.
 *
 * The page is hidden with `aria-hidden` on everything outside the dialog,
 * except live regions such as the toasts. The scroll lock keeps the space of
 * the scrollbar, so the page doesn't shift, and leaves a lock the page
 * already has alone. Both end as soon as the close starts, so the page takes
 * presses and scrolls during the exit transition.
 *
 * A press outside the popup asks the topmost dialog to close: a click with
 * the main mouse button that starts and ends outside, or one finger. A press
 * on a scrollbar doesn't count. With `modal: true`, only a press on the
 * kit's layer, the backdrop or the portal around the popup counts, so a press
 * on a toast above it doesn't close it. In the other modes, any press outside
 * counts, a toast's too, even in a toast viewport drawn after the dialog
 * opened, except one on an element added to the page since the dialog
 * opened, in a new root or inside one already there. An element the renderer
 * reuses for new content counts as already there. Focus that such a press
 * moves out of the dialog doesn't close it either, but moving focus there
 * with the keyboard does. `disablePointerDismissal` turns that off, and the
 * close on focus leaving with it.
 *
 * In the modes other than `modal: true`, a press directly on the page that
 * closes the dialog still reaches what it landed on, as in Base UI: a tap or
 * a click on a button of the page closes the dialog and presses the button.
 * With `modal: true`, or when a tap lands on the dialog's own backdrop or
 * viewport, a finger closes the dialog as it touches and the tap's click is
 * dropped, so it doesn't land on the page behind it.
 *
 * The modal is the kit's, not the browser's: find-in-page and a script's
 * `focus()` still reach the page behind it. On Android, in a browser with
 * `CloseWatcher` such as Chrome, the back gesture asks the topmost open
 * dialog to close, with `close-watcher`, and a refused close keeps it open as
 * often as back is used. Firefox on Android has no `CloseWatcher`, so back
 * doesn't reach the dialog there. On desktop and iOS, close requests other
 * than Escape don't reach it.
 *
 * **In place**
 *
 * With `topLayer: false`, the portal is a `<dialog open>` where the view
 * draws it, like Base UI's portal given a `container`, so an ancestor's
 * `overflow`, `position` and stacking context apply to it. Its box is reset
 * to none of its own, so the backdrop, viewport and popup are positioned
 * against the nearest positioned ancestor:
 * `.card { position: relative; overflow: hidden }` with
 * `.viewport { position: absolute; inset: 0 }` keeps the dialog inside the
 * card. Popups in the top layer, such as the toasts, stay above it.
 *
 * A dialog in place is never modal, whatever `modal` says: no scroll lock,
 * no `aria-hidden` and no layer over the viewport. It still asks to close
 * on Escape, a press outside and focus leaving it.
 *
 * **Nesting**
 *
 * A dialog drawn inside another one's popup is nested. It finds the dialog
 * above it by itself: the outer popup gets `data-nested-dialog-open` and
 * `--nested-dialogs`, the inner one `data-nested`, and only the inner one hears
 * Escape, outside presses and Android's back gesture. Two dialogs under one
 * parent each take a `key`. Of two dialogs open side by side, the one opened
 * later is on top, as in the browser's top layer, and only it hears them. Focus
 * a dialog moves by itself, into it as it opens or back to its trigger as it
 * closes, doesn't close another one with `modal: false`. Focus the user
 * moves out of it still does.
 *
 * A widget of the consumer's own joins the same stack with
 * `Dismissal.TrackDismissal`. Drawn in the popup, such as an inline editor,
 * it is above the dialog and hears them instead, while Tab still stays inside
 * a modal dialog.
 *
 * **Triggers drawn elsewhere**
 *
 * A `DialogTrigger` opens a dialog from another part of the page. Give the
 * dialog an `id` and the trigger the same `popupId`: the dialog then counts a
 * press on the trigger as the trigger's, not a press outside, and gives focus
 * back to it when it closes. Store the press's method and pass it as the
 * dialog's `openMethod`, so an open by touch is treated as one.
 *
 * **Example** (A settings dialog whose open state lives in the consumer's Model)
 *
 * ```ts import.meta.vitest
 * import { UiSchema } from "@effect/ui"
 * import { Html, HtmlServer } from "@effect/ui/html"
 * import { Dialog } from "@effect/ui-kit"
 * import { Effect, Schema } from "effect"
 *
 * const ToolbarMessage = UiSchema.TaggedEnum({ RequestedOpenSettings: {}, RequestedCloseSettings: {} })
 *
 * const Toolbar = Html.component({
 *   name: "Toolbar",
 *   model: Schema.Struct({ settings: Schema.Boolean }),
 *   message: ToolbarMessage
 * }).make({
 *   init: () => ({ settings: true }),
 *   update: {
 *     RequestedOpenSettings: ($) => $.evolve({ settings: true }),
 *     RequestedCloseSettings: ($) => $.evolve({ settings: false })
 *   },
 *   view: (h, model) =>
 *     Dialog(h, {
 *       props: { open: model.settings },
 *       onEmit: {
 *         RequestedOpen: () => ToolbarMessage.RequestedOpenSettings(),
 *         RequestedClose: () => ToolbarMessage.RequestedCloseSettings(),
 *         Settled: () => undefined
 *       },
 *       view: (dialog) =>
 *         h.div(
 *           dialog.trigger(h.button.class("button")).children("Settings"),
 *           dialog.portal(h.dialog)?.children(
 *             dialog.viewport(h.div.class("viewport")).children(
 *               dialog.popup(h.div.class("popup")).children(
 *                 dialog.title(h.h2).children("Settings"),
 *                 dialog.close(h.button.class("button")).children("Close")
 *               )
 *             )
 *           )
 *         )
 *     })
 * })
 *
 * // The popup keeps the consumer's class, and the dialog is labelled by its title.
 * const { html } = await Effect.runPromise(HtmlServer.renderToHtml(Toolbar, {}))
 * const title = /<h2 id="([^"]+)"/.exec(html)?.[1]
 * if (title === undefined || !html.includes(`aria-labelledby="${title}"`) || !html.includes(`class="popup"`)) {
 *   throw new Error("the dialog isn't labelled by its title")
 * }
 * ```
 *
 * @stability experimental
 * @since 0.1.0
 */
import type * as Component from "@effect/ui/Component";
import * as Html from "@effect/ui/html/Html";
import * as UiSchema from "@effect/ui/UiSchema";
import * as View from "@effect/ui/View";
import * as Schema from "effect/Schema";
/**
 * How a dialog limits the page behind it: `true` for a modal, `"trap-focus"`
 * to keep focus inside but leave the page usable, `false` for neither.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const DialogModal: Schema.Union<readonly [Schema.Boolean, Schema.Literal<"trap-focus">]>;
/**
 * How a dialog limits the page behind it.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type DialogModal = typeof DialogModal.Type;
/**
 * How the user opened or closed a dialog. `keyboard` covers Enter and Space
 * on a button and Escape.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const DialogInteraction: Schema.Literals<readonly ["mouse", "touch", "pen", "keyboard"]>;
/**
 * How the user opened or closed a dialog.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type DialogInteraction = typeof DialogInteraction.Type;
/**
 * Controls whether the dialog is open, how it treats the page behind it, and
 * where focus goes.
 *
 * **Details**
 *
 * - `open`: whether the dialog shows. Required: the consumer owns it.
 * - `modal`: `true` by default, `"trap-focus"` or `false`, as the module
 *   describes.
 * - `disablePointerDismissal`: a press outside the popup doesn't ask to
 *   close, and neither does focus leaving a dialog with `modal: false`.
 * - `triggerId`: the `id` of the trigger the dialog is open for, when it has
 *   several. Only that trigger gets `aria-expanded` and `data-popup-open`, and
 *   focus goes back to it. With none, every trigger reports the dialog open.
 * - `keepMounted`: the portal stays in the page while the dialog is closed,
 *   hidden.
 * - `forceRenderBackdrop`: a nested dialog draws its backdrop too.
 * - `nested`: `false` keeps a dialog drawn inside another one out of the
 *   nesting: the outer popup doesn't count it, neither gets the nesting
 *   attributes, and its backdrop draws. It is still on top, so only it hears
 *   Escape and outside presses. For a popup that isn't a second dialog to
 *   the user, such as a date picker in a form.
 * - `initialFocus`: `false` leaves focus where it is when the dialog opens.
 *   Clearing it while the dialog is open moves focus in as an open does.
 * - `finalFocus`: `false` leaves focus where it is when the dialog closes.
 * - `id`: the portal's `id`, generated when left out. Set it to pair the
 *   dialog with a `DialogTrigger` drawn somewhere else, as its `popupId`.
 * - `openMethod`: how the user opened the dialog, for a dialog opened from a
 *   `DialogTrigger`, whose press reports it. It wins over the one the
 *   dialog's own trigger records, and decides the focus of a touch open.
 * - `holdExit`: a closed dialog stays shown, in its ending state, while this
 *   is `true`, for an exit animation that the consumer runs itself. Set it
 *   back to `false` once that animation ends, and the dialog closes and
 *   emits `Settled`.
 * - `topLayer`: `false` draws the dialog in place instead of in the top
 *   layer, and makes it non-modal, as the module's **In place** describes.
 *   `true` when left out.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const DialogProps: Schema.Struct<{
    readonly open: Schema.Boolean;
    readonly modal: Schema.optional<Schema.Union<readonly [Schema.Boolean, Schema.Literal<"trap-focus">]>>;
    readonly disablePointerDismissal: Schema.optional<Schema.Boolean>;
    readonly triggerId: Schema.optional<Schema.NullOr<Schema.String>>;
    readonly keepMounted: Schema.optional<Schema.Boolean>;
    readonly forceRenderBackdrop: Schema.optional<Schema.Boolean>;
    readonly nested: Schema.optional<Schema.Boolean>;
    readonly initialFocus: Schema.optional<Schema.Boolean>;
    readonly finalFocus: Schema.optional<Schema.Boolean>;
    readonly id: Schema.optional<Schema.String>;
    readonly openMethod: Schema.optional<Schema.NullOr<Schema.Literals<readonly ["mouse", "touch", "pen", "keyboard"]>>>;
    readonly holdExit: Schema.optional<Schema.Boolean>;
    readonly topLayer: Schema.optional<Schema.Boolean>;
}>;
/**
 * The props of a `Dialog`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type DialogProps = typeof DialogProps.Type;
/**
 * Why a dialog asks to close: a press on its open trigger, a press outside
 * the popup, Escape, a press on the close part, focus leaving a dialog with
 * `modal: false`, or a close request from the browser, such as Android's back
 * gesture.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const DialogDismissReason: Schema.Literals<readonly ["trigger-press", "outside-press", "escape-key", "close-press", "focus-out", "close-watcher"]>;
/**
 * Why a dialog asks to close.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type DialogDismissReason = typeof DialogDismissReason.Type;
/**
 * `RequestedOpen` asks for the dialog to open, from a press on a trigger, with
 * the trigger's `id` if it has one. `RequestedClose` asks for it to close,
 * with the reason. The consumer decides whether to change `open`. `Settled`
 * reports that the transitions and animations of an open or a close finished.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const DialogEvents: UiSchema.TaggedEnum<{
    readonly RequestedClose: Schema.TaggedStruct<"RequestedClose", {
        readonly reason: Schema.Literals<readonly ["trigger-press", "outside-press", "escape-key", "close-press", "focus-out", "close-watcher"]>;
    }>;
    readonly RequestedOpen: Schema.TaggedStruct<"RequestedOpen", {
        readonly triggerId: Schema.NullOr<Schema.String>;
    }>;
    readonly Settled: Schema.TaggedStruct<"Settled", {
        readonly open: Schema.Boolean;
    }>;
}>;
/**
 * What a `Dialog` emits.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type DialogEvents = typeof DialogEvents.Type;
/**
 * Where a dialog is in its open or close transition: `starting` for the first
 * frame after it opens, `ending` while it closes, and `null` otherwise.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type DialogTransitionStatus = "starting" | "ending" | null;
/**
 * A press on a `DialogTrigger`: the trigger's `id`, if it has one, and how
 * the user pressed it.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface DialogTriggerPress {
    readonly triggerId: string | null;
    readonly method: DialogInteraction;
}
/**
 * A `<button>` builder: what `DialogTrigger` accepts as `element`, from the
 * caller's `h.button`, and what it returns.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type DialogTriggerElement<Msg, R = never> = Html.Element<Msg, R, Html.EventsOf<"button">, HTMLButtonElement, "button">;
/**
 * The props of a `DialogTrigger`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface DialogTriggerProps {
    /** Whether the dialog is open for this trigger. */
    readonly open: boolean;
    /** The dialog's `id`, which `aria-controls` points at while it is open. */
    readonly popupId?: string | undefined;
}
/**
 * A button that opens a dialog drawn somewhere else, such as in another
 * component. Call it with the caller's `h`, whether the dialog is open for
 * this trigger, the dialog's `id` as `popupId`, and what a press sends as
 * `onPress`, then chain the label.
 *
 * **Details**
 *
 * It sets the trigger's `aria-haspopup="dialog"`, `aria-expanded`,
 * `data-popup-open`, and `aria-controls` while the dialog is open, in
 * `forward`, so they win over the caller's. Give the dialog the same `id`
 * prop: the dialog then finds the trigger by its `aria-controls`, so a press
 * on it isn't a press outside, and focus goes back to it when the dialog
 * closes.
 *
 * `onPress` is a message, or a function of the press, which carries the
 * trigger's `id` and how the user pressed it. Store the method and pass it
 * as the dialog's `openMethod`, so an open by touch focuses the popup.
 *
 * Given `onPress`, a click handler of the caller's own, set on `element` or
 * chained after the call, throws at render: pass the message as `onPress`.
 *
 * @stability experimental
 * @category components
 * @since 0.1.0
 */
export declare const DialogTrigger: <Msg, R = never>(h: {
    readonly button: DialogTriggerElement<Msg>;
}, options: {
    /** The caller's `h.button`, to stack a part on it. `h.button` when left out. */
    readonly element?: DialogTriggerElement<Msg, R> | undefined;
    readonly props: DialogTriggerProps;
    /** What a press sends, with a click, Space or Enter. */
    readonly onPress?: NoInfer<Msg> | ((press: DialogTriggerPress) => NoInfer<Msg>) | undefined;
}) => DialogTriggerElement<Msg, R>;
/**
 * A headless dialog. Call it with the consumer's `h` and a `view` closure that
 * draws the trigger with `dialog.trigger` and the dialog with `dialog.portal` and the
 * parts inside it.
 *
 * **Details**
 *
 * The parts also return plain values for markup that depends on them:
 * `open`, `mounted` (the dialog shows, through its exit transition),
 * `transitionStatus`, `nested`, `nestedDialogs`, `triggerId`, the `id` of the
 * trigger the dialog is open for or last was, and `openMethod` and
 * `closeMethod`, how the user opened the open dialog and last closed it.
 * Draw `initialFocus` on a field only for some ways of opening by branching
 * on `dialog.openMethod`, which is `null` once the dialog closes.
 *
 * A trigger reports the `id` the consumer gave it in `RequestedOpen`: set it
 * on the builder before the part,
 * `dialog.trigger(h.button.attr("id", "edit-" + row.id))`. A trigger without
 * one gets a generated `id`. The dialog remembers the trigger that opened
 * it: only that one reports it open, and focus goes back to it. Pressing it
 * asks the dialog to close, and pressing another one while it is open asks
 * it to open for that one, which it then remembers.
 *
 * Each part's attributes win over the ones the consumer set on the builder
 * it passes in, including the ones a state leaves absent: on the trigger
 * `type`, `aria-haspopup`, `aria-expanded`, `aria-controls`, `data-popup-open`,
 * and `data-dialog-trigger`, which the dialog tells its triggers by; on the
 * portal `id`, `popover`, `open` and `aria-modal` (`open` alone with
 * `topLayer: false`); `role` on the backdrop and the viewport; the data
 * attributes on the backdrop (including `data-dialog-backdrop`), viewport and
 * popup; `id`, `tabindex` and `inert` on the popup; `type` on the close
 * part; `autofocus` on `initialFocus`; and
 * `data-final-focus`, which the dialog finds the element by, on `finalFocus`.
 * The title and description keep an `id` the consumer gives them, and get a
 * generated one otherwise. The portal's `aria-labelledby` and `aria-describedby`
 * point at the title and description that are drawn, after the consumer's
 * own. The portal's box, the backdrop's `user-select`, the `pointer-events` of
 * the closing backdrop and viewport, and the popup's `--nested-dialogs` are added
 * after the consumer's inline style. A handler the consumer adds to a part
 * runs after the dialog's own.
 *
 * On a host that doesn't run mounts, such as `TestHost`, an open dialog
 * shows, so `HtmlPlay` finds it. On the server, an open dialog in place
 * renders `open`, and one in the top layer stays hidden until the client's
 * first commit. On both, the dialog stays at `data-starting-style` and
 * closes without waiting for a transition.
 *
 * History restore saves nothing of it: after Back, forward or a reload it
 * starts from `init`.
 *
 * @stability experimental
 * @category components
 * @since 0.1.0
 */
export declare const Dialog: Component.Headless<{
    readonly open: boolean;
    readonly modal?: "trap-focus" | boolean | undefined;
    readonly disablePointerDismissal?: boolean | undefined;
    readonly triggerId?: string | null | undefined;
    readonly keepMounted?: boolean | undefined;
    readonly forceRenderBackdrop?: boolean | undefined;
    readonly nested?: boolean | undefined;
    readonly initialFocus?: boolean | undefined;
    readonly finalFocus?: boolean | undefined;
    readonly id?: string | undefined;
    readonly openMethod?: "keyboard" | "mouse" | "pen" | "touch" | null | undefined;
    readonly holdExit?: boolean | undefined;
    readonly topLayer?: boolean | undefined;
}, {
    readonly _tag: "RequestedClose";
    readonly reason: "close-press" | "close-watcher" | "escape-key" | "focus-out" | "outside-press" | "trigger-press";
} | {
    readonly _tag: "RequestedOpen";
    readonly triggerId: string | null;
} | {
    readonly _tag: "Settled";
    readonly open: boolean;
}, {
    open: boolean;
    mounted: boolean;
    transitionStatus: DialogTransitionStatus;
    nested: boolean;
    nestedDialogs: number;
    openMethod: "keyboard" | "mouse" | "pen" | "touch" | null;
    closeMethod: "keyboard" | "mouse" | "pen" | "touch" | null;
    triggerId: string | null;
    trigger: (<B extends View.PartTarget<"button">>(element: B) => ReturnType<B["attr"]>) & Pick<View.Part<"button", [triggerId: string | null, key: string, disabled: boolean], never>, "~R">;
    portal: (<B extends View.PartTarget<"dialog">>(element: B) => ReturnType<B["attr"]> | undefined) & Pick<View.Part<"dialog", [], never>, "~R">;
    backdrop: (<B extends View.PartTarget<"div">>(element: B) => ReturnType<B["attr"]> | undefined) & Pick<View.Part<"div", [], never>, "~R">;
    viewport: View.Part<"div", [], never>;
    popup: View.Part<"div", [], never>;
    title: (<B extends View.PartTarget<"h1" | "h2" | "h3" | "h4" | "h5" | "h6">>(element: B) => ReturnType<B["attr"]>) & Pick<View.Part<"h1" | "h2" | "h3" | "h4" | "h5" | "h6", [id: string], never>, "~R">;
    description: (<B extends View.PartTarget<"p">>(element: B) => ReturnType<B["attr"]>) & Pick<View.Part<"p", [id: string], never>, "~R">;
    close: View.Part<"button", [], never>;
    initialFocus: View.Part<string, [], never>;
    finalFocus: View.Part<string, [], never>;
}, never, never, Component.Shared<"Dialog">, {
    open: boolean;
}, number, never>;
//# sourceMappingURL=Dialog.d.ts.map
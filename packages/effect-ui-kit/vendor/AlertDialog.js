import * as Struct from "effect/Struct";
import { Dialog, DialogProps } from "./Dialog.js";
/**
 * Controls whether the alert dialog is open and where focus goes: a
 * `Dialog`'s props without `modal` and `disablePointerDismissal`, which an
 * alert dialog fixes, and without `topLayer`.
 *
 * **Details**
 *
 * - `open`: whether the alert dialog shows. Required: the consumer owns it.
 * - `triggerId`, `keepMounted`, `forceRenderBackdrop`, `initialFocus`,
 *   `finalFocus`, `id`, `openMethod` and `holdExit`: as for a `Dialog`.
 *
 * An alert dialog is always modal, so it always renders in the top layer.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export const AlertDialogProps = /*#__PURE__*/DialogProps.mapFields(/*#__PURE__*/Struct.omit(["modal", "disablePointerDismissal", "topLayer"]));
const alert = node => node.attr("role", "alertdialog");
/**
 * A headless alert dialog. Call it as a `Dialog`, with the consumer's `h`, a
 * `key` when it needs one, `props`, `onEmit` and a `view` closure that draws
 * the trigger with `alertDialog.trigger` and the alert dialog with `alertDialog.portal` and the
 * parts inside it.
 *
 * **Details**
 *
 * It declares a `Dialog` with `modal: true` and `disablePointerDismissal:
 * true`, so it emits the `Dialog`'s events. `RequestedClose` carries
 * `trigger-press`, `escape-key`, `close-press` or `close-watcher`, never
 * `outside-press` or `focus-out`.
 *
 * On top of the `Dialog`'s attributes, the portal's `role="alertdialog"` wins
 * over the consumer's, whether the consumer set it on the builder it passes
 * in or chained it after the part.
 *
 * @stability experimental
 * @category components
 * @since 0.1.0
 */
export const AlertDialog = (h, options) => Dialog(h, {
  ...options,
  props: {
    ...options.props,
    modal: true,
    disablePointerDismissal: true,
    topLayer: true
  },
  view: dialog => options.view({
    ...dialog,
    portal: element => dialog.portal(element)?.forward(alert)
  })
});

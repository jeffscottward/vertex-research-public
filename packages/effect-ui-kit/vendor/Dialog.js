import * as Html from "@effect/ui/html/Html";
import * as Mount from "@effect/ui/Mount";
import * as UiSchema from "@effect/ui/UiSchema";
import * as View from "@effect/ui/View";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { attrOf, flag, idOf, noSelect, withStyle, withTokens } from "./internal/attributes.js";
import { byAttribute, focusable, focusedOf, isElement, isHTMLElement, listenTrees, rootOf, tabbablesIn } from "./internal/dom.js";
import { methodOf, onPressClick, onScrollbar, trackComposing } from "./internal/interaction.js";
import { handOff, join, rewatch, stackOf, topFor } from "./internal/layers.js";
import { hideOthers, lockScroll, modalOf, nextLayerOrder } from "./internal/modal.js";
import { inKept, inPlaceBox, portalBox, raiseAboveShown } from "./internal/topLayer.js";
import { frameOf, settling, statusOf, transitionAttrs } from "./internal/transition.js";
/**
 * How a dialog limits the page behind it: `true` for a modal, `"trap-focus"`
 * to keep focus inside but leave the page usable, `false` for neither.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export const DialogModal = /*#__PURE__*/Schema.Union([Schema.Boolean, /*#__PURE__*/Schema.Literal("trap-focus")]);
/**
 * How the user opened or closed a dialog. `keyboard` covers Enter and Space
 * on a button and Escape.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export const DialogInteraction = /*#__PURE__*/Schema.Literals(["mouse", "touch", "pen", "keyboard"]);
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
export const DialogProps = /*#__PURE__*/Schema.Struct({
  open: Schema.Boolean,
  modal: /*#__PURE__*/Schema.optional(DialogModal),
  disablePointerDismissal: /*#__PURE__*/Schema.optional(Schema.Boolean),
  triggerId: /*#__PURE__*/Schema.optional(/*#__PURE__*/Schema.NullOr(Schema.String)),
  keepMounted: /*#__PURE__*/Schema.optional(Schema.Boolean),
  forceRenderBackdrop: /*#__PURE__*/Schema.optional(Schema.Boolean),
  nested: /*#__PURE__*/Schema.optional(Schema.Boolean),
  initialFocus: /*#__PURE__*/Schema.optional(Schema.Boolean),
  finalFocus: /*#__PURE__*/Schema.optional(Schema.Boolean),
  id: /*#__PURE__*/Schema.optional(Schema.String),
  openMethod: /*#__PURE__*/Schema.optional(/*#__PURE__*/Schema.NullOr(DialogInteraction)),
  holdExit: /*#__PURE__*/Schema.optional(Schema.Boolean),
  topLayer: /*#__PURE__*/Schema.optional(Schema.Boolean)
});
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
export const DialogDismissReason = /*#__PURE__*/Schema.Literals(["trigger-press", "outside-press", "escape-key", "close-press", "focus-out", "close-watcher"]);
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
export const DialogEvents = /*#__PURE__*/UiSchema.TaggedEnum({
  RequestedOpen: {
    triggerId: /*#__PURE__*/Schema.NullOr(Schema.String)
  },
  RequestedClose: {
    reason: DialogDismissReason
  },
  Settled: {
    open: Schema.Boolean
  }
});
const DialogMessage = /*#__PURE__*/UiSchema.TaggedEnum({
  ClickedTrigger: {
    triggerId: /*#__PURE__*/Schema.NullOr(Schema.String),
    key: Schema.String,
    pointerType: Schema.String
  },
  ClickedClose: {
    pointerType: Schema.String
  },
  PressedEscape: {},
  PressedOutside: {
    pointerType: Schema.String
  },
  FocusedOutside: {},
  CancelledCloseWatcher: {},
  ShowedPortal: {},
  RenderedFirstFrame: {},
  FinishedTransition: {
    open: Schema.Boolean
  },
  ChangedNested: {
    count: Schema.Number
  }
});
const DialogModel = /*#__PURE__*/Schema.Struct({
  mounted: Schema.Boolean,
  started: Schema.Boolean,
  nestedOpen: Schema.Number,
  trigger: /*#__PURE__*/Schema.NullOr(Schema.String),
  reason: /*#__PURE__*/Schema.NullOr(DialogDismissReason),
  openMethod: /*#__PURE__*/Schema.NullOr(DialogInteraction),
  closeMethod: /*#__PURE__*/Schema.NullOr(DialogInteraction)
});
const topmost = model => model.nestedOpen === 0;
const dismiss = ($, reason, closeMethod) => $.evolve({
  reason,
  closeMethod
}).emit(DialogEvents.RequestedClose({
  reason
}));
const blocker = /*#__PURE__*/new Html.Element("div").attrs({
  role: "presentation",
  style: "position:fixed;inset:0;" + noSelect
});
const layer = /*#__PURE__*/View.toNode(blocker);
const inertLayer = /*#__PURE__*/View.toNode(/*#__PURE__*/blocker.attr("inert", ""));
const closestOf = (target, selector) => (isElement(target) ? target : target.parentElement)?.closest(selector);
const inNested = (dialog, element) => element.parentElement?.closest("dialog") !== dialog;
const tabbables = (dialog, root) => tabbablesIn(root).filter(element => !inNested(dialog, element));
const TrackDialogArgs = {
  modal: DialogModal,
  open: Schema.Boolean,
  mounted: Schema.Boolean,
  started: Schema.Boolean,
  topmost: Schema.Boolean,
  dismissible: Schema.Boolean,
  initialFocus: Schema.Boolean,
  finalFocus: Schema.Boolean,
  openMethod: /*#__PURE__*/Schema.NullOr(DialogInteraction),
  closeMethod: /*#__PURE__*/Schema.NullOr(DialogInteraction),
  closedByFocusOut: Schema.Boolean,
  closedByOutsidePress: Schema.Boolean,
  triggerId: /*#__PURE__*/Schema.NullOr(Schema.String),
  holdExit: Schema.Boolean,
  portalId: Schema.String,
  popupId: Schema.String
};
const orderOf = ({
  layers
}, node) => layers.findIndex(layer => layer.node === node);
const inDialogAbove = (stack, node, target) => {
  const other = closestOf(target, "dialog");
  if (other == null || other === node || other.contains(node)) return false;
  const index = orderOf(stack, other);
  return index === -1 || index > orderOf(stack, node);
};
// A popover that isn't in the stack of layers, such as a toast. One that is,
// such as a `Dismissal` layer drawn as a popover, leaves Escape to the stack.
const inOtherLayer = (stack, node, target) => {
  const other = closestOf(target, "[popover]");
  return other != null && other !== node && !other.contains(node) && !node.contains(other) && !stack.layers.some(layer => layer.node.contains(target) && !layer.node.contains(node));
};
// Capture focus before the host commit shows the portal and moves focus inside.
const TrackDialog = /*#__PURE__*/Mount.makeStream("TrackDialog", {
  args: TrackDialogArgs,
  beforeCommit: true
}, (node, args, changes) => Stream.callback(queue => {
  const document = node.ownerDocument;
  const frame = frameOf(document.defaultView);
  const stack = stackOf(document);
  let current = args;
  const send = message => Queue.offerUnsafe(queue, message);
  const focusedNow = () => focusedOf(node);
  const popup = () => rootOf(node).getElementById(current.popupId) ?? node;
  const takes = (element, visible = false) => {
    handOff(element, visible);
    return focusedNow() === element;
  };
  const order = nextLayerOrder();
  // A dialog takes every claim, also the ones it ignores, such as a press
  // outside with `disablePointerDismissal`, so they don't reach a layer below.
  const entry = {
    node,
    open: () => current.open,
    takes: () => true,
    cancelled: () => send(DialogMessage.CancelledCloseWatcher())
  };
  const topmost = (claim, event) => current.topmost && topFor(stack, claim, event) === entry;
  const controls = `[aria-controls="${CSS.escape(args.portalId)}"]`;
  const anyTrigger = `${controls},[data-dialog-trigger="${CSS.escape(args.portalId)}"]`;
  const onTrigger = target => closestOf(target, anyTrigger) != null || trigger?.contains(target) === true;
  const findTrigger = () => {
    const root = rootOf(node);
    const focused = focusedNow();
    return (current.triggerId === null ? null : root.getElementById(current.triggerId)) ?? (isHTMLElement(focused) && focused.matches(controls) ? focused : root.querySelector(controls));
  };
  let trigger = findTrigger();
  const active = focusedNow();
  let focusInside = node.contains(active);
  let lastFocused = focusInside ? active : null;
  let before = isHTMLElement(active) && !focusInside ? active : null;
  const visited = [];
  let added = new WeakSet();
  const record = records => {
    for (const {
      addedNodes
    } of records) {
      for (const child of addedNodes) added.add(child);
    }
  };
  const page = new MutationObserver(record);
  const addedSince = target => {
    record(page.takeRecords());
    for (let at = target; at !== null && at !== document.body; at = at.parentNode) {
      if (added.has(at)) return true;
    }
    return false;
  };
  const focusFirst = from => {
    const root = popup();
    if (root.contains(from)) return;
    if (!current.initialFocus) {
      const focused = focusedNow();
      if (focused === null || !node.contains(focused)) return;
      if (isHTMLElement(from) && from !== document.body && from.isConnected) handOff(from);else focused.blur();
      return;
    }
    const marked = Array.from(node.querySelectorAll("[autofocus]")).find(element => !inNested(node, element));
    const visible = current.openMethod === "keyboard";
    if (marked === undefined && current.openMethod !== "touch" && tabbables(node, root).some(element => takes(element, visible))) return;
    handOff(marked ?? root, visible);
  };
  let release;
  const hold = () => {
    release?.();
    release = undefined;
    if (!current.open || current.modal === false) return;
    const shown = hideOthers(node, order);
    const unlock = current.modal === true ? lockScroll(document) : undefined;
    release = () => {
      shown();
      unlock?.();
    };
  };
  const onKeyDown = event => {
    if (event.defaultPrevented || !current.open) return;
    const target = event.target;
    if (event.key === "Escape") {
      if (!topmost("escape-key", event) || composing(event)) return;
      if (target !== null && inOtherLayer(stack, node, target)) return;
      event.preventDefault();
      send(DialogMessage.PressedEscape());
      return;
    }
    if (event.key !== "Tab" || current.modal === false || !topmost("focus", event)) return;
    const focused = focusedNow();
    if (focused !== null && focused !== document.body && !node.contains(focused) && (current.modal !== true || inOtherLayer(stack, node, focused))) return;
    const root = popup();
    const items = tabbables(node, root);
    const first = items[0];
    const last = items.at(-1);
    if (first === undefined || last === undefined) {
      event.preventDefault();
      handOff(root, true);
    } else if (!node.contains(focused) || (event.shiftKey ? focused === first || focused === root : focused === last)) {
      const to = event.shiftKey ? last : first;
      if (takes(to, true)) return event.preventDefault();
      // Chromium can't focus a `<details>` without a summary from script,
      // only with Tab. Focus an adjacent stop and let the browser handle Tab.
      const stop = document.createElement("span");
      stop.tabIndex = -1;
      to[event.shiftKey ? "after" : "before"](stop);
      stop.addEventListener("blur", () => stop.remove(), {
        once: true
      });
      if (!takes(stop)) {
        stop.remove();
        event.preventDefault();
      }
    }
  };
  const outside = target => {
    const root = popup();
    if (root.contains(target) || onTrigger(target)) return false;
    if (current.modal === true) {
      return isElement(target) && target !== node && target.closest("dialog") === node && (target.contains(root) || target.getAttribute("role") === "presentation");
    }
    return node.contains(target) || inKept(target) || !addedSince(target);
  };
  const hasBackdrop = () => node.querySelector(`[data-dialog-backdrop="${CSS.escape(args.portalId)}"]`) !== null;
  const touches = new Set();
  let pressed;
  let dismissing;
  let ignored = null;
  const listens = event => current.open && current.dismissible && topmost("outside-press", event);
  // A touch dismisses on pointerdown, so the dialog's layer, backdrop or
  // viewport has left or stopped taking events before the tap's click,
  // which would land on the page behind it. When the tap landed directly
  // on the page, its click goes through, as a mouse's does.
  const swallowClick = press => onPressClick(document, press, (click, end) => {
    click.preventDefault();
    click.stopPropagation();
    end();
  });
  const onPointerDown = event => {
    pressed = undefined;
    const target = event.target;
    const out = target !== null && outside(target);
    ignored = target !== null && current.open && !out && !node.contains(target) ? target : null;
    if (event.pointerType === "touch") touches.add(event.pointerId);
    if (!listens(event) || !event.isPrimary || event.button !== 0 || touches.size > 1) return;
    if (!out || event.pointerType !== "touch" && onScrollbar(target, event)) return;
    if (event.pointerType === "touch" || current.modal === "trap-focus" && !hasBackdrop()) {
      if (event.pointerType === "touch" && node.contains(target)) {
        swallowClick(event);
      }
      dismissing = event.pointerId;
      send(DialogMessage.PressedOutside({
        pointerType: event.pointerType
      }));
    } else {
      pressed = event.pointerType;
    }
  };
  const onPointerEnd = event => {
    touches.delete(event.pointerId);
    if (event.pointerId === dismissing) dismissing = undefined;
    ignored = null;
    const target = event.target;
    if (event.type === "pointercancel" || target === null || !outside(target)) pressed = undefined;
  };
  const onClick = event => {
    const pointerType = pressed;
    pressed = undefined;
    if (!listens(event)) return;
    if (pointerType === undefined && event.detail !== 0) return;
    const target = event.target;
    if (target === null || !outside(target)) return;
    send(DialogMessage.PressedOutside({
      pointerType: pointerType ?? ""
    }));
  };
  const onFocusIn = event => {
    const target = event.target;
    focusInside = target !== null && node.contains(target);
    if (focusInside) lastFocused = target;else if (isHTMLElement(target) && visited.push(target) > 20) {
      visited.shift();
    }
    if (focusInside || target === null || current.modal !== false || !current.open || !showed) return;
    if (!topmost("focus-out", event) || inDialogAbove(stack, node, target) || ignored !== null && target.contains(ignored)) return;
    if (current.dismissible && !onTrigger(target)) {
      send(DialogMessage.FocusedOutside());
    }
  };
  const recover = () => frame(() => {
    const focused = focusedNow();
    if (!current.open || !focusInside || lastFocused === null) return;
    if (focused !== null && focused !== document.body) return;
    if (lastFocused.isConnected && lastFocused.getClientRects().length > 0) return;
    handOff(popup());
  });
  const onFocusOut = event => {
    if (event.relatedTarget === null) recover();
  };
  const observer = new MutationObserver(recover);
  const opening = from => frame(() => {
    if (current.open && topmost("focus")) focusFirst(from);
    const focused = focusedNow();
    focusInside = node.contains(focused);
    if (focusInside) lastFocused = focused;
    if (current.open && !current.started) {
      frame(() => send(DialogMessage.RenderedFirstFrame()));
    }
  });
  const parentsOf = () => stack.layers.filter(other => other.node.contains(node));
  const restoreFocus = (parents, held) => {
    const {
      closedByFocusOut,
      closedByOutsidePress,
      closeMethod,
      finalFocus,
      portalId
    } = current;
    const focused = focusedNow();
    const away = !held && focused !== null && focused !== document.body && !node.contains(focused);
    // Focus in another layer stays there. Still inside this one, also in a
    // `Dismissal` layer mounted in the popup, it is this dialog's to return.
    if (focused !== null && !node.contains(focused) && stack.layers.some(other => other.open() && other.node.contains(focused) && !parents.includes(other))) return;
    if (!finalFocus) {
      if (focusInside && node.contains(focused)) focused?.blur();
      return;
    }
    const visible = closeMethod === "keyboard";
    const marked = closedByFocusOut || closedByOutsidePress && away ? null : byAttribute(rootOf(node), "data-final-focus", portalId);
    if (marked != null && focusable(marked)) return handOff(marked, visible);
    if (away) return;
    const back = [trigger, before, ...[...visited].reverse()].find(element => element != null && !node.contains(element) && focusable(element));
    handOff(back, visible);
  };
  const restore = parents => frame(() => {
    if (!current.open) restoreFocus(parents, false);
  });
  const closing = () => {
    const parents = parentsOf();
    const press = dismissing;
    if (press === undefined) return restore(parents);
    const done = new AbortController();
    const options = {
      capture: true,
      signal: done.signal
    };
    const end = event => {
      if (event.pointerId !== press) return;
      done.abort();
      restore(parents);
    };
    document.addEventListener("pointerup", end, options);
    document.addEventListener("pointercancel", end, options);
  };
  const transition = settling(node, popup, frame, open => send(DialogMessage.FinishedTransition({
    open
  })));
  const onChange = next => {
    const previous = current;
    current = next;
    if (next.mounted && !previous.mounted) shows();
    if (next.open && next.triggerId !== previous.triggerId) {
      trigger = findTrigger() ?? trigger;
    }
    if (next.open && previous.open && next.initialFocus && !previous.initialFocus) opening(focusedNow());
    if (next.open !== previous.open || next.modal !== previous.modal) hold();
    if (next.open !== previous.open) rewatch(stack);
    if (previous.open && !next.open) {
      pressed = undefined;
      closing();
    } else if (!previous.open && next.open) {
      send(DialogMessage.ShowedPortal());
      page.takeRecords();
      added = new WeakSet();
      const focused = focusedNow();
      if (isHTMLElement(focused) && !node.contains(focused)) {
        before = focused;
      }
      opening(focused);
    }
    transition.follow(previous, next);
  };
  const controller = new AbortController();
  const {
    signal
  } = controller;
  const composing = trackComposing(document, signal);
  let showed = false;
  const shows = () => {
    if (showed || signal.aborted) return;
    showed = true;
    raiseAboveShown(node, signal);
    opening(active);
  };
  return Effect.acquireRelease(Effect.sync(() => {
    join(stack, entry, signal);
    listenTrees(node, "keydown", onKeyDown, {
      signal
    });
    const captured = {
      capture: true,
      signal
    };
    listenTrees(node, "pointerdown", onPointerDown, captured);
    listenTrees(node, "pointerup", onPointerEnd, captured);
    listenTrees(node, "pointercancel", onPointerEnd, captured);
    listenTrees(node, "click", onClick, captured);
    listenTrees(node, "focusin", onFocusIn, captured);
    node.addEventListener("focusout", onFocusOut, {
      signal
    });
    if (document.body !== null) {
      page.observe(document.body, {
        subtree: true,
        childList: true
      });
    }
    observer.observe(node, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["class", "style", "hidden"]
    });
    hold();
    if (current.mounted) shows();else send(DialogMessage.ShowedPortal());
  }).pipe(Effect.tap(() => Effect.forkScoped(Stream.runForEach(changes, next => Effect.sync(() => onChange(next)))))), () => Effect.sync(() => {
    controller.abort();
    observer.disconnect();
    page.disconnect();
    release?.();
    transition.cancel();
    if (current.open) {
      const parents = parentsOf();
      const held = focusInside;
      frame(() => restoreFocus(parents, held));
    }
  }));
}));
const triggerAttrs = (builder, active, popupId) => builder.attrs({
  type: "button",
  "aria-haspopup": "dialog",
  "aria-expanded": active ? "true" : "false",
  "aria-controls": active ? popupId : undefined,
  "data-popup-open": flag(active),
  "data-dialog-trigger": popupId
});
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
export const DialogTrigger = (h, options) => {
  const element = options.element ?? h.button;
  const {
    onPress
  } = options;
  const {
    open,
    popupId
  } = options.props;
  return element.forward(node => {
    if (onPress !== undefined && node.handlers.click !== undefined) {
      throw new Error("DialogTrigger: the element already handles click, which DialogTrigger would replace. Send the message from onPress");
    }
    const button = triggerAttrs(node, open, popupId);
    if (onPress === undefined) return button;
    if (typeof onPress !== "function") return button.on("click", onPress);
    const triggerId = idOf(node);
    const press = onPress;
    return button.on("click", ({
      pointerType
    }) => press({
      triggerId,
      method: methodOf(pointerType)
    }));
  });
};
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
export const Dialog = /*#__PURE__*/Html.component({
  name: "Dialog",
  props: DialogProps,
  model: DialogModel,
  message: DialogMessage,
  events: DialogEvents,
  shares: {
    value: ({
      props
    }) => ({
      open: props.open
    }),
    collects: {
      schema: Schema.Number,
      onChange: counts => DialogMessage.ChangedNested({
        count: counts.reduce((sum, count) => sum + count, 0)
      })
    }
  },
  reads: {
    parent: {
      owner: "self",
      optional: true,
      report: (model, props) => props.open && props.nested !== false ? 1 + model.nestedOpen : 0
    }
  },
  restore: false
}).make({
  init: () => ({
    mounted: false,
    started: false,
    nestedOpen: 0,
    trigger: null,
    reason: null,
    openMethod: null,
    closeMethod: null
  }),
  update: {
    ClickedTrigger: ($, {
      key,
      pointerType,
      triggerId
    }) => {
      const method = methodOf(pointerType);
      const active = $.props.triggerId ?? $.model.trigger;
      if ($.props.open && (active === null || active === key)) {
        return dismiss($, "trigger-press", method);
      }
      return $.evolve({
        trigger: key,
        reason: null,
        openMethod: method
      }).emit(DialogEvents.RequestedOpen({
        triggerId
      }));
    },
    ClickedClose: ($, {
      pointerType
    }) => $.props.open ? dismiss($, "close-press", methodOf(pointerType)) : $.model,
    PressedEscape: $ => $.props.open && topmost($.model) ? dismiss($, "escape-key", "keyboard") : $.model,
    PressedOutside: ($, {
      pointerType
    }) => $.props.open && topmost($.model) && $.props.disablePointerDismissal !== true ? dismiss($, "outside-press", methodOf(pointerType)) : $.model,
    CancelledCloseWatcher: $ => $.props.open && topmost($.model) ? dismiss($, "close-watcher", null) : $.model,
    FocusedOutside: $ => $.props.open && topmost($.model) && modalOf($.props) === false && $.props.disablePointerDismissal !== true ? dismiss($, "focus-out", null) : $.model,
    ShowedPortal: $ => $.props.open ? $.evolve({
      mounted: true,
      reason: null,
      closeMethod: null
    }) : $.evolve({
      mounted: true
    }),
    RenderedFirstFrame: $ => $.props.open ? $.evolve({
      started: true
    }) : $.model,
    FinishedTransition: ($, {
      open
    }) => {
      if (open !== $.props.open) return $.model;
      if (open) return $.emit(DialogEvents.Settled({
        open
      }));
      return $.model.mounted && $.props.holdExit !== true ? $.evolve({
        mounted: false,
        started: false,
        openMethod: null
      }).emit(DialogEvents.Settled({
        open
      })) : $.model;
    },
    ChangedNested: ($, {
      count
    }) => $.evolve({
      nestedOpen: count
    })
  },
  parts: (p, model) => {
    const props = p.props;
    const topLayer = props.topLayer !== false;
    const modal = modalOf(props);
    const open = props.open;
    const shown = open || model.mounted;
    const transitionStatus = statusOf(model, props);
    const nested = p.reads.parent !== undefined && props.nested !== false;
    const nestedDialogs = model.nestedOpen;
    const portalId = props.id ?? p.id("portal");
    const openMethod = open ? props.openMethod ?? model.openMethod : null;
    const activeTrigger = props.triggerId ?? model.trigger;
    const popupId = p.id("popup");
    let triggers = 0;
    let titleId;
    let descriptionId;
    const states = builder => transitionAttrs(builder, open, transitionStatus);
    const nesting = builder => states(builder).attrs({
      "data-nested": flag(nested),
      "data-nested-dialog-open": flag(nestedDialogs > 0)
    });
    const passThrough = "pointer-events:none";
    const triggerPart = p.part("button", (b, triggerId, key, disabled) => {
      const button = triggerAttrs(b.attr("id", key), open && (activeTrigger === null || activeTrigger === key), portalId);
      // A click can still reach a disabled button from an element inside it.
      return disabled ? button : button.on("click", ({
        pointerType
      }) => DialogMessage.ClickedTrigger({
        triggerId,
        key,
        pointerType
      }));
    });
    const trigger = View.wrapPart(triggerPart, element => {
      const id = idOf(element);
      return triggerPart(element, id, id ?? p.id("trigger", triggers++), attrOf(element, "disabled") !== undefined);
    });
    const portalPart = p.part("dialog", b => {
      const identified = b.attr("id", portalId).attr("aria-modal", modal === false ? "false" : undefined);
      // In place, set `open` directly: `.open()` calls `dialog.show()`, which ignores `initialFocus: false`.
      const placed = topLayer ? identified.open(false).popover("manual", shown) : identified.attr("open", flag(shown));
      const dialog = placed.forward(node => node.attrs({
        style: withStyle(node.elementAttrs.style, topLayer ? portalBox : inPlaceBox),
        "aria-labelledby": withTokens(node.elementAttrs["aria-labelledby"], titleId),
        "aria-describedby": withTokens(node.elementAttrs["aria-describedby"], descriptionId)
      })).children(modal === true && (open ? layer : inertLayer));
      if (!shown) return dialog;
      return dialog.onMount(TrackDialog({
        modal,
        open,
        mounted: model.mounted,
        started: model.started,
        topmost: nestedDialogs === 0,
        dismissible: props.disablePointerDismissal !== true,
        initialFocus: props.initialFocus !== false,
        finalFocus: props.finalFocus !== false,
        openMethod,
        closeMethod: model.closeMethod,
        closedByFocusOut: model.reason === "focus-out",
        closedByOutsidePress: model.reason === "outside-press",
        triggerId: activeTrigger,
        holdExit: props.holdExit === true,
        portalId,
        popupId
      }));
    });
    const portal = View.wrapPart(portalPart, element => {
      const out = portalPart(element);
      return shown || props.keepMounted === true ? out : undefined;
    });
    const backdropPart = p.part("div", b => states(b).attrs({
      role: "presentation",
      "data-dialog-backdrop": portalId
    }).forward(node => node.attr("style", withStyle(node.elementAttrs.style, open ? noSelect : noSelect + ";" + passThrough))));
    const backdrop = View.wrapPart(backdropPart, element => {
      const out = backdropPart(element);
      return nested && props.forceRenderBackdrop !== true ? undefined : out;
    });
    const viewport = p.part("div", b => nesting(b).attr("role", "presentation").forward(node => open ? node : node.attr("style", withStyle(node.elementAttrs.style, passThrough))));
    const popup = p.part("div", b => nesting(b).attrs({
      id: popupId,
      tabindex: "-1",
      inert: flag(!open)
    }).forward(node => node.attr("style", withStyle(node.elementAttrs.style, `--nested-dialogs:${nestedDialogs}`))));
    const titlePart = p.part(["h1", "h2", "h3", "h4", "h5", "h6"], (b, id) => b.attr("id", id).forward(node => {
      titleId = node.elementAttrs.id ?? id;
      return node;
    }));
    const title = View.wrapPart(titlePart, element => {
      titleId = idOf(element) ?? p.id("title");
      return titlePart(element, titleId);
    });
    const descriptionPart = p.part("p", (b, id) => b.attr("id", id).forward(node => {
      descriptionId = node.elementAttrs.id ?? id;
      return node;
    }));
    const description = View.wrapPart(descriptionPart, element => {
      descriptionId = idOf(element) ?? p.id("description");
      return descriptionPart(element, descriptionId);
    });
    const close = p.part("button", b => b.attr("type", "button").on("click", ({
      pointerType
    }) => DialogMessage.ClickedClose({
      pointerType
    })));
    const initialFocus = p.part(b => b.attr("autofocus", props.initialFocus === false ? undefined : ""));
    const finalFocus = p.part(b => b.attr("data-final-focus", portalId));
    return {
      open,
      mounted: shown,
      transitionStatus,
      nested,
      nestedDialogs,
      openMethod,
      closeMethod: model.closeMethod,
      triggerId: activeTrigger,
      trigger,
      portal,
      backdrop,
      viewport,
      popup,
      title,
      description,
      close,
      initialFocus,
      finalFocus
    };
  }
});

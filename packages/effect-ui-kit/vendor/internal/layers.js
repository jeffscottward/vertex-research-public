import { perDocument } from "./dom.js";
import { onPressClick } from "./interaction.js";
import { isAndroid } from "./platform.js";
import { frameOf } from "./transition.js";
export const stackOf = /*#__PURE__*/perDocument(document => ({
  document,
  layers: [],
  watched: undefined,
  pressed: undefined
}));
// Suppress focus-out requests through the outside press's click, even if
// the dismissed layer has unmounted. Click handlers can also move focus.
export const claimPress = (stack, press, clicked) => {
  stack.pressed = press;
  onPressClick(stack.document, press, (click, end) => {
    // A label forwards its click to its field, so a tap can click twice.
    clicked?.(click);
    clicked = undefined;
    setTimeout(end, 0);
  }, () => {
    if (stack.pressed === press) stack.pressed = undefined;
  });
};
let handing = 0;
// Focus the kit moves itself, which doesn't count as focus leaving a layer.
export const handOff = (element, visible = false) => {
  if (element == null) return;
  // Never `false`, which hides a focus ring the browser would draw.
  const focusVisible = visible || undefined;
  handing++;
  try {
    element.focus({
      preventScroll: true,
      focusVisible
    });
  } finally {
    handing--;
  }
};
const topOf = (stack, claim) => claim === "focus-out" && (handing > 0 || stack.pressed !== undefined) ? undefined : stack.layers.reduce((top, layer) => !layer.open() || !layer.takes(claim) ? top : top === undefined || top.node.contains(layer.node) || !layer.node.contains(top.node) ? layer : top, undefined);
const decided = /*#__PURE__*/new WeakMap();
// Decided once per event, which asks for one claim, so a layer that closes
// while the event runs doesn't hand it on to the one below.
export const topFor = (stack, claim, event) => {
  if (event === undefined) return topOf(stack, claim);
  if (!decided.has(event)) decided.set(event, topOf(stack, claim));
  return decided.get(event);
};
// Android's back gesture. Elsewhere a `CloseWatcher` would also take Escape.
const watch = (stack, layer) => {
  const view = stack.document.defaultView;
  const Watcher = isAndroid(view) ? view.CloseWatcher : undefined;
  if (Watcher === undefined) return undefined;
  const watcher = new Watcher();
  watcher.addEventListener("cancel", event => {
    if (event.cancelable) event.preventDefault();
    layer.cancelled();
  });
  watcher.addEventListener("close", () => {
    if (stack.watched?.watcher !== watcher) return;
    stack.watched = undefined;
    frameOf(view)(() => rewatch(stack));
  });
  return watcher;
};
export const rewatch = stack => {
  const top = topOf(stack, "close-watcher");
  if (stack.watched?.layer === top) return;
  stack.watched?.watcher.destroy();
  const watcher = top && watch(stack, top);
  stack.watched = top !== undefined && watcher !== undefined ? {
    layer: top,
    watcher
  } : undefined;
};
export const join = (stack, layer, signal) => {
  stack.layers.push(layer);
  rewatch(stack);
  signal.addEventListener("abort", () => {
    stack.layers.splice(stack.layers.indexOf(layer), 1);
    rewatch(stack);
  });
};

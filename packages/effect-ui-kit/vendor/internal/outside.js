import { focusedOf, listenTrees } from "./dom.js";
import { onScrollbar } from "./interaction.js";
import { inKept } from "./topLayer.js";
export const listenOutside = (node, signal, outside) => {
  let touchPress = false;
  const onPointerDown = event => {
    touchPress = false;
    const target = event.target;
    if (!outside.open() || target === null || event.button !== 0 && outside.anyButton?.() !== true || !event.isPrimary || outside.inside(target)) return;
    if (inKept(target)) return;
    if (event.pointerType === "touch") touchPress = true;else if (!onScrollbar(target, event)) outside.pressed(event.pointerType);
  };
  const onClick = event => {
    if (!touchPress) return;
    touchPress = false;
    const target = event.target;
    if (outside.open() && target !== null && !outside.inside(target)) {
      outside.pressed("touch");
    }
  };
  const focused = outside.focused;
  const onFocusIn = event => {
    const target = event.target;
    if (outside.open() && target !== null && !outside.inside(target)) {
      focused?.();
    }
  };
  const captured = {
    capture: true,
    signal
  };
  listenTrees(node, "pointerdown", onPointerDown, captured);
  listenTrees(node, "click", onClick, captured);
  if (focused !== undefined) listenTrees(node, "focusin", onFocusIn, captured);
  const left = outside.left;
  if (left === undefined) return;
  let settle;
  const isInside = target => target !== null && outside.inside(target);
  const onFocusOut = event => {
    if (!isInside(event.target)) return;
    clearTimeout(settle);
    settle = setTimeout(() => {
      if (outside.open() && !isInside(focusedOf(node))) left();
    }, 0);
  };
  listenTrees(node, "focusout", onFocusOut, captured);
  signal.addEventListener("abort", () => clearTimeout(settle));
};
export const releasedOutside = (event, inside, anchor) => {
  const target = event.target;
  if (target === null || inside(target)) return false;
  if (anchor === null) return true;
  const r = anchor.getBoundingClientRect();
  return event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom;
};

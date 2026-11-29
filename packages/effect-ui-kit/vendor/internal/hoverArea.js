import { elementOf } from "./dom.js";
import { inSafeArea } from "./safeArea.js";
// Watches whether the pointer is in a popup's hover area: on `node`, on an
// element that matches `triggers`, or in the triangle between the point
// where it left a trigger and `node`. Fast moves can report a departure
// point outside the trigger, so the point is clamped to the trigger's box.
// `report` receives `true` outside the area and `false` inside it. After
// the first report, it is called only when that value changes.
// The listeners stay until `signal` aborts.
export const watchHoverArea = (node, signal, triggers, report) => {
  const document = node.ownerDocument;
  let from = null;
  let away = null;
  const inside = target => {
    const element = elementOf(target);
    return element !== null && (node.contains(element) || element.closest(triggers()) !== null);
  };
  const change = next => {
    if (away === next) return;
    away = next;
    report(next);
  };
  const options = {
    capture: true,
    passive: true,
    signal
  };
  document.addEventListener("mouseleave", event => {
    const trigger = elementOf(event.target);
    if (trigger?.matches(triggers()) !== true) return;
    const box = trigger.getBoundingClientRect();
    from = {
      x: Math.min(Math.max(event.clientX, box.left), box.right),
      y: Math.min(Math.max(event.clientY, box.top), box.bottom)
    };
  }, options);
  document.addEventListener("mousemove", event => {
    if (inside(event.target)) return change(false);
    const point = {
      x: event.clientX,
      y: event.clientY
    };
    if (from !== null && inSafeArea(point, from, node.getBoundingClientRect())) {
      return change(false);
    }
    from = null;
    change(true);
  }, options);
  document.addEventListener("mouseout", event => {
    if (event.relatedTarget !== null) return;
    from = null;
    change(true);
  }, options);
};

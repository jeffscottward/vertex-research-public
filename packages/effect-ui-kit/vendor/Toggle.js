import { pressedAttrs } from "./internal/attributes.js";
/**
 * A toggle button. Call it with the consumer's `h`, the `props`, and the
 * click as `onToggle`, then chain the label with `.children(...)`.
 *
 * **Details**
 *
 * `onToggle` is what a click sends: it gets the value the user asked for,
 * which the consumer stores and passes back as `pressed`. It never cancels
 * the click. A disabled toggle sets no click handler, and the browser gives
 * a disabled button no click.
 *
 * `Toggle` returns the builder it was given, or `h.button`, and writes its
 * own attributes when the element is built. So they win over the
 * consumer's, set on `element` or chained after the call: `type`,
 * `disabled`, `aria-pressed`, `aria-disabled`, `data-pressed` and
 * `data-disabled`, including the ones a state leaves absent. A `disabled`
 * the consumer sets is removed unless the `disabled` prop is set. The
 * consumer's other attributes, handlers and children, and a part's layer,
 * stay.
 *
 * With `onToggle`, a click handler of the consumer's own, set on
 * `element` or chained after the call, throws at render, whatever the
 * state: send the message from `onToggle`. Without it, `Toggle` sets no
 * click handler, so the consumer's stays, and without one a click reaches
 * an ancestor's.
 *
 * @stability experimental
 * @category components
 * @since 0.1.0
 */
export const Toggle = (h, options) => {
  const element = options.element ?? h.button;
  const {
    onToggle,
    props
  } = options;
  const disabled = props.disabled === true;
  // The writes wait for the finished button, so they come after whatever
  // the consumer chains on it, and the check sees a click handler chained
  // after the call.
  return element.forward(node => {
    // By `onToggle` alone, not by the state: a clash that waited for the
    // toggle to be enabled would first show in production.
    if (onToggle !== undefined && node.handlers.click !== undefined) {
      throw new Error("Toggle: the element already handles click, which onToggle would replace. Send the message from onToggle");
    }
    const button = pressedAttrs(node, props.pressed, disabled);
    return !disabled && onToggle !== undefined ? button.on("click", () => onToggle({
      pressed: !props.pressed
    })) : button;
  });
};

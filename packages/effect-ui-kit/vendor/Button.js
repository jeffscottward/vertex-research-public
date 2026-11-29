import { flag } from "./internal/attributes.js";
/**
 * A button that can stay focusable while disabled. Call it with the
 * caller's `h` and the press as `onPress`, then chain the label with
 * `.children(...)`.
 *
 * **Details**
 *
 * `Button` returns the builder it was given, or `h.button`, and writes its
 * own attributes in `forward`, when the element is built. So they win over
 * the caller's, set on `element` or chained after the call: `type`,
 * `disabled`, `aria-disabled` and `data-disabled`, including the ones a
 * state leaves absent. A `disabled` the caller sets is removed unless the
 * `disabled` prop is set. The caller's other attributes, handlers and
 * children, and a part's layer, stay.
 *
 * `Button` sets the click handler for `onPress`, and for a disabled
 * button with `focusableWhenDisabled`, whose click it cancels. Given
 * either, a click handler of the caller's own, set on `element` or chained
 * after the call, throws at render, whatever the state: pass the message
 * as `onPress`. Given neither, `Button` sets no click handler, so the
 * caller's stays, and without one a click reaches an ancestor's.
 *
 * @stability experimental
 * @category components
 * @since 0.1.0
 */
export const Button = (h, options = {}) => {
  const element = options.element ?? h.button;
  const {
    onPress
  } = options;
  const props = options.props ?? {};
  const disabled = props.disabled === true;
  const focusable = disabled && props.focusableWhenDisabled === true;
  // The writes wait for the finished button, so they come after whatever
  // the caller chains on it, and the check sees a click handler chained
  // after the call.
  return element.forward(node => {
    // By the options alone, not by the state: a clash that waited for the
    // button to be disabled would first show in production.
    if ((onPress !== undefined || props.focusableWhenDisabled === true) && node.handlers.click !== undefined) {
      throw new Error("Button: the element already handles click, which Button would replace. Send the message from onPress");
    }
    const button = node.attrs({
      type: props.type ?? "button",
      "aria-disabled": focusable ? "true" : undefined,
      "data-disabled": flag(disabled)
    }).disabled(disabled && !focusable);
    // A focusable disabled button keeps receiving clicks, so it cancels
    // them, and a submit button doesn't submit its form. A natively
    // disabled one receives none. `onPress` only sends: an enabled reset
    // button resets.
    return focusable ? button.on("click", () => undefined, {
      preventDefault: "always"
    }) : !disabled && onPress !== undefined ? button.on("click", onPress) : button;
  });
};

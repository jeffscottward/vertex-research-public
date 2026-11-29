import { flag } from "./internal/attributes.js";
/**
 * A text input. Call it with the caller's `h`, the `value` as `props`,
 * and what an edit sends as `onUpdate`.
 *
 * **Details**
 *
 * `Input` returns the builder it was given, or `h.input`, and writes its
 * own state in `forward`, when the element is built. So it wins over the
 * caller's, set on `element` or chained after the call: the `value`
 * property, `disabled`, `aria-disabled` and `data-disabled`, including
 * the ones a state leaves absent. A `disabled` the caller sets is removed
 * unless the `disabled` prop is set, and `aria-disabled` is always
 * removed, as the native `disabled` reports it. The caller's other
 * attributes and handlers stay. This holds for attribute names written in
 * lowercase: `Input` doesn't remove a caller's `.attr("DISABLED", "")`,
 * and an HTML host reads it as `disabled`.
 *
 * `onUpdate` is what an `input` event sends, on every edit, with the
 * value the user left in the field. It never cancels the event. Until the
 * caller passes that value back, the input goes on showing `value`. A
 * disabled input sets no handler.
 *
 * Given `onUpdate`, an `input` handler of the caller's own, set on
 * `element` or chained after the call, throws at render, whatever the
 * state. Without `onUpdate`, `Input` sets no handler, so the caller's
 * stays.
 *
 * @stability experimental
 * @category components
 * @since 0.1.0
 */
export const Input = (h, options) => {
  const element = options.element ?? h.input;
  const {
    onUpdate,
    props
  } = options;
  const disabled = props.disabled === true;
  // The writes wait for the finished input, so they come after whatever
  // the caller chains on it, and the check sees an input handler chained
  // after the call.
  return element.forward(node => {
    // By `onUpdate` alone, not by the state: a disabled input sets no
    // handler now, but the clash would only show once it was enabled.
    if (onUpdate !== undefined && node.handlers.input !== undefined) {
      throw new Error("Input: the element already handles input, which onUpdate would replace. Send the message from onUpdate");
    }
    const input = node.value(props.value).attrs({
      // Never set: the native `disabled` reports it.
      "aria-disabled": undefined,
      "data-disabled": flag(disabled)
    }).disabled(disabled);
    return !disabled && onUpdate !== undefined ? input.on("input", ({
      value
    }) => onUpdate({
      value
    })) : input;
  });
};

import { flag } from "./internal/attributes.js";
import { field } from "./internal/field.js";
// The state attributes, the same on the root and the thumb so either one
// can be styled on its own. Each is written in every state, as `undefined`
// removes what the consumer set.
const state = (builder, props) => builder.attrs({
  "data-checked": flag(props.checked),
  "data-unchecked": flag(!props.checked),
  "data-disabled": flag(props.disabled),
  "data-readonly": flag(props.readOnly),
  "data-required": flag(props.required)
});
/**
 * A switch. Call it with the consumer's `h`, the `props`, and a `view`
 * closure that draws the root with `parts.root(h.button)`, usually with
 * `parts.thumb(h.span.class("thumb"))` as a child. It returns what `view`
 * returns.
 *
 * **Details**
 *
 * `onToggle` is what a click sends: it gets the value the user asked for,
 * which the consumer stores and passes back as `checked`. It never
 * cancels the click. A read-only switch, or one without `onToggle`, sets
 * no click handler, so its click goes to the nearest ancestor that handles
 * one. A disabled switch sets none either, and the browser gives a
 * disabled button no click.
 *
 * The switch's own attributes win over the ones the consumer set on the
 * builders, before the part or after it: `type`, `role`, `disabled`, the ARIA state
 * (`aria-checked`, `aria-disabled`, `aria-readonly`, `aria-required`),
 * the thumb's `aria-hidden="true"`, which keeps its content out of the
 * switch's name, and the data attributes. That includes the ones a state
 * leaves absent, so a `disabled` on the consumer's button is removed unless
 * the `disabled` prop is set.
 *
 * @stability experimental
 * @category components
 * @since 0.1.0
 */
export const Switch = (_h, options) => {
  const {
    onToggle,
    props
  } = options;
  const interactive = props.disabled !== true && props.readOnly !== true;
  const hidden = field(props);
  return options.view({
    checked: props.checked,
    disabled: props.disabled === true,
    readOnly: props.readOnly === true,
    required: props.required === true,
    root: element => element.children(hidden).forward(node => {
      // By `onToggle` alone, not by the state: a read-only switch sets no
      // handler now, but the clash would only show once it became editable.
      if (onToggle !== undefined && node.handlers.click !== undefined) {
        throw new Error("Switch: the root already handles click, which onToggle would replace. Send the message from onToggle");
      }
      const root = state(node, props).attrs({
        // Inside a form a button submits by default.
        type: "button",
        role: "switch",
        "aria-checked": String(props.checked),
        "aria-readonly": props.readOnly === true ? "true" : undefined,
        "aria-required": props.required === true ? "true" : undefined,
        // Never set: the native `disabled` reports it.
        "aria-disabled": undefined
      }).disabled(props.disabled === true);
      return interactive && onToggle !== undefined ? root.on("click", () => onToggle({
        checked: !props.checked
      })) : root;
    }),
    thumb: element => element.forward(node => state(node, props).attr("aria-hidden", "true"))
  });
};

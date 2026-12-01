import * as Html from "@effect/ui/html/Html";
import * as View from "@effect/ui/View";
// What the form submits for these props, or nothing, like a checkbox: an off
// control without an `uncheckedValue` and a disabled one submit nothing.
const submitted = props => props.name === undefined || props.disabled === true ? undefined : props.checked ? props.value ?? "on" : props.uncheckedValue;
const proxies = /*#__PURE__*/new WeakSet();
// The hidden input inside the root. A hidden input isn't interactive
// content, so it may sit inside a <button>, and a form still submits it.
export const field = props => {
  const value = submitted(props);
  if (value === undefined) return undefined;
  const node = View.toNode(new Html.VoidElement("input").attrs({
    type: "hidden",
    name: props.name,
    value,
    form: props.form
  }));
  proxies.add(node);
  return node;
};
// The control without that input, for a control something else disabled
// after it read its own props, such as a field.
export const withoutField = control => ({
  ...control,
  children: control.children.filter(node => !proxies.has(node))
});

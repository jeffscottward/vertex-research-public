import { separatorAttrs } from "./internal/attributes.js";
/**
 * A static divider between sections of content. Call it with the caller's
 * `h`, then chain classes or attributes on the returned `<div>` builder.
 *
 * **Details**
 *
 * `Separator` returns the builder it was given, or `h.div`, and writes its
 * own attributes in `forward`, when the element is built. So they win over
 * the caller's, set on `element` or chained after the call: `role`,
 * `aria-orientation` and `data-orientation`. A purely decorative divider
 * keeps the caller's `role="none"` or `role="presentation"`, and drops
 * `aria-orientation`. Other attributes, handlers and children stay.
 *
 * @stability experimental
 * @category components
 * @since 0.1.0
 */
export const Separator = (h, options = {}) => {
  const element = options.element ?? h.div;
  const orientation = options.props?.orientation ?? "horizontal";
  return element.forward(node => {
    const role = node.elementAttrs.role;
    const own = separatorAttrs(node, orientation);
    return role === "none" || role === "presentation" ? own.attrs({
      role,
      "aria-orientation": undefined
    }) : own;
  });
};

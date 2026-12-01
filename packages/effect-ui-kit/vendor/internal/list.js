import * as View from "@effect/ui/View";
export const keyed = part => View.wrapPart(part, (element, value, ...rest) => part(element.key(value), value, ...rest));
export const valued = part => View.wrapPart(part, ({
  element,
  value
}) => part(element.key(value), value));
export const grouped = part => View.wrapPart(part, ({
  element,
  group
}) => part(element, group));

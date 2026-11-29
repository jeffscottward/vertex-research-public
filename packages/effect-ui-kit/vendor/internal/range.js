import * as Html from "@effect/ui/html/Html";
import * as View from "@effect/ui/View";
import { noSelect, visuallyHidden } from "./attributes.js";
export const clamp = (value, min, max) => Math.min(Math.max(value, min), max);
// Where a number sits in a range: the number clamped to the range, and its
// share of the range as a percentage from 0 to 100. `NaN` counts as `min`,
// and an empty range as 0%.
export const placeInRange = (value, min, max) => {
  const span = max - min;
  const raw = span <= 0 ? 0 : (value - min) * 100 / span;
  return {
    value: clamp(Number.isNaN(value) ? min : value, min, max),
    percentage: clamp(Number.isNaN(raw) ? 0 : raw, 0, 100)
  };
};
// The default text for a value: its percentage, rounded to a whole number,
// the same on the server and in the browser.
export const percentText = percentage => `${Math.round(percentage)}%`;
export const cssPercent = percentage => `${Math.round(percentage * 1000) / 1000}%`;
// What the indicator adds to its inline style, after the consumer's, to be
// as wide as the percentage.
export const indicatorSize = percentage => `inset-inline-start:0;height:inherit;width:${cssPercent(percentage)}`;
// The value part's text, unless there is none or the consumer gave the part
// children of its own. Run in `forward`, so it reads the children chained
// after the part too.
export const fillValue = (node, text) => text === undefined || node.content !== undefined && node.content.length > 0 ? node : node.children(text);
// Appended after the root's children so NVDA reads the label, not just the
// value; `noSelect` keeps the fallback text out of copy-paste.
export const nvdaLabel = /*#__PURE__*/View.toNode(/*#__PURE__*/new Html.Element("span").attrs({
  role: "presentation",
  style: visuallyHidden + ";" + noSelect
}).children("x"));

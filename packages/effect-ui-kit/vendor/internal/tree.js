import * as View from "@effect/ui/View";
import { withTokens } from "./attributes.js";
export const rewrite = (node, f) => {
  const replaced = f(node);
  if (replaced !== undefined) return replaced;
  if (node._tag !== "Element") return node;
  let children;
  node.children.forEach((child, i) => {
    const next = rewrite(child, f);
    if (children !== undefined) children.push(next);else if (next !== child) children = [...node.children.slice(0, i), next];
  });
  return children === undefined ? node : {
    ...node,
    children
  };
};
export const find = (node, f) => {
  for (const child of View.nodes(node)) {
    if (child._tag === "Element" && f(child)) return child;
  }
  return undefined;
};
const withAttr = (element, name, value) => {
  if (element.attrs[name] === value) return element;
  const attrs = {
    ...element.attrs
  };
  if (value === undefined) delete attrs[name];else attrs[name] = value;
  return {
    ...element,
    attrs
  };
};
const layerOf = builder => builder.owned[builder.owned.length - 1];
// Build a part and find its element even when a `forward` hook wraps it.
export const buildOwn = node => {
  const layer = layerOf(node);
  const built = View.build(node, []);
  return {
    layer,
    built,
    own: find(built, element => element.owned?.includes(layer) === true)
  };
};
export const carries = (element, layers) => element.owned?.some(layer => layers.has(layer)) === true;
export const setTokensOn = (node, layers, name, value) => rewrite(node, element => {
  if (element._tag !== "Element") return undefined;
  const layer = element.owned?.find(l => layers.has(l));
  return layer === undefined ? undefined : withAttr(element, name, withTokens(layers.get(layer), value));
});

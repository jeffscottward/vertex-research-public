import * as Struct from "effect/Struct";
import { Menu, MenuProps } from "./Menu.js";
/**
 * Controls whether the context menu is open, its items and its placement:
 * a `Menu`'s props without the ones for a button, hovering, submenus and
 * filtering.
 *
 * **Details**
 *
 * - `open`, `items`, `disabled`, `loopFocus`, `orientation`,
 *   `highlightItemOnHover`, `id`, `finalFocus` and `holdExit`: as for a
 *   `Menu`. `disabled` also lets the browser's own menu show.
 * - the `Positioning.PositionerFields`. `side` is `"bottom"` and `align`
 *   `"start"` when left out. Opened at the pointer with `side` left out and
 *   `align` not `"center"`, `sideOffset` is -5 and `alignOffset` 2, so the
 *   popup's corner sits under the pointer. `arrowPadding` is 0
 *   and `positionMethod` `"fixed"` when left out. The popup slides along
 *   the pointer's side to stay inside the boundary, unless
 *   `collisionAvoidance.side` is `"flip"`. With `topLayer: false`, the menu
 *   is drawn in place, as for a `Menu`, and `positionMethod` is
 *   `"absolute"` when left out, so the menu stays inside the area's
 *   clipping ancestors.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export const ContextMenuProps = /*#__PURE__*/MenuProps.mapFields(/*#__PURE__*/Struct.omit(["modal", "openOnHover", "delay", "closeDelay", "closeParentOnEsc", "parentItem", "triggerId", "openMethod", "openReason", "query", "filter", "locale", "autoHighlight"]));
const omittedParts = ["trigger", "contextTrigger", "submenuTrigger", "viewport", "list", "input", "clear", "empty", "nested", "nothingMatches", "transitioning", "activationDirection"];
const handlers = onEmit => onEmit === undefined ? undefined : typeof onEmit === "function" ? event => event._tag === "RequestedQuery" ? undefined : onEmit(event) : {
  ...onEmit,
  RequestedQuery: () => undefined
};
/**
 * A headless context menu. Call it as a `Menu`, with the consumer's `h`, a
 * `key` when it needs one, `props`, `onEmit` and a `view` closure that
 * draws the area with `contextMenu.trigger` and the menu with
 * `contextMenu.positioner` and the parts inside it.
 *
 * **Details**
 *
 * It renders a `Menu` whose `contextTrigger` part is the `trigger`. Every
 * open is `trigger-press`, and `RequestedClose` carries `item-press`,
 * `outside-press`, `escape-key`, `focus-out` or `cancel-open`.
 *
 * Several triggers can open one context menu, such as one per row of a
 * list: give each an `id`, and `RequestedOpen` reports which one as
 * `triggerId`. A right click on another trigger while it's open opens it
 * there. A context menu drawn inside another one's trigger takes the right
 * clicks on its own trigger.
 *
 * @stability experimental
 * @category components
 * @since 0.1.0
 */
export const ContextMenu = (h, options) => Menu(h, {
  ...options,
  onEmit: handlers(options.onEmit),
  view: menu => options.view({
    ...Struct.omit(menu, omittedParts),
    trigger: menu.contextTrigger
  })
});

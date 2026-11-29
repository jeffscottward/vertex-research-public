import * as Component from "@effect/ui/Component";
import * as Schema from "effect/Schema";
import { Orientation } from "../ListNavigation.js";
export const ToolbarShared = /*#__PURE__*/Schema.Struct({
  disabled: Schema.Boolean,
  orientation: Orientation,
  disabledItems: /*#__PURE__*/Schema.Array(Schema.String)
});
// Readers name the toolbar by its key, so they don't bundle `Toolbar`.
export const ToolbarKey = /*#__PURE__*/Component.sharedKey({
  name: "Toolbar",
  schema: ToolbarShared
});

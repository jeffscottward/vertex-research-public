import * as Component from "@effect/ui/Component";
import * as UiSchema from "@effect/ui/UiSchema";
import * as Schema from "effect/Schema";
import { Orientation } from "../ListNavigation.js";
export const triggerAttribute = "data-menubar-trigger";
export const menubarOf = element => element.closest("[role=menubar]");
export const barTriggers = bar => Array.from(bar.querySelectorAll(`[${triggerAttribute}]`)).filter(trigger => menubarOf(trigger) === bar);
export const MenubarMenu = /*#__PURE__*/Schema.Struct({
  open: Schema.Boolean,
  trigger: /*#__PURE__*/Schema.NullOr(Schema.String)
});
export const MenubarShared = /*#__PURE__*/Schema.Struct({
  orientation: Orientation,
  modal: Schema.Boolean,
  disabled: Schema.Boolean,
  rtl: Schema.Boolean,
  hasSubmenuOpen: Schema.Boolean,
  current: /*#__PURE__*/Schema.NullOr(Schema.String),
  tabStop: /*#__PURE__*/Schema.NullOr(Schema.String),
  opening: /*#__PURE__*/Schema.NullOr(Schema.String)
});
export const MenubarMessage = /*#__PURE__*/UiSchema.TaggedEnum({
  ChangedMenus: {
    menus: /*#__PURE__*/Schema.Array(MenubarMenu)
  },
  FoundTriggers: {
    triggers: /*#__PURE__*/Schema.Array(Schema.String),
    rtl: Schema.Boolean
  },
  Navigated: {
    from: /*#__PURE__*/Schema.NullOr(Schema.String),
    key: Schema.String,
    open: Schema.Boolean
  },
  FocusedTrigger: {
    trigger: Schema.String
  }
});
// Menus name the menubar by its key, so a standalone menu doesn't bundle `Menubar`.
export const MenubarKey = /*#__PURE__*/Component.sharedKey({
  name: "Menubar",
  schema: MenubarShared,
  message: MenubarMessage,
  receives: ["Navigated", "FocusedTrigger"],
  reports: MenubarMenu
});

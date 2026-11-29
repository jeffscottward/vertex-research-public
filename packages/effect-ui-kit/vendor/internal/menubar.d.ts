import * as Component from "@effect/ui/Component";
import * as UiSchema from "@effect/ui/UiSchema";
import * as Schema from "effect/Schema";
export declare const triggerAttribute = "data-menubar-trigger";
export declare const menubarOf: (element: Element) => Element | null;
export declare const barTriggers: (bar: Element) => Array<HTMLElement>;
export declare const MenubarMenu: Schema.Struct<{
    readonly open: Schema.Boolean;
    readonly trigger: Schema.NullOr<Schema.String>;
}>;
export type MenubarMenu = typeof MenubarMenu.Type;
export declare const MenubarShared: Schema.Struct<{
    readonly orientation: Schema.Literals<readonly ["horizontal", "vertical"]>;
    readonly modal: Schema.Boolean;
    readonly disabled: Schema.Boolean;
    readonly rtl: Schema.Boolean;
    readonly hasSubmenuOpen: Schema.Boolean;
    readonly current: Schema.NullOr<Schema.String>;
    readonly tabStop: Schema.NullOr<Schema.String>;
    readonly opening: Schema.NullOr<Schema.String>;
}>;
export type MenubarShared = typeof MenubarShared.Type;
export declare const MenubarMessage: UiSchema.TaggedEnum<{
    readonly ChangedMenus: Schema.TaggedStruct<"ChangedMenus", {
        readonly menus: Schema.$Array<Schema.Struct<{
            readonly open: Schema.Boolean;
            readonly trigger: Schema.NullOr<Schema.String>;
        }>>;
    }>;
    readonly FocusedTrigger: Schema.TaggedStruct<"FocusedTrigger", {
        readonly trigger: Schema.String;
    }>;
    readonly FoundTriggers: Schema.TaggedStruct<"FoundTriggers", {
        readonly triggers: Schema.$Array<Schema.String>;
        readonly rtl: Schema.Boolean;
    }>;
    readonly Navigated: Schema.TaggedStruct<"Navigated", {
        readonly from: Schema.NullOr<Schema.String>;
        readonly key: Schema.String;
        readonly open: Schema.Boolean;
    }>;
}>;
export type MenubarMessage = typeof MenubarMessage.Type;
export declare const MenubarKey: Component.SharedKey<"Menubar", {
    readonly orientation: "horizontal" | "vertical";
    readonly modal: boolean;
    readonly disabled: boolean;
    readonly rtl: boolean;
    readonly hasSubmenuOpen: boolean;
    readonly current: string | null;
    readonly tabStop: string | null;
    readonly opening: string | null;
}, {
    readonly _tag: "FocusedTrigger";
    readonly trigger: string;
} | {
    readonly _tag: "Navigated";
    readonly from: string | null;
    readonly key: string;
    readonly open: boolean;
}, {
    readonly open: boolean;
    readonly trigger: string | null;
}>;
//# sourceMappingURL=menubar.d.ts.map
import * as Component from "@effect/ui/Component";
import * as Schema from "effect/Schema";
export declare const ToolbarShared: Schema.Struct<{
    readonly disabled: Schema.Boolean;
    readonly orientation: Schema.Literals<readonly ["horizontal", "vertical"]>;
    readonly disabledItems: Schema.$Array<Schema.String>;
}>;
export declare const ToolbarKey: Component.SharedKey<"Toolbar", {
    readonly disabled: boolean;
    readonly orientation: "horizontal" | "vertical";
    readonly disabledItems: readonly string[];
}, never, never>;
//# sourceMappingURL=toolbar.d.ts.map
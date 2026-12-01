import * as Component from "@effect/ui/Component";
import * as UiSchema from "@effect/ui/UiSchema";
import * as Schema from "effect/Schema";
export declare const CheckboxGroupItem: Schema.Struct<{
    readonly value: Schema.String;
    readonly disabled: Schema.Boolean;
    readonly id: Schema.String;
}>;
export type CheckboxGroupItem = typeof CheckboxGroupItem.Type;
export declare const CheckboxGroupMessage: UiSchema.TaggedEnum<{
    readonly ChangedItems: Schema.TaggedStruct<"ChangedItems", {
        readonly items: Schema.$Array<Schema.Struct<{
            readonly value: Schema.String;
            readonly disabled: Schema.Boolean;
            readonly id: Schema.String;
        }>>;
    }>;
    readonly ToggledItem: Schema.TaggedStruct<"ToggledItem", {
        readonly value: Schema.String;
    }>;
    readonly ToggledParent: Schema.TaggedStruct<"ToggledParent", {}>;
}>;
export declare const CheckboxGroupShared: Schema.Struct<{
    readonly value: Schema.$Array<Schema.String>;
    readonly disabled: Schema.Boolean;
    readonly name: Schema.NullOr<Schema.String>;
    readonly parent: Schema.NullOr<Schema.Struct<{
        readonly checked: Schema.Boolean;
        readonly indeterminate: Schema.Boolean;
        readonly controls: Schema.String;
    }>>;
}>;
export declare const CheckboxGroupReport: Schema.NullOr<Schema.Struct<{
    readonly value: Schema.String;
    readonly disabled: Schema.Boolean;
    readonly id: Schema.String;
}>>;
export declare const CheckboxGroupKey: Component.SharedKey<"CheckboxGroup", {
    readonly value: readonly string[];
    readonly disabled: boolean;
    readonly name: string | null;
    readonly parent: {
        readonly checked: boolean;
        readonly indeterminate: boolean;
        readonly controls: string;
    } | null;
}, {
    readonly _tag: "ToggledItem";
    readonly value: string;
} | {
    readonly _tag: "ToggledParent";
}, {
    readonly value: string;
    readonly disabled: boolean;
    readonly id: string;
} | null>;
//# sourceMappingURL=checkboxGroup.d.ts.map
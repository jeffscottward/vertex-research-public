import * as Component from "@effect/ui/Component";
import * as UiSchema from "@effect/ui/UiSchema";
import * as Schema from "effect/Schema";
export const CheckboxGroupItem = /*#__PURE__*/Schema.Struct({
  value: Schema.String,
  disabled: Schema.Boolean,
  id: Schema.String
});
export const CheckboxGroupMessage = /*#__PURE__*/UiSchema.TaggedEnum({
  ToggledItem: {
    value: Schema.String
  },
  ToggledParent: {},
  ChangedItems: {
    items: /*#__PURE__*/Schema.Array(CheckboxGroupItem)
  }
});
export const CheckboxGroupShared = /*#__PURE__*/Schema.Struct({
  value: /*#__PURE__*/Schema.Array(Schema.String),
  disabled: Schema.Boolean,
  name: /*#__PURE__*/Schema.NullOr(Schema.String),
  parent: /*#__PURE__*/Schema.NullOr(/*#__PURE__*/Schema.Struct({
    checked: Schema.Boolean,
    indeterminate: Schema.Boolean,
    controls: Schema.String
  }))
});
export const CheckboxGroupReport = /*#__PURE__*/Schema.NullOr(CheckboxGroupItem);
// Checkboxes name the group by its key, so a standalone checkbox doesn't bundle `CheckboxGroup`.
export const CheckboxGroupKey = /*#__PURE__*/Component.sharedKey({
  name: "CheckboxGroup",
  schema: CheckboxGroupShared,
  message: CheckboxGroupMessage,
  receives: ["ToggledItem", "ToggledParent"],
  reports: CheckboxGroupReport
});

import * as Html from "@effect/ui/html/Html";
import * as Schema from "effect/Schema";
import { flag, visuallyHidden } from "./attributes.js";
export const valueSchema = value => Schema.NullOr(Schema.Union([value, Schema.Array(value)]));
export const valuesOf = props => props.value == null ? [] : typeof props.value === "string" ? [props.value] : props.value;
export const filledOf = props => props.multiple === true ? valuesOf(props).length > 0 : valuesOf(props).some(value => value !== "");
export const toggled = (values, value) => values.includes(value) ? values.filter(other => other !== value) : [...values, value];
export const autofillMatch = (items, text) => {
  const lower = text.toLowerCase();
  return items.find(item => item.value.toLowerCase() === lower) ?? items.find(item => item.label.toLowerCase() === lower);
};
export const input = () => new Html.VoidElement("input");
export const formInputs = (p, field, messages) => {
  const real = field.name !== undefined || field.required || field.autoComplete !== undefined;
  const main = p.part("input", b => {
    const value = field.multiple ? "" : field.values[0] ?? "";
    return b.attrs({
      name: field.multiple ? undefined : field.name,
      form: field.form,
      value
    }).value(value).disabled(field.disabled).attrs({
      type: real ? "text" : "hidden",
      autocomplete: field.autoComplete,
      required: flag(field.required && !(field.multiple && field.filled)),
      readonly: flag(field.readOnly && real),
      tabindex: real ? "-1" : undefined,
      "aria-hidden": real ? "true" : undefined,
      style: real ? visuallyHidden : undefined
    }).on("focus", messages.focused).on("change", ({
      value
    }) => messages.autofilled(value));
  });
  const each = p.part("input", (b, value) => b.attrs({
    type: "hidden",
    name: field.name,
    form: field.form,
    value
  }).value(value).disabled(field.disabled));
  return [...(field.form !== undefined || real ? [main(input())] : []), ...(field.multiple && field.name !== undefined ? field.values.map(value => each(input().key(value), value)) : [])];
};

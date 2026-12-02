import * as Html from "@effect/ui/html/Html";
import * as UiSchema from "@effect/ui/UiSchema";
import * as Schema from "effect/Schema";
import { defaults, flag } from "./internal/attributes.js";
import { CheckboxGroupKey, CheckboxGroupMessage } from "./internal/checkboxGroup.js";
import { field } from "./internal/field.js";
/**
 * Props for controlling the checkbox state and the value it submits.
 *
 * **Details**
 *
 * - `checked`: whether the checkbox is ticked. The consumer owns it, and
 *   left out it is unticked. Inside a `CheckboxGroup`, a member or the
 *   parent ignores it: the group decides.
 * - `indeterminate`: shows the checkbox as neither ticked nor unticked,
 *   with `aria-checked="mixed"`. It overrides `checked` in the ARIA and
 *   data attributes, but not in the form value. A click still emits the
 *   opposite of `checked`, so clear `indeterminate` when storing it. On a
 *   group's parent it adds to the group's own, for a member that is itself
 *   the parent of a nested group.
 * - `disabled`: sets the native `disabled` attribute, so the checkbox is
 *   skipped by Tab and ignores clicks. A disabled `CheckboxGroup` disables
 *   every checkbox inside it.
 * - `readOnly`: ignores clicks but stays focusable, and sets
 *   `aria-readonly`.
 * - `required`: sets `aria-required` and `data-required`.
 * - `name`, `value` and `uncheckedValue`: the form field. A ticked
 *   checkbox submits `value`, `"on"` by default. An unticked one submits
 *   `uncheckedValue`, or nothing when it is unset. A disabled checkbox, or
 *   one without a `name`, submits nothing. Inside a `CheckboxGroup`, `value`
 *   makes the checkbox a member, and a member without a `name` takes the
 *   group's. An unticked checkbox inside a group submits nothing, even
 *   with `uncheckedValue`.
 * - `parent`: makes the checkbox the parent of the `CheckboxGroup` around
 *   it. It submits nothing.
 * - `id`: the root's `id`. A group parent lists this ID, or a generated
 *   fallback, in `aria-controls`. A member preserves an existing element
 *   ID when this prop is omitted, but the parent cannot read that ID.
 *   For a member drawn on `field.control`, pass the same `id` to `Field`
 *   and `Checkbox` so both the label and parent reference the control.
 *   Outside a group, the root writes `id` only when this prop is set.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export const CheckboxProps = /*#__PURE__*/Schema.Struct({
  checked: /*#__PURE__*/Schema.optional(Schema.Boolean),
  indeterminate: /*#__PURE__*/Schema.optional(Schema.Boolean),
  disabled: /*#__PURE__*/Schema.optional(Schema.Boolean),
  readOnly: /*#__PURE__*/Schema.optional(Schema.Boolean),
  required: /*#__PURE__*/Schema.optional(Schema.Boolean),
  name: /*#__PURE__*/Schema.optional(Schema.String),
  value: /*#__PURE__*/Schema.optional(Schema.String),
  uncheckedValue: /*#__PURE__*/Schema.optional(Schema.String),
  parent: /*#__PURE__*/Schema.optional(Schema.Boolean),
  id: /*#__PURE__*/Schema.optional(Schema.String)
});
/**
 * `Toggled` asks for the value in `checked`. Store that value and pass it
 * back as the `checked` prop to update the checkbox. Inside a
 * `CheckboxGroup`, a member and the parent emit it too, and the group's
 * `Updated` carries the list to store.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export const CheckboxEvents = /*#__PURE__*/UiSchema.TaggedEnum({
  Toggled: {
    checked: Schema.Boolean
  }
});
// A click on the root, which Space on the native button arrives as. Enter
// is its own message so the root can cancel the button's click on Enter.
const CheckboxMessage = /*#__PURE__*/UiSchema.TaggedEnum({
  ClickedRoot: {},
  PressedEnter: {}
});
const isMember = props => props.parent !== true && props.value !== undefined;
const memberId = (props, id) => props.id ?? id("root");
const resolve = (props, group) => {
  const disabled = props.disabled === true || group?.disabled === true;
  const own = {
    indeterminate: props.indeterminate === true,
    disabled,
    readOnly: props.readOnly === true,
    required: props.required === true
  };
  if (props.parent === true && group?.parent != null) {
    const {
      checked,
      controls,
      indeterminate
    } = group.parent;
    return {
      ...own,
      role: "parent",
      checked,
      indeterminate: own.indeterminate || indeterminate,
      controls: controls === "" ? undefined : controls,
      field: {
        checked,
        disabled
      }
    };
  }
  if (group !== undefined && isMember(props)) {
    const checked = group.value.includes(props.value);
    return {
      ...own,
      role: "member",
      value: props.value,
      checked,
      controls: undefined,
      field: {
        checked,
        disabled,
        name: props.name ?? group.name ?? undefined,
        value: props.value
      }
    };
  }
  const checked = props.checked === true;
  return {
    ...own,
    role: undefined,
    checked,
    controls: undefined,
    field: {
      checked,
      disabled,
      name: props.parent === true ? undefined : props.name,
      value: props.value,
      uncheckedValue: group === undefined ? props.uncheckedValue : undefined
    }
  };
};
const interactive = resolved => !resolved.disabled && !resolved.readOnly;
// The state attributes, the same on the root and the indicator so either
// one can be styled on its own. An indeterminate checkbox is neither
// checked nor unchecked.
const state = (builder, resolved) => builder.attrs({
  "data-checked": flag(!resolved.indeterminate && resolved.checked),
  "data-unchecked": flag(!resolved.indeterminate && !resolved.checked),
  "data-indeterminate": flag(resolved.indeterminate),
  "data-disabled": flag(resolved.disabled),
  "data-readonly": flag(resolved.readOnly),
  "data-required": flag(resolved.required)
});
/**
 * A headless checkbox. Call it with the consumer's `h`, the `props`, and a
 * `view` closure that draws the root with `checkbox.root(h.button)`, usually with
 * `checkbox.indicator(h.span)` as a child.
 *
 * **Details**
 *
 * The parts also return `checked`, `indeterminate`, `disabled`, `readOnly`
 * and `required`, resolved to booleans, for markup that depends on them.
 * Inside a `CheckboxGroup` they are what the group decided.
 *
 * `root(button)` and `indicator(span)` each return the builder they were
 * given, so the consumer chains classes, attributes, handlers and children
 * on it. When the checkbox has a form value to submit, `root` appends its
 * hidden input after any children already on the button and before
 * children you chain afterward. A click on a disabled or read-only
 * checkbox emits nothing.
 * A handler the consumer adds to the root runs after the checkbox's own.
 *
 * The checkbox's own attributes win over the ones the consumer set on the
 * builder before the part: `type`, `role`, `disabled`, the ARIA state
 * (`aria-checked`, `aria-disabled`, `aria-readonly`, `aria-required`),
 * the indicator's `aria-hidden="true"`, which keeps a glyph inside it out
 * of the checkbox's name, and the data attributes. That includes the ones
 * a state leaves absent, so a `disabled` on the consumer's button is
 * removed unless the `disabled` prop is set. A part writes them when it is
 * applied, so an attribute the consumer chains after `checkbox.root(...)`
 * or `checkbox.indicator(...)` is the consumer's to answer for. The root
 * writes `id` as the `id` prop says, and the group's parent adds the
 * members' ids to the consumer's `aria-controls`.
 *
 * The checkbox reads the nearest `CheckboxGroup` above it, if there is one.
 *
 * @stability experimental
 * @category components
 * @since 0.1.0
 */
export const Checkbox = /*#__PURE__*/Html.component({
  name: "Checkbox",
  props: CheckboxProps,
  model: Schema.Struct({}),
  message: CheckboxMessage,
  events: CheckboxEvents,
  reads: {
    group: {
      owner: CheckboxGroupKey,
      optional: true,
      report: (_model, props, id) => isMember(props) ? {
        value: props.value,
        disabled: props.disabled === true,
        id: memberId(props, id)
      } : null
    }
  }
}).make({
  init: () => ({}),
  update: {
    ClickedRoot: $ => {
      const resolved = resolve($.props, $.reads.group);
      if (!interactive(resolved)) return $.model;
      const toggled = $.emit(CheckboxEvents.Toggled({
        checked: !resolved.checked
      }));
      switch (resolved.role) {
        case "member":
          return toggled.send(CheckboxGroupKey, CheckboxGroupMessage.ToggledItem({
            value: resolved.value
          }));
        case "parent":
          return toggled.send(CheckboxGroupKey, CheckboxGroupMessage.ToggledParent());
        default:
          return toggled;
      }
    },
    // Enter means nothing to a checkbox: the message only cancels it.
    PressedEnter: $ => $.model
  },
  parts: p => {
    const resolved = resolve(p.props, p.reads.group);
    const hidden = field(resolved.field);
    return {
      checked: resolved.checked,
      indeterminate: resolved.indeterminate,
      disabled: resolved.disabled,
      readOnly: resolved.readOnly,
      required: resolved.required,
      root: p.part("button", b => state(p.props.id !== undefined ? b.attr("id", p.props.id) : resolved.role === "member"
      // Preserve IDs assigned at build time, including field.control's.
      ? b.forward(node => defaults(node, {
        id: memberId(p.props, p.id)
      })) : b, resolved).attrs({
        // Inside a form a button submits by default.
        type: "button",
        role: "checkbox",
        "aria-checked": resolved.indeterminate ? "mixed" : String(resolved.checked),
        "aria-readonly": resolved.readOnly ? "true" : undefined,
        "aria-required": resolved.required ? "true" : undefined,
        // Never set: the native `disabled` reports it. Removed, so the
        // consumer's can't report a state the props don't have.
        "aria-disabled": undefined,
        "data-parent": flag(p.props.parent),
        "aria-controls": resolved.controls
      }).disabled(resolved.disabled).on("click", CheckboxMessage.ClickedRoot()).on("keydown", ({
        key
      }) => key === "Enter" ? CheckboxMessage.PressedEnter() : undefined,
      // Cancels Enter's click on the button, and leaves every other key alone.
      {
        preventDefault: true
      })
      // The form field goes after the children already on the button, and
      // before the ones the consumer chains afterward.
      .children(hidden)),
      indicator: p.part("span", b => state(b, resolved).attr("aria-hidden", "true"))
    };
  }
});

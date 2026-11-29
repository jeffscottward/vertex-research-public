import * as Html from "@effect/ui/html/Html";
import * as Subscription from "@effect/ui/Subscription";
import * as UiSchema from "@effect/ui/UiSchema";
import * as View from "@effect/ui/View";
import * as DateTime from "effect/DateTime";
import * as Equal from "effect/Equal";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { defaults, flag, textInputDefaults } from "./internal/attributes.js";
import { CalendarDate, CalendarLocale, dateKey, formatterOf, normalizeOptional } from "./internal/calendar.js";
import { input as hiddenInput } from "./internal/formInputs.js";
import { cached, formatControls, toAsciiDigits } from "./internal/number.js";
/**
 * Props for a `DateField`.
 *
 * **Details**
 *
 * - `value`: the date, any `DateTime`, or `null` for an empty field.
 * - `locale`: the locale used to format, parse and derive `pattern`; the
 *   runtime's default when left out.
 * - `name`: the form field name for the hidden input carrying the ISO date.
 * - `form`: the id of the form that submits it, when the field is not inside
 *   one.
 * - `disabled`: disables both inputs and commits nothing.
 * - `readOnly`: keeps the input focusable and selectable but commits nothing.
 * - `required`: sets the native `required` attribute.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export const DateFieldProps = /*#__PURE__*/Schema.Struct({
  value: /*#__PURE__*/Schema.NullOr(CalendarDate),
  locale: /*#__PURE__*/Schema.optional(CalendarLocale),
  name: /*#__PURE__*/Schema.optional(Schema.String),
  form: /*#__PURE__*/Schema.optional(Schema.String),
  disabled: /*#__PURE__*/Schema.optional(Schema.Boolean),
  readOnly: /*#__PURE__*/Schema.optional(Schema.Boolean),
  required: /*#__PURE__*/Schema.optional(Schema.Boolean)
});
/**
 * What a `DateField` emits.
 *
 * **Details**
 *
 * - `Committed`: asks for `value` to be `date`, a `DateTime.Utc` at midnight
 *   UTC, or `null` when the field was cleared.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export const DateFieldEvents = /*#__PURE__*/UiSchema.TaggedEnum({
  Committed: {
    date: /*#__PURE__*/Schema.NullOr(Schema.DateTimeUtc)
  }
});
const DateFieldModel = /*#__PURE__*/Schema.Struct({
  draft: /*#__PURE__*/Schema.NullOr(Schema.String)
});
const DateFieldMessage = /*#__PURE__*/UiSchema.TaggedEnum({
  UpdatedInput: {
    value: Schema.String
  },
  BlurredInput: {
    disabled: Schema.Boolean
  },
  PressedEnter: {}
});
const isoDate = /^(\d{4})-(\d{2})-(\d{2})$/;
const numericDate = /^(\d{1,4})\s*([/.-])\s*(\d{1,4})\s*\2\s*(\d{1,4})(\.)?$/;
const sampleDate = /*#__PURE__*/new Date(/*#__PURE__*/Date.UTC(2026, 10, 26));
const patternOf = {
  year: "yyyy",
  month: "mm",
  day: "dd"
};
const locales = /*#__PURE__*/new Map();
const localeOf = locale => cached(locales, locale, () => {
  const formatter = formatterOf(locale, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  });
  const order = [];
  let pattern = "";
  let suffix = "";
  for (const {
    type,
    value
  } of formatter.formatToParts(sampleDate)) {
    if (type === "year" || type === "month" || type === "day") {
      order.push(type);
      pattern += patternOf[type];
      suffix = "";
    } else if (type === "literal") {
      const literal = value.replace(formatControls, "");
      pattern += literal;
      suffix += literal;
    }
  }
  // `year: "numeric"` prints year 7 as "7" and year 0 as "1".
  const year = new Intl.NumberFormat(locale, {
    numberingSystem: formatter.resolvedOptions().numberingSystem,
    minimumIntegerDigits: 4,
    useGrouping: false
  });
  // A `yyyy-dd-mm` date would read as ISO, so show it with "/".
  const slashes = order.join() !== "year,month,day" && isoDate.test(formatter.format(sampleDate).replace(formatControls, ""));
  return {
    formatter,
    year,
    order,
    pattern: slashes ? pattern.replaceAll("-", "/") : pattern,
    suffix: suffix.trim(),
    slashes
  };
});
const formatDate = (value, locale) => {
  if (value === null) return "";
  const {
    formatter,
    slashes,
    year
  } = localeOf(locale);
  return formatter.formatToParts(DateTime.toDateUtc(value)).map(part => part.type === "year" ? year.format(DateTime.getPartUtc(value, "year")) : slashes && part.type === "literal" ? part.value.replaceAll("-", "/") : part.value).join("");
};
// `DateTime.make` rolls an out-of-range day or month over, so a date whose
// parts change doesn't exist.
const makeDate = (year, month, day) => {
  const date = DateTime.make({
    year,
    month,
    day
  });
  if (Option.isNone(date)) return null;
  const parts = DateTime.toPartsUtc(date.value);
  return parts.year === year && parts.month === month && parts.day === day ? date.value : null;
};
const parseLocaleDate = (text, locale) => {
  const {
    order,
    suffix
  } = localeOf(locale);
  const match = numericDate.exec(suffix !== "" && text.endsWith(suffix) ? text.slice(0, -suffix.length).trimEnd() : text);
  if (match === null || match[5] !== undefined && match[2] !== ".") {
    return null;
  }
  const tokens = [match[1], match[3], match[4]];
  const by = {};
  order.forEach((part, i) => {
    by[part] = tokens[i];
  });
  return by.year.length !== 4 || by.month.length > 2 || by.day.length > 2 ? null : makeDate(Number(by.year), Number(by.month), Number(by.day));
};
const parseDate = (text, locale) => {
  const iso = isoDate.exec(text);
  const date = iso === null ? null : makeDate(Number(iso[1]), Number(iso[2]), Number(iso[3]));
  return date ?? parseLocaleDate(text, locale);
};
const isLocked = props => props.disabled === true || props.readOnly === true;
const idle = {
  draft: null
};
const commit = ($, keepOnInvalid) => {
  if ($.model.draft === null) return $.model;
  const locale = $.props.locale;
  const text = toAsciiDigits($.model.draft.replace(formatControls, ""), locale).trim();
  const date = text === "" ? null : parseDate(text, locale);
  if (date === null && text !== "") return keepOnInvalid ? $.model : idle;
  return Equal.equals(date, normalizeOptional($.props.value)) ? idle : $.set(idle).emit(DateFieldEvents.Committed({
    date
  }));
};
// A browser may not fire blur when a focused input is disabled, so drop the
// draft here.
const lostFocus = /*#__PURE__*/Subscription.make("lostFocus", /*#__PURE__*/Stream.make(/*#__PURE__*/DateFieldMessage.BlurredInput({
  disabled: true
})));
/**
 * A headless date field. Call it with the consumer's `h`, the `props`, and a
 * `view` closure that draws the input with `dateField.input(h.input)`.
 *
 * **Details**
 *
 * The field's own attributes win over the ones the consumer set on the builder
 * before the part, including the ones a state leaves absent:
 *
 * - `input`: `type`, `name` (removed from the visible input so the hidden
 *   input submits the ISO date), `form`, `required`, `readonly`, `disabled`,
 *   `aria-disabled` (removed), `data-disabled`, `data-readonly`,
 *   `data-required` and `value`.
 *
 * `autocomplete`, `autocorrect` and `spellcheck` are written only when the
 * builder has none. `aria-invalid` and `id` are never written, so `Field`
 * keeps full ownership of them.
 *
 * The input handles `input`, `blur` and `keydown` on a layer of its
 * own, so the consumer's handlers for them, and a `Field`'s, still run.
 *
 * History restore saves nothing of it: after Back, forward or a reload it
 * starts from `init`.
 *
 * @stability experimental
 * @category components
 * @since 0.1.0
 */
export const DateField = /*#__PURE__*/Html.component({
  name: "DateField",
  props: DateFieldProps,
  model: DateFieldModel,
  message: DateFieldMessage,
  events: DateFieldEvents,
  restore: false
}).make({
  init: () => idle,
  update: {
    UpdatedInput: ($, {
      value
    }) => isLocked($.props) ? $.model : {
      draft: value
    },
    BlurredInput: ($, {
      disabled
    }) => disabled || isLocked($.props) ? idle : commit($, false),
    PressedEnter: $ => isLocked($.props) ? $.model : commit($, true)
  },
  subscriptions: ({
    model,
    props
  }) => [model.draft !== null && props.disabled === true && lostFocus],
  parts: (p, model) => {
    const props = p.props;
    const disabled = props.disabled === true;
    const readOnly = props.readOnly === true;
    const required = props.required === true;
    const locked = disabled || readOnly;
    const value = normalizeOptional(props.value);
    const {
      pattern
    } = localeOf(props.locale);
    const inputValue = model.draft !== null && !disabled ? model.draft : formatDate(value, props.locale);
    const isoValue = value === null ? "" : dateKey(value);
    const hidden = props.name === undefined ? undefined : View.toNode(hiddenInput().attrs({
      type: "hidden",
      name: props.name,
      form: props.form,
      value: isoValue
    }).value(isoValue).disabled(disabled));
    return {
      value,
      inputValue,
      pattern,
      disabled,
      readOnly,
      required,
      input: p.part("input", b => b.attrs({
        type: "text",
        name: undefined,
        form: props.form,
        required: flag(required),
        readonly: flag(readOnly),
        "aria-disabled": undefined,
        "data-disabled": flag(disabled),
        "data-readonly": flag(readOnly),
        "data-required": flag(required)
      }).disabled(disabled).value(inputValue).on("input", ({
        value
      }) => DateFieldMessage.UpdatedInput({
        value
      })).on("blur", payload => DateFieldMessage.BlurredInput({
        disabled: payload.disabled === true
      })).on("keydown", ({
        alt,
        composing,
        ctrl,
        key,
        meta,
        shift
      }) => !locked && !composing && !alt && !ctrl && !meta && !shift && key === "Enter" ? DateFieldMessage.PressedEnter() : undefined).forward(node => {
        return new Html.Element("span").attr("style", "display:contents").children(defaults(node, textInputDefaults), hidden);
      }))
    };
  }
});

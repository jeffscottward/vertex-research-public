import * as Html from "@effect/ui/html/Html";
import * as Mount from "@effect/ui/Mount";
import * as UiSchema from "@effect/ui/UiSchema";
import * as View from "@effect/ui/View";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Struct from "effect/Struct";
import { Calendar } from "./Calendar.js";
import { DateField, DateFieldProps } from "./DateField.js";
import { attrSelector, fallbackLabel, flag, ownStyle } from "./internal/attributes.js";
import { CalendarDate, CalendarGridPropsFields, inWindow, isOutOfRange, monthCount, normalizeOptional, startOfMonth } from "./internal/calendar.js";
import { isElement } from "./internal/dom.js";
import { trackComposing } from "./internal/interaction.js";
import { listenOutside } from "./internal/outside.js";
import { layered, raiseAbove } from "./internal/topLayer.js";
import { frameOf } from "./internal/transition.js";
import * as Positioning from "./Positioning.js";
/**
 * Props for a `DatePicker`.
 *
 * **Details**
 *
 * - `value`: the date, any `DateTime`, or `null` for none.
 * - `open`: whether the popup shows. Required: the consumer owns it.
 * - `month`, `months`, `today`, `min`, `max`, `firstDayOfWeek`: as
 *   `Calendar` takes them. A typed date outside `min` or `max` emits
 *   nothing, and the input reverts to `value`.
 * - `locale`: the locale of both the input and the calendar.
 * - `name`, `form`, `required`: as `DateField` takes them.
 * - `disabled`: disables the input, the trigger and the calendar, and
 *   suppresses every request.
 * - `readOnly`: the popup still opens and the calendar can be browsed, but
 *   neither typing nor a day press asks for a date.
 * - `side`, `align` and the other positioning options: as `Positioning`
 *   describes them. `side` is `"bottom"` and `align` `"start"` by default.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export const DatePickerProps = /*#__PURE__*/Schema.Struct({
  value: /*#__PURE__*/Schema.NullOr(CalendarDate),
  open: Schema.Boolean,
  ...CalendarGridPropsFields,
  ... /*#__PURE__*/Struct.pick(DateFieldProps.fields, ["name", "form", "required"]),
  ...Positioning.PositionerFields
});
/**
 * Why a `DatePicker` asks to open or close its popup.
 *
 * **Details**
 *
 * - `"trigger-press"`: a press, or Enter or Space, on the trigger
 * - `"escape-key"`: Escape in the popup, the input or the trigger
 * - `"outside-press"`: a press outside the input, the trigger and the popup
 * - `"focus-out"`: focus left the input, the trigger and the popup
 * - `"day-press"`: a day was picked
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export const DatePickerChangeReason = /*#__PURE__*/Schema.Literals(["trigger-press", "escape-key", "outside-press", "focus-out", "day-press"]);
/**
 * What a `DatePicker` emits.
 *
 * **Details**
 *
 * - `Picked`: requests a new `value` after a typed commit or day press
 *   within `min` and `max`. Carries `date: null` when the input is cleared.
 * - `RequestedOpen` and `RequestedClose`: ask for `open` to change, with
 *   the reason. A day press emits `Picked`, then `RequestedClose`.
 * - `RequestedMonth`: asks for the calendar to show `month`, the first of
 *   that month. Emitted from the calendar's own navigation, and after a
 *   `Picked` whose date is outside the shown months, so the popup opens on
 *   it as the first month.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export const DatePickerEvents = /*#__PURE__*/UiSchema.TaggedEnum({
  Picked: {
    date: /*#__PURE__*/Schema.NullOr(Schema.DateTimeUtc)
  },
  RequestedOpen: {
    reason: DatePickerChangeReason
  },
  RequestedClose: {
    reason: DatePickerChangeReason
  },
  RequestedMonth: {
    month: Schema.DateTimeUtc
  }
});
const DatePickerModel = /*#__PURE__*/Schema.Struct({
  placement: /*#__PURE__*/Schema.NullOr(Positioning.Placement)
});
const DismissReason = /*#__PURE__*/Schema.Literals(["escape-key", "outside-press", "focus-out"]);
const DatePickerMessage = /*#__PURE__*/UiSchema.TaggedEnum({
  CommittedDateField: {
    date: /*#__PURE__*/Schema.NullOr(Schema.DateTimeUtc)
  },
  PickedCalendar: {
    date: Schema.DateTimeUtc
  },
  RequestedCalendarMonth: {
    month: Schema.DateTimeUtc
  },
  ClickedTrigger: {},
  Dismissed: {
    reason: DismissReason
  },
  ChangedPlacement: {
    placement: Positioning.Placement
  }
});
const pick = ($, date) => {
  const picked = $.emit(DatePickerEvents.Picked({
    date
  }));
  return date === null || inWindow({
    monthStart: startOfMonth($.props.month),
    months: monthCount($.props.months)
  }, date) ? picked : picked.emit(DatePickerEvents.RequestedMonth({
    month: startOfMonth(date)
  }));
};
const TrackDatePicker = /*#__PURE__*/Mount.makeStream("TrackDatePicker", {
  args: /*#__PURE__*/Schema.Struct({
    position: Positioning.TrackPositionArgs,
    input: Schema.String,
    trigger: Schema.String
  })
}, (node, args, changes) => Stream.merge(Stream.callback(queue => Effect.acquireRelease(Effect.sync(() => {
  const document = node.ownerDocument;
  const controller = new AbortController();
  const anchors = args.input + "," + args.trigger;
  const dismiss = reason => Queue.offerUnsafe(queue, DatePickerMessage.Dismissed({
    reason
  }));
  const inside = target => node.contains(target) || isElement(target) && target.closest(anchors) !== null;
  const composing = trackComposing(document, controller.signal);
  raiseAbove(node);
  listenOutside(node, controller.signal, {
    open: () => true,
    inside,
    pressed: () => dismiss("outside-press"),
    focused: () => dismiss("focus-out")
  });
  // Capture Escape before day handlers or an enclosing Dialog.
  document.addEventListener("keydown", event => {
    const target = event.target;
    if (event.key !== "Escape" || event.defaultPrevented || composing(event) || target === null || !inside(target)) return;
    event.preventDefault();
    dismiss("escape-key");
  }, {
    capture: true,
    signal: controller.signal
  });
  frameOf(document.defaultView)(() => {
    if (controller.signal.aborted) return;
    node.querySelector("[role=\"grid\"] [tabindex=\"0\"]")?.focus();
  });
  return controller;
}),
// Restore focus before the browser blurs the hidden day and touches the Field.
controller => Effect.sync(() => {
  controller.abort();
  const document = node.ownerDocument;
  const focused = document.activeElement;
  if (focused !== null && node.contains(focused)) {
    document.querySelector(args.trigger)?.focus({
      preventScroll: true
    });
  }
}))), Positioning.trackPosition(node, args.position, Stream.map(changes, next => next.position)).pipe(Stream.map(placement => DatePickerMessage.ChangedPlacement({
  placement
})))));
/**
 * A headless date picker. Supply `h`, `props`, `onEmit` and a `view` that
 * renders the input, trigger and positioner, with the popup and calendar
 * inside the positioner.
 *
 * **Details**
 *
 * Each part's attributes win over the ones the consumer set on the builder
 * before the part, including the ones a state leaves absent:
 *
 * - `input`: what `DateField`'s input writes
 * - `trigger`: `type="button"`, `aria-haspopup="dialog"`, `aria-expanded`,
 *   `aria-controls` while open, `disabled`, `aria-disabled` (removed) and
 *   its data attributes, plus a fallback `aria-label` when the button has no
 *   accessible name
 * - `positioner`: `role="presentation"`, the popover and its data
 *   attributes, and its placement in its inline style
 * - `popup`: `id`, `role="dialog"` and its data attributes
 * - the calendar's parts: what `Calendar` writes
 *
 * Internal placement state is not restored from history.
 *
 * @stability experimental
 * @category components
 * @since 0.1.0
 */
export const DatePicker = /*#__PURE__*/Html.component({
  name: "DatePicker",
  props: DatePickerProps,
  model: DatePickerModel,
  message: DatePickerMessage,
  events: DatePickerEvents,
  restore: false
}).make({
  init: () => ({
    placement: null
  }),
  update: {
    CommittedDateField: ($, {
      date
    }) => date !== null && isOutOfRange(date, normalizeOptional($.props.min), normalizeOptional($.props.max)) ? $.model : pick($, date),
    PickedCalendar: ($, {
      date
    }) => pick($, date).emit(DatePickerEvents.RequestedClose({
      reason: "day-press"
    })),
    RequestedCalendarMonth: ($, {
      month
    }) => $.emit(DatePickerEvents.RequestedMonth({
      month
    })),
    ClickedTrigger: $ => $.props.disabled === true ? $.model : $.props.open ? $.emit(DatePickerEvents.RequestedClose({
      reason: "trigger-press"
    })) : $.emit(DatePickerEvents.RequestedOpen({
      reason: "trigger-press"
    })),
    Dismissed: ($, {
      reason
    }) => $.props.open && $.props.disabled !== true ? $.emit(DatePickerEvents.RequestedClose({
      reason
    })) : $.model,
    ChangedPlacement: ($, {
      placement
    }) => $.evolve({
      placement
    })
  },
  parts: (p, model) => {
    const props = p.props;
    const open = props.open;
    const disabled = props.disabled === true;
    const readOnly = props.readOnly === true;
    const pickerId = p.id("picker");
    const popupId = p.id("popup");
    const inputSelector = attrSelector("data-date-picker-input", pickerId);
    const triggerSelector = attrSelector("data-date-picker-trigger", pickerId);
    const tracked = Positioning.trackArgs({
      ...props,
      align: props.align ?? "start"
    }, {
      side: "bottom",
      anchorSelector: inputSelector
    });
    const side = model.placement?.side ?? tracked.options.side;
    const align = model.placement?.align ?? tracked.options.align;
    const placed = builder => builder.attrs({
      "data-open": flag(open),
      "data-closed": flag(!open),
      "data-side": side,
      "data-align": align
    });
    const trigger = p.part("button", b => b.attrs({
      type: "button",
      "aria-haspopup": "dialog",
      "aria-expanded": String(open),
      "aria-controls": open ? popupId : undefined,
      "aria-disabled": undefined,
      "data-popup-open": flag(open),
      "data-disabled": flag(disabled),
      "data-readonly": flag(readOnly),
      "data-date-picker-trigger": pickerId
    }).disabled(disabled).on("click", DatePickerMessage.ClickedTrigger()).forward(fallbackLabel("Choose date")));
    const positionerStyle = Positioning.positionerStyle(tracked.positionMethod);
    const positioner = p.part("div", b => {
      const layer = layered(placed(b).attr("role", "presentation").forward(ownStyle(positionerStyle)), tracked.topLayer !== false, open);
      return open ? layer.onMount(TrackDatePicker({
        position: tracked,
        input: inputSelector,
        trigger: triggerSelector
      })) : layer;
    });
    const popup = p.part("div", b => placed(b).attrs({
      id: popupId,
      role: "dialog"
    }));
    const inputPart = p.part("input", b => b.attr("data-date-picker-input", pickerId));
    return p.child(DateField, {
      props: {
        value: props.value,
        locale: props.locale,
        name: props.name,
        form: props.form,
        disabled: props.disabled,
        readOnly: props.readOnly,
        required: props.required
      },
      onEmit: {
        Committed: ({
          date
        }) => DatePickerMessage.CommittedDateField({
          date
        })
      },
      parts: dateField => p.child(Calendar, {
        props: {
          value: props.value,
          month: props.month,
          months: props.months,
          today: props.today,
          min: props.min,
          max: props.max,
          firstDayOfWeek: props.firstDayOfWeek,
          locale: props.locale,
          disabled: props.disabled,
          readOnly: props.readOnly
        },
        onEmit: {
          Picked: ({
            date
          }) => DatePickerMessage.PickedCalendar({
            date
          }),
          RequestedMonth: ({
            month
          }) => DatePickerMessage.RequestedCalendarMonth({
            month
          })
        },
        parts: calendar => ({
          ...dateField,
          ...calendar,
          open,
          side,
          align,
          input: View.wrapPart(inputPart, element => dateField.input(inputPart(element))),
          trigger,
          positioner,
          popup
        })
      })
    });
  }
});

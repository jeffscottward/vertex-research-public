import * as Html from "@effect/ui/html/Html";
import * as Mount from "@effect/ui/Mount";
import * as UiSchema from "@effect/ui/UiSchema";
import * as UiStruct from "@effect/ui/UiStruct";
import * as View from "@effect/ui/View";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { DirectionProvider } from "./DirectionProvider.js";
import { flag, ownStyle, withStyle } from "./internal/attributes.js";
import { rightToLeft, watchDirectionWhile } from "./internal/direction.js";
import { focusVisible, followPointer } from "./internal/dom.js";
import { clamp, cssPercent } from "./internal/range.js";
// One number, or one per thumb.
const Value = /*#__PURE__*/Schema.Union([Schema.Number, /*#__PURE__*/Schema.Array(Schema.Number)]);
/**
 * Props for the slider's value, its range and how its thumbs move.
 *
 * **Details**
 *
 * - `value`: one number for one thumb, or an array with one number per
 *   thumb. The slider sorts the values and keeps them within `min` and
 *   `max`.
 * - `min` and `max`: `0` and `100` by default.
 * - `step`: `1` by default. A drag lands on a multiple of it from `min`.
 * - `largeStep`: what Shift with an arrow, PageUp and PageDown move by,
 *   `10` by default.
 * - `minStepsBetweenValues`: how many steps apart two thumbs stay, `0` by
 *   default. Part of a step counts as a whole one.
 * - `orientation`: `"horizontal"` by default.
 * - `thumbCollisionBehavior`: what a thumb dragged into another does.
 *   `"push"`, the default, pushes it along; `"swap"` passes it, and the
 *   drag goes on with the other thumb; `"none"` stops at it.
 * - `disabled`: disables every input, and the slider emits nothing.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export const SliderProps = /*#__PURE__*/Schema.Struct({
  value: Value,
  min: /*#__PURE__*/Schema.optional(Schema.Number),
  max: /*#__PURE__*/Schema.optional(Schema.Number),
  step: /*#__PURE__*/Schema.optional(Schema.Number),
  largeStep: /*#__PURE__*/Schema.optional(Schema.Number),
  minStepsBetweenValues: /*#__PURE__*/Schema.optional(Schema.Number),
  orientation: /*#__PURE__*/Schema.optional(/*#__PURE__*/Schema.Literals(["horizontal", "vertical"])),
  thumbCollisionBehavior: /*#__PURE__*/Schema.optional(/*#__PURE__*/Schema.Literals(["push", "swap", "none"])),
  disabled: /*#__PURE__*/Schema.optional(Schema.Boolean)
});
/**
 * What a slider emits. `Moved` asks for each value the user moves to, and
 * `Committed` reports the value once a drag or a key press is done. `value` is
 * a number when the `value` prop is, and an array otherwise.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export const SliderEvents = /*#__PURE__*/UiSchema.TaggedEnum({
  Moved: {
    value: Value
  },
  Committed: {
    value: Value
  }
});
// The pointer facts come from the control's mount, the rest from a thumb's
// range input.
const SliderMessage = /*#__PURE__*/UiSchema.TaggedEnum({
  PressedPointer: {
    index: Schema.Number,
    fraction: Schema.Number,
    onThumb: Schema.Boolean
  },
  MovedPointer: {
    fraction: Schema.Number
  },
  ReleasedPointer: {},
  PressedKey: {
    index: Schema.Number,
    key: Schema.String,
    shift: Schema.Boolean
  },
  UpdatedThumb: {
    index: Schema.Number,
    value: Schema.String
  },
  FocusedThumb: {
    index: Schema.Number
  },
  BlurredThumb: {
    index: Schema.Number
  },
  FoundDirection: {
    rtl: Schema.Boolean
  }
});
// `active`: the thumb whose input has focus, or -1. `pressed`: the thumb
// the pointer is dragging, or -1. `pressedValues`: the values when the press
// began, which a swap restores. `moved`: the last value the press reported,
// which its release commits. `rtl`: the control's CSS `direction` is
// right-to-left.
const SliderModel = /*#__PURE__*/Schema.Struct({
  active: Schema.Number,
  pressed: Schema.Number,
  pressedValues: /*#__PURE__*/Schema.Array(Schema.Number),
  moved: /*#__PURE__*/Schema.NullOr(Value),
  rtl: Schema.Boolean
});
// -- the value arithmetic ----------------------------------------------------
const decimals = value => {
  if (value === 0 || !Number.isFinite(value)) return 0;
  // A small number prints as `1e-8`.
  if (Math.abs(value) < 1) {
    const [mantissa, exponent] = value.toExponential().split("e-");
    return (mantissa.split(".")[1]?.length ?? 0) + Number(exponent ?? 0);
  }
  return value.toString().split(".")[1]?.length ?? 0;
};
// The nearest value a step from `min` lands on, without floating-point dust.
const roundToStep = (value, step, min) => Number((Math.round((value - min) / step) * step + min).toFixed(Math.max(decimals(step), decimals(min))));
// The step nearest `value`, between min and the top of the grid.
const snap = (value, step, min, top) => clamp(roundToStep(value, step, min), min, top);
// A sum or difference of values without floating-point dust, as `0.3 - 0.1`
// gives `0.19999999999999998`.
const exact = value => Number(value.toFixed(12));
const sameValues = (a, b) => a.length === b.length && a.every((value, i) => value === b[i]);
const settingsOf = (props, rtl) => {
  const min = props.min ?? 0;
  const max = props.max ?? 100;
  const step = props.step ?? 1;
  const array = typeof props.value !== "number";
  const raw = typeof props.value === "number" ? [props.value] : props.value;
  const top = max <= min ? min : roundToStep(min + Math.floor(exact((max - min) / step)) * step, step, min);
  return {
    min,
    max,
    top,
    step,
    largeStep: props.largeStep ?? 10,
    // Whole steps, so a thumb the gap from another stays on the grid.
    gap: exact(step * Math.max(0, Math.ceil(exact(props.minStepsBetweenValues ?? 0)))),
    vertical: props.orientation === "vertical",
    reversed: rtl && props.orientation !== "vertical",
    collision: props.thumbCollisionBehavior ?? "push",
    array,
    // At the step the native input shows, so the input, its ARIA value
    // and what a key starts from agree.
    values: raw.map(value => snap(value, step, min, top)).sort((a, b) => a - b),
    disabled: props.disabled === true
  };
};
// Every pair of neighbours at least `gap` apart.
const keepsGap = (s, values) => values.every((value, i) => i === 0 || exact(value - values[i - 1]) >= s.gap);
// Where a value sits between min and max, in percent.
const percentOf = (s, value) => s.max === s.min ? 0 : (value - s.min) / (s.max - s.min) * 100;
// Where a value sits from the left, or from the bottom when vertical.
const positionOf = (s, value) => s.reversed ? 100 - percentOf(s, value) : percentOf(s, value);
// The values with the thumb at `index` moved to `next`, pushing the
// thumbs it meets along and keeping them `gap` apart. A thumb pushed back
// past where it started, in `initial`, stops there.
const pushed = (s, values, index, next, initial = values) => {
  const out = values.slice();
  const last = out.length - 1;
  out[index] = clamp(next, s.min + index * s.gap, s.top - (last - index) * s.gap);
  for (let i = index + 1; i <= last; i++) {
    const low = out[i - 1] + s.gap;
    const high = s.top - (last - i) * s.gap;
    let candidate = Math.max(out[i], low);
    if (initial[i] < candidate) candidate = Math.max(initial[i], low);
    out[i] = clamp(candidate, low, high);
  }
  for (let i = index - 1; i >= 0; i--) {
    const high = out[i + 1] - s.gap;
    const low = s.min + i * s.gap;
    let candidate = Math.min(out[i], high);
    if (initial[i] > candidate) candidate = Math.min(initial[i], high);
    out[i] = clamp(candidate, low, high);
  }
  return out.map(value => exact(value));
};
// The values once the pointer puts the dragged thumb at `next`, by the
// collision rule, and the thumb dragged from then on: another one after a
// swap.
const collide = (s, initial, index, next) => {
  const values = s.values;
  if (s.collision === "push") {
    return {
      values: pushed(s, values, index, next),
      index
    };
  }
  const candidate = values.slice();
  const previous = values[index - 1];
  const following = values[index + 1];
  const kept = exact(clamp(next, previous === undefined ? s.min : previous + s.gap, following === undefined ? s.top : following - s.gap));
  candidate[index] = kept;
  if (s.collision === "none") return {
    values: candidate,
    index
  };
  const epsilon = 1e-7;
  const forward = next > values[index] && following !== undefined && next >= following - epsilon;
  const backward = next < values[index] && previous !== undefined && next <= previous + epsilon;
  if (!forward && !backward) return {
    values: candidate,
    index
  };
  // The dragged thumb takes its neighbour's place, and the neighbour goes
  // back to where the dragged one stopped.
  const target = forward ? index + 1 : index - 1;
  const baseline = candidate.map((value, i) => i === index ? kept : initial[i] ?? value);
  const adjusted = pushed(s, candidate, target, forward ? Math.max(next, candidate[target]) : Math.min(next, candidate[target]), baseline);
  const neighbour = forward ? target - 1 : target + 1;
  const before = adjusted[neighbour - 1];
  const after = adjusted[neighbour + 1];
  const low = Math.max(before === undefined ? s.min : before + s.gap, s.min + neighbour * s.gap);
  const high = Math.min(after === undefined ? s.top : after - s.gap, s.top - (adjusted.length - 1 - neighbour) * s.gap);
  adjusted[neighbour] = exact(clamp(kept, low, high));
  return {
    values: adjusted,
    index: target
  };
};
// The value at a point along the control, from 0 at the left or the bottom
// to 1 at the right or the top.
const valueAt = (s, fraction) => snap(s.min + (s.reversed ? 1 - fraction : fraction) * (s.max - s.min), s.step, s.min, s.top);
// The values with one thumb's input set to `next`, kept `gap` from its
// neighbours and within the range. A thumb with no such place stays.
const withThumb = (s, index, next) => {
  const previous = s.values[index - 1];
  const following = s.values[index + 1];
  const low = previous === undefined ? s.min : exact(previous + s.gap);
  const high = following === undefined ? s.top : exact(following - s.gap);
  if (low > high) return s.values;
  const values = s.values.slice();
  values[index] = clamp(next, low, high);
  return values;
};
const valueOf = (s, values) => s.array ? values : values[0];
// The value to report for `values`, or nothing when they break the gap or
// change nothing.
const changed = (s, values) => keepsGap(s, values) && !sameValues(values, s.values) ? valueOf(s, values) : undefined;
// -- update ------------------------------------------------------------------
// A key or the input set a thumb: report the new value and commit it at once.
const setThumb = ($, s, index, next) => {
  if (s.disabled || index < 0 || index >= s.values.length || Number.isNaN(next)) return $.model;
  const value = changed(s, withThumb(s, index, next));
  return value === undefined ? $.model : $.emit(SliderEvents.Moved({
    value
  }), SliderEvents.Committed({
    value
  }));
};
const sliderKeys = /*#__PURE__*/new Set(["ArrowUp", "ArrowRight", "ArrowDown", "ArrowLeft", "PageUp", "PageDown", "Home", "End"]);
// Keys with Alt, Ctrl or Meta are the browser's, such as Alt with an arrow
// going back.
const handles = (key, alt, ctrl, meta) => !alt && !ctrl && !meta && sliderKeys.has(key);
// Where an arrow, Page or Home and End key puts a thumb.
const keyed = (s, index, key, shift) => {
  const current = s.values[index];
  if (current === undefined) return undefined;
  // `withThumb` stops them at a neighbouring thumb.
  if (key === "Home") return s.min;
  if (key === "End") return s.top;
  const direction = key === "ArrowUp" || key === "PageUp" ? 1 : key === "ArrowDown" || key === "PageDown" ? -1 : key === "ArrowRight" ? s.reversed ? -1 : 1 : key === "ArrowLeft" ? s.reversed ? 1 : -1 : 0;
  if (direction === 0) return undefined;
  const increment = shift || key === "PageUp" || key === "PageDown" ? s.largeStep : s.step;
  // On the step grid, where the native input would put it, and at least a
  // step on when `largeStep` rounds to none.
  const next = roundToStep(current + increment * direction, s.step, s.min);
  return next * direction > current * direction ? next : roundToStep(current + s.step * direction, s.step, s.min);
};
// The pointer put the thumb the Model drags at `fraction` of the control.
const drag = (model, $, s, fraction) => {
  const target = valueAt(s, fraction);
  const moved = s.values.length > 1 ? collide(s, model.pressedValues.length === s.values.length ? model.pressedValues : s.values, model.pressed, target) : {
    values: [target],
    index: 0
  };
  const next = UiStruct.evolve(model, {
    pressed: moved.index
  });
  const value = changed(s, moved.values);
  return value === undefined ? $.set(next) : $.set(next).evolve({
    moved: value
  }).emit(SliderEvents.Moved({
    value
  }));
};
const released = {
  active: -1,
  pressed: -1,
  pressedValues: [],
  moved: null,
  rtl: false
};
const settingsIn = $ => settingsOf($.props, rightToLeft($.reads.provider, $.model.rtl));
// The thumbs in the control, by the index each one carries.
const thumbsIn = node => Array.from(node.querySelectorAll("[data-index]")).flatMap(element => {
  const input = element.querySelector("input[type=range]");
  return input === null ? [] : [{
    element,
    input,
    index: Number(element.dataset.index)
  }];
}).sort((a, b) => a.index - b.index);
const focusEvents = ["blur", "focusout", "focus", "focusin"];
const midpointOf = (element, vertical) => {
  const rect = element.getBoundingClientRect();
  return vertical ? rect.top + rect.height / 2 : rect.left + rect.width / 2;
};
// Presses on the control, then the pointer's moves and its release
// anywhere in the document, the keys on a thumb a press focused, and the
// control's CSS `direction`. A
// press on a thumb drags it from where it was grabbed. A press on the track
// drags the nearest thumb. `pressed`: the thumb the Model drags, which gets
// focus. `vertical`: measure along the height, from the bottom. `css`:
// watch the CSS `direction`, with no `DirectionProvider` to decide it.
const TrackPointer = /*#__PURE__*/Mount.makeStream("TrackPointer", {
  args: {
    pressed: Schema.Number,
    disabled: Schema.Boolean,
    vertical: Schema.Boolean,
    css: Schema.Boolean
  }
}, (node, args, changes) => Stream.callback(queue => Effect.gen(function* () {
  const document = node.ownerDocument;
  let {
    disabled,
    vertical
  } = args;
  let stopDrag = null;
  // Where the pointer grabbed the thumb, from its middle.
  let offset = 0;
  const along = event => vertical ? event.clientY : event.clientX;
  // A live declaration, so it's read once.
  const style = getComputedStyle(node);
  const inset = side => (Number.parseFloat(style.getPropertyValue("border-" + side + "-width")) || 0) + (Number.parseFloat(style.getPropertyValue("padding-" + side)) || 0);
  // Along the control's content box, so its padding and border are
  // outside the track.
  const fractionAt = event => {
    const rect = node.getBoundingClientRect();
    const start = inset(vertical ? "top" : "left");
    const end = inset(vertical ? "bottom" : "right");
    const length = (vertical ? rect.height : rect.width) - start - end;
    const at = along(event) - offset;
    return length <= 0 ? 0 : (vertical ? rect.bottom - at - end : at - rect.left - start) / length;
  };
  const readDirection = yield* watchDirectionWhile(node, args, changes, rtl => Queue.offerUnsafe(queue, SliderMessage.FoundDirection({
    rtl
  })));
  const release = () => {
    if (stopDrag === null) return;
    stopDrag();
    stopDrag = null;
    Queue.offerUnsafe(queue, SliderMessage.ReleasedPointer());
  };
  const onMove = event => {
    // Another element took the pointer's release, which ends the drag.
    if (event.buttons === 0) return;
    Queue.offerUnsafe(queue, SliderMessage.MovedPointer({
      fraction: fractionAt(event)
    }));
  };
  const onDown = event => {
    if (disabled || stopDrag !== null || event.button !== 0 || event.defaultPrevented) return;
    const thumbs = thumbsIn(node);
    const hit = thumbs.find(thumb => thumb.element.contains(event.target));
    if (hit?.input.disabled === true) return;
    let index = -1;
    offset = 0;
    if (hit !== undefined) {
      index = hit.index;
      offset = along(event) - midpointOf(hit.element, vertical);
    } else {
      let nearest = Infinity;
      for (const thumb of thumbs) {
        if (thumb.input.disabled) continue;
        const distance = Math.abs(along(event) - midpointOf(thumb.element, vertical));
        // On a tie the later thumb wins, so thumbs stacked at the start
        // can be pulled apart.
        if (distance <= nearest) {
          nearest = distance;
          index = thumb.index;
        }
      }
    }
    if (index < 0 || Number.isNaN(index)) return;
    // Keeps focus where it is and the text unselected. The thumb is
    // focused once the Model drags it.
    event.preventDefault();
    // The press may come before focus, so the direction is read first.
    readDirection();
    stopDrag = followPointer(node, event.pointerId, onMove, release);
    Queue.offerUnsafe(queue, SliderMessage.PressedPointer({
      index,
      fraction: fractionAt(event),
      onThumb: hit !== undefined
    }));
  };
  // A key on a thumb a press focused shows the focus ring, as Tab
  // would: the input is focused again, visibly. That blur and focus
  // stop at the window, so neither the slider nor a Field sees focus
  // leave. A thumb that lost focus to the key's handlers keeps it lost.
  const onKey = event => {
    const input = event.target;
    const view = document.defaultView;
    if (view === null || input.disabled || !handles(event.key, event.altKey, event.ctrlKey, event.metaKey)) return;
    if (!input.matches(":focus") || focusVisible(input)) return;
    if (!thumbsIn(node).some(thumb => thumb.input === input)) return;
    const hush = focus => {
      if (focus.target === input) focus.stopImmediatePropagation();
    };
    for (const name of focusEvents) {
      view.addEventListener(name, hush, {
        capture: true
      });
    }
    try {
      input.blur();
      input.focus({
        preventScroll: true,
        focusVisible: true
      });
    } finally {
      for (const name of focusEvents) {
        view.removeEventListener(name, hush, {
          capture: true
        });
      }
    }
  };
  yield* Effect.acquireRelease(Effect.sync(() => {
    node.addEventListener("pointerdown", onDown);
    node.addEventListener("keydown", onKey);
  }), () => Effect.sync(() => {
    node.removeEventListener("pointerdown", onDown);
    node.removeEventListener("keydown", onKey);
    stopDrag?.();
    stopDrag = null;
  }));
  yield* Stream.runForEach(changes, next => Effect.sync(() => {
    disabled = next.disabled;
    vertical = next.vertical;
    // A slider disabled mid-drag lets go.
    if (disabled) {
      release();
    }
    if (next.pressed < 0) return;
    const input = thumbsIn(node).find(thumb => thumb.index === next.pressed)?.input;
    if (input !== undefined && document.activeElement !== input) {
      input.focus({
        preventScroll: true,
        focusVisible: false
      });
    }
  })).pipe(Effect.forkScoped);
})));
// Visually hidden, the size of the thumb, so a screen reader's focus ring
// matches the thumb.
const hidden = "position:absolute;width:100%;height:100%;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0";
/**
 * A headless slider. Call it with the consumer's `h`, the `props`, and a
 * `view` closure that draws the parts, with a thumb for each value inside
 * the control.
 *
 * **Details**
 *
 * The parts also return `values`, the sorted values, `dragging`,
 * `disabled`, `orientation` and `activeThumbIndex`, the thumb whose
 * input has focus or `-1`, for markup that depends on them.
 *
 * `thumb({ element, input, index })` returns `element` with the input
 * inside it. The other parts each return the builder they were given. A
 * handler the consumer adds runs after the slider's own.
 *
 * The slider's own attributes win over the ones the consumer set on the
 * builder before the part: `role` on `root`, the data attributes on every
 * part, and on the input `type`, `min`, `max`, `step`, `value`,
 * `disabled`, `aria-orientation`, `aria-valuenow` and `aria-disabled`,
 * which it removes. The thumb's and indicator's CSS variables and the
 * input's hiding style are added to the consumer's `style`, after it.
 * Every other attribute stays the consumer's.
 *
 * A thumb whose `index` has no value throws when the view renders.
 *
 * History restore saves nothing of it: after Back, forward or a reload it
 * starts from `init`.
 *
 * @stability experimental
 * @category components
 * @since 0.1.0
 */
export const Slider = /*#__PURE__*/Html.component({
  name: "Slider",
  props: SliderProps,
  model: SliderModel,
  message: SliderMessage,
  events: SliderEvents,
  reads: {
    provider: {
      owner: DirectionProvider,
      optional: true
    }
  },
  restore: false
}).make({
  init: () => released,
  update: {
    PressedPointer: ($, {
      fraction,
      index,
      onThumb
    }) => {
      const s = settingsIn($);
      if (s.disabled || index < 0 || index >= s.values.length) return $.model;
      // Thumbs stacked at the end are dragged from the first of them, so
      // they can be pulled apart.
      let thumb = index;
      if (onThumb) {
        while (thumb > 0 && s.values[thumb] >= s.top && s.values[thumb - 1] >= s.top) thumb--;
      }
      const next = UiStruct.evolve($.model, {
        pressed: thumb,
        pressedValues: s.values,
        moved: null
      });
      // A thumb grabbed where it is doesn't move until the pointer does.
      return onThumb ? next : drag(next, $, s, fraction);
    },
    MovedPointer: ($, {
      fraction
    }) => $.model.pressed < 0 || $.props.disabled === true ? $.model : drag($.model, $, settingsIn($), fraction),
    ReleasedPointer: $ => {
      if ($.model.pressed < 0) return $.model;
      const next = UiStruct.evolve($.model, {
        pressed: -1,
        pressedValues: [],
        moved: null
      });
      return $.model.moved === null || $.props.disabled === true ? next : $.set(next).emit(SliderEvents.Committed({
        value: $.model.moved
      }));
    },
    PressedKey: ($, {
      index,
      key,
      shift
    }) => {
      const s = settingsIn($);
      const next = keyed(s, index, key, shift);
      return next === undefined ? $.model : setThumb($, s, index, next);
    },
    UpdatedThumb: ($, {
      index,
      value
    }) => value.trim() === "" ? $.model : setThumb($, settingsIn($), index, Number(value)),
    FocusedThumb: ($, {
      index
    }) => $.evolve({
      active: index
    }),
    BlurredThumb: ($, {
      index
    }) => $.model.active === index ? $.evolve({
      active: -1
    }) : $.model,
    FoundDirection: ($, {
      rtl
    }) => $.evolve({
      rtl
    })
  },
  parts: (p, model) => {
    const s = settingsIn({
      props: p.props,
      model,
      reads: p.reads
    });
    const dragging = model.pressed >= 0 && !s.disabled;
    const orientation = p.props.orientation ?? "horizontal";
    const state = builder => builder.attrs({
      "data-dragging": flag(dragging),
      "data-orientation": orientation,
      "data-disabled": flag(s.disabled)
    });
    const low = s.values.length > 1 ? percentOf(s, s.values[0]) : 0;
    const high = s.values.length === 0 ? 0 : percentOf(s, s.values[s.values.length - 1]);
    const start = s.reversed ? 100 - high : low;
    const end = s.reversed ? 100 - low : high;
    const inputPart = p.part("input", (b, index) => {
      const value = s.values[index];
      return b.attrs({
        type: "range",
        min: String(s.min),
        max: String(s.max),
        step: String(s.step),
        "aria-orientation": orientation,
        "aria-valuenow": String(value),
        // Never set: the native `disabled` reports it.
        "aria-disabled": undefined
      }).disabled(s.disabled).value(String(value)).on("keydown", ({
        alt,
        ctrl,
        key,
        meta,
        shift
      }) => handles(key, alt, ctrl, meta) ? SliderMessage.PressedKey({
        index,
        key,
        shift
      }) : undefined,
      // Only for the keys the slider handles: a key it doesn't keeps its
      // default, such as Tab.
      {
        preventDefault: true
      }).on("input", ({
        value
      }) => SliderMessage.UpdatedThumb({
        index,
        value
      })).on("focus", SliderMessage.FocusedThumb({
        index
      })).on("blur", SliderMessage.BlurredThumb({
        index
      })).forward(ownStyle(hidden + (s.vertical ? ";writing-mode:vertical-lr" : "")));
    });
    const thumbPart = p.part((b, index, input) => state(b).attr("data-index", String(index)).forward(node => node.attr("style", withStyle(node.elementAttrs.style, "--slider-thumb-position:" + cssPercent(positionOf(s, s.values[index]))))).children(input));
    return {
      values: s.values,
      dragging,
      disabled: s.disabled,
      orientation,
      activeThumbIndex: model.active,
      root: p.part(b => state(b).attr("role", "group")),
      value: p.part("output", b => state(b).attr("aria-live", "off")),
      control: p.part("div", b => state(b).onMount(TrackPointer({
        pressed: dragging ? model.pressed : -1,
        disabled: s.disabled,
        vertical: s.vertical,
        css: p.reads.provider === undefined
      }))),
      track: p.part(state),
      indicator: p.part(b => state(b).forward(node => node.attr("style", withStyle(node.elementAttrs.style, "--slider-indicator-start:" + cssPercent(start) + ";--slider-indicator-size:" + cssPercent(end - start))))),
      thumb: View.wrapPart(thumbPart, ({
        element,
        index,
        input
      }) => {
        if (index === undefined && Array.isArray(p.props.value)) {
          throw new Error("Slider: a thumb of a slider whose value is an array needs its index");
        }
        const at = index ?? 0;
        if (!Number.isInteger(at) || at < 0 || at >= s.values.length) {
          throw new Error("Slider: no value for the thumb at index " + at);
        }
        return thumbPart(element, at, inputPart(input, at));
      })
    };
  }
});

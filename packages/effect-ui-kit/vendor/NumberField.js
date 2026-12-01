import * as Html from "@effect/ui/html/Html";
import * as Mount from "@effect/ui/Mount";
import * as UiSchema from "@effect/ui/UiSchema";
import * as UiStruct from "@effect/ui/UiStruct";
import * as View from "@effect/ui/View";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { defaults, flag, idOf, noSelect, textInputDefaults, visuallyHidden, withStyle } from "./internal/attributes.js";
import { allowedIn, allowsKey, allowsText, formatNumber, highest, lowest, parseNumber, rounded, typingOf, validated } from "./internal/number.js";
import { isGecko, isIOS, isWebKit } from "./internal/platform.js";
/**
 * How a `NumberField` writes its number: the options of
 * `Intl.NumberFormat`, such as `{ style: "currency", currency: "EUR" }`.
 *
 * **Details**
 *
 * The input shows the value in this format and reads what is typed by it.
 * `notation: "compact"` shows a value such as `1.2K`, which can't be read
 * back, so its suffix can't be typed.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export const NumberFieldFormat = /*#__PURE__*/Schema.Struct({
  localeMatcher: /*#__PURE__*/Schema.optional(/*#__PURE__*/Schema.Literals(["lookup", "best fit"])),
  numberingSystem: /*#__PURE__*/Schema.optional(Schema.String),
  style: /*#__PURE__*/Schema.optional(/*#__PURE__*/Schema.Literals(["decimal", "percent", "currency", "unit"])),
  currency: /*#__PURE__*/Schema.optional(Schema.String),
  currencyDisplay: /*#__PURE__*/Schema.optional(/*#__PURE__*/Schema.Literals(["code", "symbol", "narrowSymbol", "name"])),
  currencySign: /*#__PURE__*/Schema.optional(/*#__PURE__*/Schema.Literals(["standard", "accounting"])),
  unit: /*#__PURE__*/Schema.optional(Schema.String),
  unitDisplay: /*#__PURE__*/Schema.optional(/*#__PURE__*/Schema.Literals(["short", "long", "narrow"])),
  notation: /*#__PURE__*/Schema.optional(/*#__PURE__*/Schema.Literals(["standard", "scientific", "engineering", "compact"])),
  compactDisplay: /*#__PURE__*/Schema.optional(/*#__PURE__*/Schema.Literals(["short", "long"])),
  signDisplay: /*#__PURE__*/Schema.optional(/*#__PURE__*/Schema.Literals(["auto", "never", "always", "exceptZero", "negative"])),
  useGrouping: /*#__PURE__*/Schema.optional(/*#__PURE__*/Schema.Union([Schema.Boolean, /*#__PURE__*/Schema.Literals(["always", "auto", "min2", "true", "false"])])),
  minimumIntegerDigits: /*#__PURE__*/Schema.optional(Schema.Number),
  minimumFractionDigits: /*#__PURE__*/Schema.optional(Schema.Number),
  maximumFractionDigits: /*#__PURE__*/Schema.optional(Schema.Number),
  minimumSignificantDigits: /*#__PURE__*/Schema.optional(Schema.Number),
  maximumSignificantDigits: /*#__PURE__*/Schema.optional(Schema.Number),
  roundingPriority: /*#__PURE__*/Schema.optional(/*#__PURE__*/Schema.Literals(["auto", "morePrecision", "lessPrecision"])),
  roundingIncrement: /*#__PURE__*/Schema.optional(Schema.Number),
  roundingMode: /*#__PURE__*/Schema.optional(/*#__PURE__*/Schema.Literals(["ceil", "floor", "expand", "trunc", "halfCeil", "halfFloor", "halfExpand", "halfTrunc", "halfEven"])),
  trailingZeroDisplay: /*#__PURE__*/Schema.optional(/*#__PURE__*/Schema.Literals(["auto", "stripIfInteger"]))
});
const Locale = /*#__PURE__*/Schema.Union([Schema.String, /*#__PURE__*/Schema.Array(Schema.String)]);
/**
 * Props for the number field's value, its range, its steps and its format.
 *
 * **Details**
 *
 * - `value`: the number, or `null` for an empty field.
 * - `min` and `max`: the range. Typed values and steps are kept within it.
 * - `step`: what an arrow key, a button, the wheel and a dragged pixel
 *   change the value by, `1` by default. `"any"` steps by `1` and lets the
 *   form submit any fraction.
 * - `smallStep`: the step while Alt is held, `0.1` by default.
 * - `largeStep`: the step while Shift is held, `10` by default.
 * - `snapOnStep`: a step lands on a multiple of the step from `min`, or
 *   from `0` without one.
 * - `allowOutOfRange`: a typed value may be outside `min` and `max`, for
 *   the form's own validation to report. Steps still stay within them.
 * - `allowWheelScrub`: the wheel over the focused input steps the value.
 * - `format`: the options of `Intl.NumberFormat`.
 * - `locale`: the locale to format and parse with, the runtime's default
 *   when left out.
 * - `disabled`: disables the input, makes the buttons unavailable, and the
 *   field emits and submits nothing.
 * - `readOnly`: the value can be read and focused, not changed.
 * - `required`: the form needs a value.
 * - `name`: the name the value is submitted under.
 * - `form`: the id of the form that submits it, when the field isn't
 *   inside one.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export const NumberFieldProps = /*#__PURE__*/Schema.Struct({
  value: /*#__PURE__*/Schema.NullOr(Schema.Number),
  min: /*#__PURE__*/Schema.optional(Schema.Number),
  max: /*#__PURE__*/Schema.optional(Schema.Number),
  step: /*#__PURE__*/Schema.optional(/*#__PURE__*/Schema.Union([Schema.Number, /*#__PURE__*/Schema.Literal("any")])),
  smallStep: /*#__PURE__*/Schema.optional(Schema.Number),
  largeStep: /*#__PURE__*/Schema.optional(Schema.Number),
  snapOnStep: /*#__PURE__*/Schema.optional(Schema.Boolean),
  allowOutOfRange: /*#__PURE__*/Schema.optional(Schema.Boolean),
  allowWheelScrub: /*#__PURE__*/Schema.optional(Schema.Boolean),
  format: /*#__PURE__*/Schema.optional(NumberFieldFormat),
  locale: /*#__PURE__*/Schema.optional(Locale),
  disabled: /*#__PURE__*/Schema.optional(Schema.Boolean),
  readOnly: /*#__PURE__*/Schema.optional(Schema.Boolean),
  required: /*#__PURE__*/Schema.optional(Schema.Boolean),
  name: /*#__PURE__*/Schema.optional(Schema.String),
  form: /*#__PURE__*/Schema.optional(Schema.String)
});
/**
 * Why a `NumberField` asks to change its value.
 *
 * **Details**
 *
 * - `"input-change"`: the text was typed into
 * - `"input-clear"`: the text was emptied
 * - `"input-paste"`: text was pasted
 * - `"input-blur"`: the input lost focus, and the value was rounded to the
 *   format or brought within the range
 * - `"keyboard"`: an arrow key, Home or End
 * - `"increment-press"` and `"decrement-press"`: a button
 * - `"wheel"`: the wheel over the input
 * - `"scrub"`: a drag across a scrub area
 * - `"none"`: the browser filled the form value in
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export const NumberFieldChangeReason = /*#__PURE__*/Schema.Literals(["input-change", "input-clear", "input-paste", "input-blur", "keyboard", "increment-press", "decrement-press", "wheel", "scrub", "none"]);
/**
 * What ended the change a `NumberField` commits: the input losing focus
 * with a value or without one, a key, the release of a button, a wheel
 * turn, or the release of a drag.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export const NumberFieldCommitReason = /*#__PURE__*/Schema.Literals(["input-blur", "input-clear", "keyboard", "increment-press", "decrement-press", "wheel", "scrub"]);
const Direction = /*#__PURE__*/Schema.Literals([-1, 1]);
/**
 * What a `NumberField` emits.
 *
 * **Details**
 *
 * - `Updated`: asks for `value` to be `value`. A step also carries its
 *   `direction`, `1` up or `-1` down.
 * - `Committed`: reports that the user is done changing the value, and `value`
 *   is the one they left.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export const NumberFieldEvents = /*#__PURE__*/UiSchema.TaggedEnum({
  Updated: {
    value: /*#__PURE__*/Schema.NullOr(Schema.Number),
    reason: NumberFieldChangeReason,
    direction: /*#__PURE__*/Schema.optional(Direction)
  },
  Committed: {
    value: /*#__PURE__*/Schema.NullOr(Schema.Number),
    reason: NumberFieldCommitReason
  }
});
const Modifiers = {
  shift: Schema.Boolean,
  alt: Schema.Boolean
};
const NumberFieldMessage = /*#__PURE__*/UiSchema.TaggedEnum({
  UpdatedInput: {
    value: Schema.String
  },
  PastedText: {
    value: Schema.String
  },
  BlurredInput: {
    disabled: Schema.Boolean
  },
  PressedKey: {
    key: Schema.String,
    ...Modifiers
  },
  TurnedWheel: {
    direction: Direction,
    ...Modifiers
  },
  DetectedIOS: {},
  PressedStepper: {
    direction: Direction,
    focus: Schema.Boolean,
    ...Modifiers
  },
  HeldStepper: {
    direction: Direction,
    ...Modifiers
  },
  ReleasedStepper: {
    direction: Direction
  },
  ClickedStepper: {
    direction: Direction,
    ...Modifiers
  },
  StartedScrub: {
    focus: Schema.Boolean
  },
  ChangedPointerLock: {
    locked: Schema.Boolean
  },
  MovedScrub: {
    amount: Schema.Number,
    ...Modifiers
  },
  EndedScrub: {
    commit: Schema.Boolean
  },
  FocusedFormInput: {},
  Autofilled: {
    value: Schema.String
  }
});
const NumberFieldModel = /*#__PURE__*/Schema.Struct({
  text: /*#__PURE__*/Schema.NullOr(Schema.String),
  pending: Schema.Boolean,
  scrubbing: Schema.Boolean,
  cursor: Schema.Boolean,
  focus: Schema.Number,
  ios: Schema.Boolean
});
const settingsOf = props => ({
  value: props.value,
  min: props.min,
  max: props.max,
  format: props.format,
  snapOnStep: props.snapOnStep === true,
  step: props.step === undefined || props.step === "any" ? 1 : props.step,
  smallStep: props.smallStep ?? 0.1,
  largeStep: props.largeStep ?? 10,
  allowOutOfRange: props.allowOutOfRange === true,
  locale: props.locale,
  locked: props.disabled === true || props.readOnly === true
});
const typingFor = s => typingOf(s.locale, s.format, lowest(s) < 0 || s.allowOutOfRange);
const parse = (s, text) => parseNumber(text, s.locale, s.format);
const atBound = (s, direction) => s.value !== null && (direction === 1 ? s.value >= highest(s) : s.value <= lowest(s));
const reasonOf = direction => direction === 1 ? "increment-press" : "decrement-press";
const enteredBy = reason => reason.startsWith("input-") || reason === "none";
const settled = (s, asked, entered, options = {}) => asked === null ? null : validated(asked, s, {
  step: options.step,
  small: options.small === true,
  clamp: !s.allowOutOfRange || !entered
});
const setValue = (model, s, asked, reason, options = {}) => {
  const entered = enteredBy(reason);
  const value = settled(s, asked, entered, options);
  const fired = value !== s.value || entered && (asked !== s.value || options.typed === true);
  const direction = options.step === undefined ? undefined : options.step < 0 ? -1 : 1;
  return {
    model: UiStruct.evolve(model, {
      pending: pending => pending || fired
    }),
    events: fired ? [NumberFieldEvents.Updated(direction === undefined ? {
      value,
      reason
    } : {
      value,
      reason,
      direction
    })] : [],
    value,
    fired
  };
};
const amountOf = (s, {
  alt,
  shift
}) => alt ? s.smallStep : shift ? s.largeStep : s.step;
const stepBy = (model, s, amount, modifiers, reason, from = s.value) => {
  if (from === null) return setValue(model, s, 0, reason);
  const size = amountOf(s, modifiers);
  return setValue(model, s, from + amount * size, reason, {
    step: size * Math.sign(amount),
    small: modifiers.alt
  });
};
const shown = (model, s) => (model.text === null ? null : parse(s, model.text)) ?? s.value;
const apply = ($, change) => change.events.length === 0 ? change.model : $.set(change.model).emit(...change.events);
const commit = ($, change, reason) => $.set(change.model).evolve({
  pending: false
}).emit(...(change.events ?? []), NumberFieldEvents.Committed({
  value: change.value,
  reason
}));
const settle = ($, change, reason) => change.fired ? commit($, change, reason) : change.model;
const press = (model, s, direction, modifiers, reason, from = shown(model, s)) => stepBy(UiStruct.evolve(model, {
  text: null
}), s, direction, modifiers, reason, from);
const touchLike = pointerType => pointerType === "touch" || pointerType === "pen";
const focusAtEnd = input => {
  const length = input.value.length;
  // A focus from a script leaves the caret at the start, or selects it all.
  input.setSelectionRange(length, length);
  input.focus();
};
const TrackInput = /*#__PURE__*/Mount.makeStream("TrackInput", {
  args: {
    locked: Schema.Boolean,
    wheel: Schema.Boolean,
    allowed: Schema.String,
    single: /*#__PURE__*/Schema.Array(Schema.String),
    locale: /*#__PURE__*/Schema.optional(Locale),
    format: /*#__PURE__*/Schema.optional(NumberFieldFormat),
    focus: Schema.Number
  }
}, (node, args, changes) => Stream.callback(queue => Effect.gen(function* () {
  const document = node.ownerDocument;
  let current = args;
  let wheel;
  if (isIOS(document.defaultView)) {
    Queue.offerUnsafe(queue, NumberFieldMessage.DetectedIOS());
  }
  const onKeyDown = event => {
    if (event.defaultPrevented || current.locked) {
      return;
    }
    const stroke = {
      key: event.key,
      text: node.value,
      start: node.selectionStart,
      end: node.selectionEnd,
      // Safari doesn't set isComposing on the key that composes.
      modified: event.isComposing || event.keyCode === 229 || event.altKey || event.ctrlKey || event.metaKey
    };
    if (!allowsKey(stroke, current)) event.preventDefault();
  };
  const onPaste = event => {
    if (event.defaultPrevented || current.locked) return;
    const pasted = allowedIn(event.clipboardData?.getData("text/plain") ?? "", current);
    event.preventDefault();
    if (pasted === "") return;
    const start = node.selectionStart ?? node.value.length;
    const end = node.selectionEnd ?? start;
    const text = node.value.slice(0, start) + pasted + node.value.slice(end);
    if (parseNumber(text, current.locale, current.format) === null) return;
    node.setRangeText(pasted, start, end, "end");
    Queue.offerUnsafe(queue, NumberFieldMessage.PastedText({
      value: node.value
    }));
  };
  const onWheel = event => {
    if (event.ctrlKey || document.activeElement !== node) return;
    // Some browsers turn Shift with the wheel into a horizontal scroll.
    const horizontal = Math.abs(event.deltaX) > Math.abs(event.deltaY);
    const delta = event.shiftKey && horizontal ? event.deltaX : event.deltaY;
    if (delta === 0 || !event.shiftKey && horizontal) return;
    event.preventDefault();
    Queue.offerUnsafe(queue, NumberFieldMessage.TurnedWheel({
      direction: delta > 0 ? -1 : 1,
      shift: event.shiftKey,
      alt: event.altKey
    }));
  };
  const listening = new AbortController();
  yield* Effect.acquireRelease(Effect.sync(() => {
    const {
      signal
    } = listening;
    node.addEventListener("keydown", onKeyDown, {
      signal
    });
    node.addEventListener("paste", onPaste, {
      signal
    });
  }), () => Effect.sync(() => {
    listening.abort();
    wheel?.abort();
  }));
  yield* Stream.runForEach(changes, next => Effect.sync(() => {
    const focus = next.focus !== current.focus;
    current = next;
    const listens = next.wheel && !next.locked;
    if (listens && wheel === undefined) {
      wheel = new AbortController();
      node.addEventListener("wheel", onWheel, {
        passive: false,
        signal: wheel.signal
      });
    } else if (!listens && wheel !== undefined) {
      wheel.abort();
      wheel = undefined;
    }
    if (focus) focusAtEnd(node);
  })).pipe(Effect.forkScoped);
})));
const TrackStepper = /*#__PURE__*/Mount.makeStream("TrackStepper", {
  args: {
    direction: Direction,
    disabled: Schema.Boolean
  }
}, (node, args, changes) => Stream.callback(queue => Effect.gen(function* () {
  const view = node.ownerDocument.defaultView;
  if (view === null) return;
  const {
    direction
  } = args;
  let disabled = args.disabled;
  let pressed = false;
  let touching = false;
  let ignoreClick = false;
  let pointerType = "";
  let moves = 0;
  let pointerId = -1;
  let down = {
    x: 0,
    y: 0
  };
  let modifiers = {
    shift: false,
    alt: false
  };
  let check;
  let delay;
  let repeat;
  let menu;
  let release;
  const stop = () => {
    clearTimeout(check);
    clearTimeout(delay);
    clearInterval(repeat);
    menu?.abort();
    moves = 0;
  };
  const held = () => Queue.offerUnsafe(queue, NumberFieldMessage.HeldStepper({
    direction,
    ...modifiers
  }));
  const end = () => {
    const holding = release !== undefined;
    release?.abort();
    release = undefined;
    pressed = false;
    touching = false;
    stop();
    if (holding) {
      Queue.offerUnsafe(queue, NumberFieldMessage.ReleasedStepper({
        direction
      }));
    }
  };
  const finish = event => {
    if (event.pointerId === pointerId) end();
  };
  const start = (first, focus) => {
    stop();
    menu = new AbortController();
    // A touch held just outside the button would open the context menu.
    view.addEventListener("contextmenu", event => event.preventDefault(), {
      signal: menu.signal
    });
    release?.abort();
    release = new AbortController();
    view.addEventListener("pointerup", finish, {
      signal: release.signal
    });
    if (first) {
      Queue.offerUnsafe(queue, NumberFieldMessage.PressedStepper({
        direction,
        focus,
        ...modifiers
      }));
    } else held();
    delay = setTimeout(() => {
      repeat = setInterval(held, 60);
    }, 400);
  };
  const onPointerDown = event => {
    if (event.defaultPrevented || event.button !== 0 || disabled) {
      return;
    }
    modifiers = {
      shift: event.shiftKey,
      alt: event.altKey
    };
    pointerType = event.pointerType;
    pointerId = event.pointerId;
    ignoreClick = false;
    pressed = true;
    down = {
      x: event.clientX,
      y: event.clientY
    };
    if (!touchLike(pointerType)) {
      event.preventDefault();
      start(true, true);
      return;
    }
    // A touch that scrolls or pinches moves at once, and a tap is over
    // by then: the click steps for it.
    check = setTimeout(() => {
      const moved = moves;
      moves = 0;
      if (pressed && moved < 3) {
        start(true, false);
        ignoreClick = true;
      } else {
        ignoreClick = false;
        stop();
      }
    }, 50);
  };
  const onPointerUp = event => {
    if (touchLike(event.pointerType)) {
      pressed = false;
    }
  };
  const onPointerMove = event => {
    if (disabled || !touchLike(event.pointerType) || !pressed) {
      return;
    }
    moves += 1;
    if ((down.x - event.clientX) ** 2 + (down.y - event.clientY) ** 2 > 64) {
      stop();
    }
  };
  const onMouseEnter = event => {
    if (event.defaultPrevented || disabled || !pressed || touching || touchLike(pointerType)) {
      return;
    }
    start(false, false);
  };
  const onMouseOut = () => {
    if (!touching) {
      stop();
    }
  };
  const onClick = event => {
    if (event.defaultPrevented || disabled) {
      return;
    }
    // A mouse press stepped on the way down, and a held touch already did.
    if (touchLike(pointerType) ? ignoreClick : event.detail !== 0) {
      return;
    }
    Queue.offerUnsafe(queue, NumberFieldMessage.ClickedStepper({
      direction,
      shift: event.shiftKey,
      alt: event.altKey
    }));
  };
  const onTouch = event => {
    touching = event.type === "touchstart";
  };
  const listening = new AbortController();
  yield* Effect.acquireRelease(Effect.sync(() => {
    const {
      signal
    } = listening;
    node.addEventListener("touchstart", onTouch, {
      passive: true,
      signal
    });
    node.addEventListener("touchend", onTouch, {
      passive: true,
      signal
    });
    node.addEventListener("touchcancel", onTouch, {
      passive: true,
      signal
    });
    view.addEventListener("pointercancel", finish, {
      signal
    });
    view.addEventListener("blur", end, {
      signal
    });
    node.addEventListener("lostpointercapture", finish, {
      capture: true,
      signal
    });
    node.addEventListener("pointerdown", onPointerDown, {
      signal
    });
    node.addEventListener("pointerup", onPointerUp, {
      signal
    });
    node.addEventListener("pointermove", onPointerMove, {
      signal
    });
    node.addEventListener("mouseenter", onMouseEnter, {
      signal
    });
    node.addEventListener("mouseleave", onMouseOut, {
      signal
    });
    node.addEventListener("mouseup", onMouseOut, {
      signal
    });
    node.addEventListener("click", onClick, {
      signal
    });
  }), () => Effect.sync(() => {
    listening.abort();
    release?.abort();
    stop();
  }));
  yield* Stream.runForEach(changes, next => Effect.sync(() => {
    disabled = next.disabled;
    if (!disabled) {
      return;
    }
    pressed = false;
    touching = false;
    pointerType = "";
    stop();
  })).pipe(Effect.forkScoped);
})));
const wrap = (coordinate, low, high) => coordinate < low ? high : coordinate > high ? low : coordinate;
const liveScrubs = /*#__PURE__*/new Set();
// A mount that is closing can't send, so a removed scrub area notifies the root's mount.
const scrubRoots = /*#__PURE__*/new Map();
const TrackScrub = /*#__PURE__*/Mount.makeStream("TrackScrub", {
  args: {
    vertical: Schema.Boolean,
    pixelSensitivity: Schema.Number,
    teleportDistance: /*#__PURE__*/Schema.optional(Schema.Number),
    locked: Schema.Boolean,
    scrubbing: Schema.Boolean,
    cursor: Schema.Boolean,
    cursorId: Schema.String
  }
}, (element, args, changes) => Stream.callback(Effect.fnUntraced(function* (queue) {
  const node = element;
  const document = node.ownerDocument;
  const view = document.defaultView;
  if (view === null) return;
  const gecko = isGecko(view);
  const webkit = isWebKit(view);
  let current = args;
  let scrubbing = false;
  let moved = false;
  let clicked = false;
  let target = null;
  let travelled = 0;
  let pointerId = -1;
  let mounted = true;
  let asked = false;
  let client = {
    x: 0,
    y: 0
  };
  let pointer = {
    x: 0,
    y: 0
  };
  let dragging;
  let exit;
  let click;
  if (args.scrubbing) {
    Queue.offerUnsafe(queue, NumberFieldMessage.EndedScrub({
      commit: false
    }));
  }
  const unlock = () => {
    try {
      document.exitPointerLock();
    } catch {
      return;
    }
  };
  const place = () => {
    const cursor = document.getElementById(current.cursorId);
    if (cursor === null) return;
    const x = pointer.x - cursor.offsetWidth / 2;
    const y = pointer.y - cursor.offsetHeight / 2;
    const scale = 1 / (view.visualViewport?.scale ?? 1);
    cursor.style.transform = "translate3d(" + x + "px," + y + "px,0) scale(" + scale + ")";
  };
  const bounds = () => {
    if (current.teleportDistance !== undefined) {
      const rect = node.getBoundingClientRect();
      const half = current.teleportDistance / 2;
      return {
        left: rect.left - half,
        top: rect.top - half,
        right: rect.right + half,
        bottom: rect.bottom + half
      };
    }
    const visual = view.visualViewport;
    return visual == null ? {
      left: 0,
      top: 0,
      right: document.documentElement.clientWidth,
      bottom: document.documentElement.clientHeight
    } : {
      left: visual.offsetLeft,
      top: visual.offsetTop,
      right: visual.offsetLeft + visual.width,
      bottom: visual.offsetTop + visual.height
    };
  };
  const stop = commit => {
    scrubbing = false;
    dragging?.abort();
    Queue.offerUnsafe(queue, NumberFieldMessage.EndedScrub({
      commit
    }));
  };
  const onUp = event => {
    if (!scrubbing || event.pointerId !== pointerId) return;
    const pressedOn = moved ? null : target;
    stop(true);
    const release = () => {
      exit = undefined;
      unlock();
      // The click of a locked pointer goes to the element that holds
      // the lock, so one that didn't move is sent on to what it pressed.
      if (pressedOn !== null) {
        click = setTimeout(() => {
          if (!clicked) {
            pressedOn.dispatchEvent(new view.MouseEvent("click", {
              bubbles: true,
              cancelable: true
            }));
          }
        }, 0);
      }
    };
    // Firefox keeps the lock of a short click unless it is given a moment.
    if (gecko) exit = setTimeout(release, 20);else release();
  };
  const interrupt = () => {
    if (!scrubbing) return;
    stop(true);
    unlock();
  };
  const onCancel = event => {
    if (event.pointerId === pointerId) interrupt();
  };
  const onMove = event => {
    if (!scrubbing || event.pointerId !== pointerId) return;
    event.preventDefault();
    // A locked pointer reports only how far it moved. Without the lock
    // WebKit reports no movement, so the positions are compared.
    const locked = document.pointerLockElement != null;
    const x = locked ? event.movementX : event.clientX - client.x;
    const y = locked ? event.movementY : event.clientY - client.y;
    client = {
      x: event.clientX,
      y: event.clientY
    };
    if (locked) {
      const rect = bounds();
      pointer = {
        x: wrap(Math.round(pointer.x + x), rect.left, rect.right),
        y: wrap(Math.round(pointer.y + y), rect.top, rect.bottom)
      };
      place();
    } else {
      pointer = client;
    }
    travelled += current.vertical ? y : x;
    if (Math.abs(travelled) < current.pixelSensitivity) return;
    travelled = 0;
    moved = true;
    const amount = current.vertical ? -y : x;
    if (amount !== 0) {
      Queue.offerUnsafe(queue, NumberFieldMessage.MovedScrub({
        amount,
        shift: event.shiftKey,
        alt: event.altKey
      }));
    }
  };
  const onDown = event => {
    if (event.defaultPrevented || current.locked || event.button !== 0) return;
    const mouse = event.pointerType === "mouse";
    if (mouse) event.preventDefault();
    scrubbing = true;
    moved = false;
    clicked = false;
    clearTimeout(click);
    clearTimeout(exit);
    exit = undefined;
    target = event.composedPath()[0] ?? event.target;
    travelled = 0;
    pointerId = event.pointerId;
    client = {
      x: event.clientX,
      y: event.clientY
    };
    pointer = client;
    dragging?.abort();
    dragging = new AbortController();
    const options = {
      capture: true,
      signal: dragging.signal
    };
    view.addEventListener("pointerup", onUp, options);
    view.addEventListener("pointercancel", onCancel, options);
    view.addEventListener("pointermove", onMove, options);
    node.addEventListener("lostpointercapture", onCancel, options);
    // Bubble phase hears only window blur, not element focus changes.
    view.addEventListener("blur", interrupt, {
      signal: dragging.signal
    });
    Queue.offerUnsafe(queue, NumberFieldMessage.StartedScrub({
      focus: mouse
    }));
    // WebKit shifts the page for the notice it shows with the lock.
    if (event.pointerType === "touch" || webkit) return;
    if (document.pointerLockElement != null) {
      return Queue.offerUnsafe(queue, NumberFieldMessage.ChangedPointerLock({
        locked: true
      }));
    }
    asked = true;
    try {
      Promise.resolve(document.body.requestPointerLock()).then(() => {
        if (!mounted) unlock();
      }, onLockError);
    } catch {
      asked = false;
    }
  };
  const onLockError = () => {
    asked = false;
  };
  const onLockChange = () => {
    if (document.pointerLockElement == null) {
      asked = false;
      if (scrubbing) {
        Queue.offerUnsafe(queue, NumberFieldMessage.ChangedPointerLock({
          locked: false
        }));
      }
    } else if (asked) {
      if (scrubbing) {
        Queue.offerUnsafe(queue, NumberFieldMessage.ChangedPointerLock({
          locked: true
        }));
      } else unlock();
    }
  };
  const onTouchStart = event => {
    if (!current.locked && event.touches.length === 1) {
      event.preventDefault();
    }
  };
  const onClick = () => {
    clicked = true;
  };
  const listening = new AbortController();
  yield* Effect.acquireRelease(Effect.sync(() => {
    const {
      signal
    } = listening;
    liveScrubs.add(args.cursorId);
    node.addEventListener("pointerdown", onDown, {
      signal
    });
    node.addEventListener("touchstart", onTouchStart, {
      passive: false,
      signal
    });
    node.addEventListener("click", onClick, {
      capture: true,
      signal
    });
    document.addEventListener("pointerlockchange", onLockChange, {
      signal
    });
    document.addEventListener("pointerlockerror", onLockError, {
      signal
    });
  }), () => Effect.sync(() => {
    mounted = false;
    liveScrubs.delete(args.cursorId);
    listening.abort();
    const pendingExit = exit !== undefined;
    clearTimeout(exit);
    exit = undefined;
    clearTimeout(click);
    dragging?.abort();
    if (scrubbing || pendingExit) unlock();
    if (scrubbing) scrubRoots.get(args.cursorId)?.();
  }));
  yield* Stream.runForEach(changes, next => Effect.sync(() => {
    current = next;
    if (!scrubbing) return;
    if (next.locked) {
      stop(false);
      unlock();
    } else if (next.cursor) {
      place();
      // The cursor has no size until the popover shows.
      view.requestAnimationFrame(place);
    }
  })).pipe(Effect.forkScoped);
})));
const WatchScrub = /*#__PURE__*/Mount.makeStream("WatchScrub", {
  args: {
    cursorId: Schema.String
  }
}, (_node, args) => Stream.callback(queue => Effect.acquireRelease(Effect.sync(() => {
  const end = () => Queue.offerUnsafe(queue, NumberFieldMessage.EndedScrub({
    commit: false
  }));
  scrubRoots.set(args.cursorId, end);
  if (!liveScrubs.has(args.cursorId)) end();
}), () => Effect.sync(() => {
  scrubRoots.delete(args.cursorId);
}))));
const cursorBox = "position:fixed;inset:0 auto auto 0;margin:0;pointer-events:none";
const stepperDefaults = {
  [1]: {
    "aria-label": "Increase"
  },
  [-1]: {
    "aria-label": "Decrease"
  }
};
/**
 * A headless number field. Call it with the consumer's `h`, the `props`, and
 * a `view` closure that draws the root and, inside it, the input and the
 * parts it needs of the group, the buttons and the scrub area.
 *
 * **Details**
 *
 * The parts also return `value`, `inputValue`, `disabled`, `readOnly`,
 * `required` and `scrubbing`, for markup that depends on them.
 *
 * The field's own attributes win over the ones the consumer set on the
 * builder before the part, including the ones a state leaves absent:
 *
 * - every part: the data attributes
 * - `group`: `role`
 * - `input`: `id`, `type`, `inputmode`, `form`, `required`, `readonly`,
 *   `disabled` and `value`
 * - `decrement` and `increment`: `type`, `tabindex`, `aria-controls`,
 *   `aria-disabled`, and `disabled`, which they remove: an unavailable
 *   button stays focusable, so a press that reaches the bound isn't lost
 * - `scrubArea`: `role`
 * - `scrubAreaCursor`: `id`, `aria-hidden` and `popover`
 *
 * The styles the buttons, the scrub area and the cursor need are added to
 * the consumer's `style`, after it. The input's `autocomplete`,
 * `autocorrect` and `spellcheck`, and a button's `aria-label`, are
 * written only when the builder has none.
 *
 * The input handles `input`, `blur` and `keydown` on a layer of its own, so
 * the consumer's handlers for them, and a `Field`'s, still run.
 *
 * History restore saves nothing of it: after Back, forward or a reload it
 * starts from `init`.
 *
 * @stability experimental
 * @category components
 * @since 0.1.0
 */
export const NumberField = /*#__PURE__*/Html.component({
  name: "NumberField",
  props: NumberFieldProps,
  model: NumberFieldModel,
  message: NumberFieldMessage,
  events: NumberFieldEvents,
  restore: false
}).make({
  init: () => ({
    text: null,
    pending: false,
    scrubbing: false,
    cursor: false,
    focus: 0,
    ios: false
  }),
  update: {
    UpdatedInput: ($, {
      value
    }) => {
      const s = settingsOf($.props);
      if (s.locked) return $.model;
      if (value.trim() === "") {
        return apply($, setValue(UiStruct.evolve($.model, {
          text: value
        }), s, null, "input-clear", {
          typed: true
        }));
      }
      if (!allowsText(value, typingFor(s))) return $.model;
      const typed = UiStruct.evolve($.model, {
        text: value
      });
      const parsed = parse(s, value);
      return parsed === null ? typed : apply($, setValue(typed, s, parsed, "input-change", {
        typed: true
      }));
    },
    PastedText: ($, {
      value
    }) => {
      const s = settingsOf($.props);
      const parsed = s.locked ? null : parse(s, value);
      return parsed === null ? $.model : apply($, setValue(UiStruct.evolve($.model, {
        text: value
      }), s, parsed, "input-paste", {
        typed: true
      }));
    },
    BlurredInput: ($, {
      disabled
    }) => {
      const s = settingsOf($.props);
      if (disabled || s.locked) return $.model;
      const typed = $.model.text !== null;
      const text = $.model.text ?? formatNumber(s.value, s.locale, s.format);
      const synced = typed ? UiStruct.evolve($.model, {
        text: null
      }) : $.model;
      const empty = text.trim() === "";
      const read = empty ? null : typed ? parse(s, text) : s.value;
      if (read === null && !empty) return synced;
      const reason = empty ? "input-clear" : "input-blur";
      const value = read === null ? null : rounded(read, s.format);
      const change = value === s.value ? {
        model: synced,
        events: [],
        value,
        fired: false
      } : setValue(synced, s, value, reason);
      // The parent was asked for the typed value as it was typed. One that
      // didn't store it is asked once more, with no commit of a value it may
      // decline again.
      const declined = typed && change.fired && s.value !== settled(s, read, true);
      if (declined) {
        return apply($, {
          ...change,
          model: UiStruct.evolve(change.model, {
            pending: false
          })
        });
      }
      return typed || $.model.pending || change.fired ? commit($, change, reason) : apply($, change);
    },
    PressedKey: ($, {
      key,
      ...modifiers
    }) => {
      const s = settingsOf($.props);
      if (s.locked) return $.model;
      const synced = UiStruct.evolve($.model, {
        text: null
      });
      const up = key === "ArrowUp";
      const bound = key === "Home" ? s.min : key === "End" ? s.max : undefined;
      if (!up && key !== "ArrowDown" && bound === undefined) return $.model;
      const change = bound === undefined ? press($.model, s, up ? 1 : -1, modifiers, "keyboard") : setValue(synced, s, bound, "keyboard");
      return settle($, change, "keyboard");
    },
    TurnedWheel: ($, {
      direction,
      ...modifiers
    }) => {
      const s = settingsOf($.props);
      if (s.locked || $.props.allowWheelScrub !== true) return $.model;
      return settle($, stepBy(UiStruct.evolve($.model, {
        text: null
      }), s, direction, modifiers, "wheel"), "wheel");
    },
    DetectedIOS: $ => $.evolve({
      ios: true
    }),
    PressedStepper: ($, {
      direction,
      focus,
      ...modifiers
    }) => {
      const s = settingsOf($.props);
      if (s.locked || atBound(s, direction)) return $.model;
      const change = press($.model, s, direction, modifiers, reasonOf(direction));
      return apply($, focus ? {
        ...change,
        model: UiStruct.evolve(change.model, {
          focus: n => n + 1
        })
      } : change);
    },
    HeldStepper: ($, {
      direction,
      ...modifiers
    }) => {
      const s = settingsOf($.props);
      return s.locked || atBound(s, direction) ? $.model : apply($, stepBy($.model, s, direction, modifiers, reasonOf(direction)));
    },
    ReleasedStepper: ($, {
      direction
    }) => {
      const s = settingsOf($.props);
      return s.locked ? $.model : commit($, {
        model: $.model,
        value: s.value
      }, reasonOf(direction));
    },
    ClickedStepper: ($, {
      direction,
      ...modifiers
    }) => {
      const s = settingsOf($.props);
      if (s.locked || atBound(s, direction)) return $.model;
      const from = shown($.model, s);
      const change = press($.model, s, direction, modifiers, reasonOf(direction), from);
      return change.value === from ? apply($, change) : commit($, change, reasonOf(direction));
    },
    StartedScrub: ($, {
      focus
    }) => settingsOf($.props).locked ? $.model : $.evolve({
      scrubbing: true,
      cursor: false,
      focus: focus ? $.model.focus + 1 : $.model.focus
    }),
    ChangedPointerLock: ($, {
      locked
    }) => $.model.scrubbing ? $.evolve({
      cursor: locked
    }) : $.model,
    MovedScrub: ($, {
      amount,
      ...modifiers
    }) => {
      const s = settingsOf($.props);
      return !$.model.scrubbing || s.locked || amount * amountOf(s, modifiers) === 0 ? $.model : apply($, stepBy(UiStruct.evolve($.model, {
        text: null
      }), s, amount, modifiers, "scrub"));
    },
    EndedScrub: ($, {
      commit: done
    }) => {
      if (!$.model.scrubbing) return $.model;
      const s = settingsOf($.props);
      const next = UiStruct.evolve($.model, {
        scrubbing: false,
        cursor: false
      });
      return done && !s.locked ? commit($, {
        model: next,
        value: s.value
      }, "scrub") : next;
    },
    FocusedFormInput: $ => $.evolve({
      focus: n => n + 1
    }),
    Autofilled: ($, {
      value
    }) => {
      const s = settingsOf($.props);
      if (s.locked) return $.model;
      const filled = value.trim() === "" ? Number.NaN : Number(value);
      return apply($, setValue($.model, s, Number.isNaN(filled) ? null : filled, "none"));
    }
  },
  parts: (p, model) => {
    const props = p.props;
    const s = settingsOf(props);
    const disabled = props.disabled === true;
    const readOnly = props.readOnly === true;
    const required = props.required === true;
    const text = model.text ?? formatNumber(s.value, s.locale, s.format);
    const typing = typingFor(s);
    const cursorId = p.id("cursor");
    let inputId;
    const state = (builder, off = disabled) => builder.attrs({
      "data-disabled": flag(off),
      "data-readonly": flag(readOnly),
      "data-required": flag(required),
      "data-scrubbing": flag(model.scrubbing)
    });
    const formInput = p.part("input", b => {
      const value = s.value === null ? "" : String(s.value);
      return b.attrs({
        type: "number",
        name: props.name,
        form: props.form,
        min: props.min === undefined ? undefined : String(props.min),
        max: props.max === undefined ? undefined : String(props.max),
        step: String(props.step ?? 1),
        required: flag(required),
        readonly: flag(readOnly),
        "aria-hidden": "true",
        tabindex: "-1",
        style: visuallyHidden,
        value
      }).value(value).disabled(disabled).on("focus", NumberFieldMessage.FocusedFormInput()).on("change", ({
        value
      }) => NumberFieldMessage.Autofilled({
        value
      }));
    });
    const form = View.toNode(formInput(new Html.VoidElement("input")));
    const inputPart = p.part("input", (b, id) => state(b).attrs({
      id,
      type: "text",
      // The numeric keypad of iOS has no minus key, and no decimal key
      // either unless it is asked for.
      inputmode: !model.ios ? "numeric" : lowest(s) >= 0 ? "decimal" : "text",
      form: props.form,
      required: flag(required),
      readonly: flag(readOnly),
      "aria-disabled": undefined
    }).disabled(disabled).value(text).on("input", ({
      value
    }) => NumberFieldMessage.UpdatedInput({
      value
    })).on("blur", payload => NumberFieldMessage.BlurredInput({
      disabled: payload.disabled === true
    })).on("keydown", ({
      alt,
      composing,
      ctrl,
      key,
      meta,
      shift
    }) => {
      if (s.locked || composing || ctrl || meta) return undefined;
      const steps = key === "ArrowUp" || key === "ArrowDown";
      const bounds = !alt && (key === "Home" && s.min !== undefined || key === "End" && s.max !== undefined);
      return steps || bounds ? NumberFieldMessage.PressedKey({
        key,
        shift,
        alt
      }) : undefined;
    }, {
      preventDefault: true
    }).onMount(TrackInput({
      locked: s.locked,
      wheel: props.allowWheelScrub === true,
      allowed: typing.allowed,
      single: typing.single,
      locale: props.locale,
      format: props.format,
      focus: model.focus
    })).forward(node => defaults(node, textInputDefaults)));
    const stepperPart = p.part("button", (b, direction, own) => {
      const off = own || disabled || atBound(s, direction);
      return state(b, off).attrs({
        type: "button",
        tabindex: "-1",
        "aria-disabled": off || readOnly ? "true" : undefined
      }).disabled(false).onMount(TrackStepper({
        direction,
        disabled: off || readOnly
      })).forward(node => defaults(node, stepperDefaults[direction]).attrs({
        "aria-controls": inputId ?? p.id("input"),
        style: withStyle(node.elementAttrs.style, noSelect)
      }));
    });
    const stepper = direction => View.wrapPart(stepperPart, ({
      disabled: own,
      element
    }) => stepperPart(element, direction, own === true));
    const scrubPart = p.part((b, vertical, pixelSensitivity, teleportDistance) => state(b).attr("role", "presentation").onMount(TrackScrub({
      vertical,
      pixelSensitivity,
      teleportDistance,
      locked: s.locked,
      scrubbing: model.scrubbing,
      cursor: model.cursor,
      cursorId
    })).forward(node => node.attr("style", withStyle(node.elementAttrs.style, "touch-action:none;" + noSelect))));
    const cursorPart = p.part(b => state(b).attrs({
      id: cursorId,
      "aria-hidden": "true",
      popover: "manual"
    }).prop("popoverOpen", true).forward(node => node.attr("style", withStyle(node.elementAttrs.style, cursorBox))));
    return {
      value: s.value,
      inputValue: text,
      disabled,
      readOnly,
      required,
      scrubbing: model.scrubbing,
      root: p.part(b => {
        const wired = state(b).forward(node => node.children(form));
        return model.scrubbing ? wired.onMount(WatchScrub({
          cursorId
        })) : wired;
      }),
      group: p.part(b => state(b).attr("role", "group")),
      input: View.wrapPart(inputPart, element => {
        inputId = idOf(element) ?? p.id("input");
        return inputPart(element, inputId);
      }),
      decrement: stepper(-1),
      increment: stepper(1),
      scrubArea: View.wrapPart(scrubPart, ({
        direction,
        element,
        pixelSensitivity,
        teleportDistance
      }) => scrubPart(element, direction === "vertical", pixelSensitivity ?? 2, teleportDistance)),
      scrubAreaCursor: View.wrapPart(cursorPart, element => {
        const cursor = cursorPart(element);
        return model.cursor ? cursor : undefined;
      })
    };
  }
});

/**
 * A headless date input with a popup calendar, built on `DateField` and
 * `Calendar`. Supply `value`, `open`, `month` and `today`; handle the events
 * to update the controlled value, open state and displayed month.
 *
 * **Anatomy**
 *
 * | Part         | Element                                      |
 * | :----------- | :------------------------------------------- |
 * | `input`      | `<input>`, the `DateField`'s typed date      |
 * | `trigger`    | `<button>` that opens and closes the popup   |
 * | `positioner` | `<div>`, a manual popover next to the input  |
 * | `popup`      | `<div>` inside the positioner                |
 *
 * The `Calendar`'s parts, `root`, `previous`, `next`, `weekday` and each
 * month's `heading`, `grid`, `cell` and `day`, go inside the popup, as
 * `Calendar` describes. Each part takes the consumer's builder and returns it. `input`
 * adds the `DateField`'s wrapper and hidden form input. No other part adds
 * markup.
 *
 * The parts also carry `open`, `side` and `align`, and the values of
 * `DateField` (`value`, `inputValue`, `pattern`, `disabled`, `readOnly`,
 * `required`) and `Calendar` (`weekdays` and `months`).
 *
 * The positioner uses a manual popover in the top layer unless
 * `topLayer: false`. It anchors to the input with `side: "bottom"` and
 * `align: "start"` by default. Its inline style carries `left`, `top` and
 * the CSS variables described in `Positioning`.
 *
 * **Date values**
 *
 * As in `Calendar` and `DateField`, every date prop accepts any `DateTime`
 * and is normalized with `DateTime.removeTime`, and every date the picker
 * emits is a `DateTime.Utc` at midnight UTC. Take `today` from
 * `DateTime.nowInCurrentZone` or another zoned value.
 *
 * **Data attributes**
 *
 * Each present with an empty value or absent, except the ones with a value:
 *
 * - `trigger`: `data-popup-open`, `data-disabled`, `data-readonly`
 * - `positioner`, `popup`: `data-open` / `data-closed`, `data-side`,
 *   `data-align`
 * - `input` and the calendar's parts: as `DateField` and `Calendar` list
 *
 * **Keyboard**
 *
 * Enter and Space press the trigger. Opening focuses the calendar's focused
 * day; see `Calendar` for its navigation keys. Picking a day, pressing
 * Escape or pressing or moving focus outside the picker requests a close.
 * Escape during input-method composition does not close the popup.
 * When `open` turns false with focus still in the popup, focus goes back to
 * the trigger. Focus that already left stays where it went.
 *
 * **Field**
 *
 * Wrap the input, trigger and positioner in `field.focusWithin` and apply
 * `field.member` to the input, as below. Moving focus between them then
 * keeps the field focused without marking it touched. Pass
 * `disabled: field.disabled`. Label the input explicitly with `aria-label`
 * or an `id` and `<label for>`, and give the popup an `aria-label`.
 *
 * **Example** (A controlled departure date picker inside a Field)
 *
 * ```ts import.meta.vitest
 * import { UiSchema } from "@effect/ui"
 * import { Html, HtmlServer } from "@effect/ui/html"
 * import { DatePicker, Field } from "@effect/ui-kit"
 * import { DateTime, Effect, Schema } from "effect"
 *
 * const TripMessage = UiSchema.TaggedEnum({
 *   PickedDate: { date: Schema.NullOr(Schema.DateTimeUtc) },
 *   RequestedOpenDatePicker: {},
 *   RequestedCloseDatePicker: {},
 *   RequestedMonth: { month: Schema.DateTimeUtc }
 * })
 *
 * const Trip = Html.component({
 *   name: "Trip",
 *   model: Schema.Struct({
 *     date: Schema.NullOr(Schema.DateTimeUtc),
 *     month: Schema.DateTimeUtc,
 *     open: Schema.Boolean
 *   }),
 *   message: TripMessage
 * }).make({
 *   init: () => ({
 *     date: DateTime.makeUnsafe("2026-11-15T00:00:00Z"),
 *     month: DateTime.makeUnsafe("2026-11-01T00:00:00Z"),
 *     open: false
 *   }),
 *   update: {
 *     PickedDate: ($, { date }) => $.evolve({ date }),
 *     RequestedOpenDatePicker: ($) => $.evolve({ open: true }),
 *     RequestedCloseDatePicker: ($) => $.evolve({ open: false }),
 *     RequestedMonth: ($, { month }) => $.evolve({ month })
 *   },
 *   view: (h, model) =>
 *     Field(h, {
 *       view: (field) =>
 *         DatePicker(h, {
 *           props: {
 *             value: model.date,
 *             open: model.open,
 *             month: model.month,
 *             today: DateTime.makeUnsafe("2026-11-26T00:00:00Z"),
 *             locale: "en-GB",
 *             disabled: field.disabled
 *           },
 *           onEmit: {
 *             Picked: ({ date }) => TripMessage.PickedDate({ date }),
 *             RequestedOpen: () => TripMessage.RequestedOpenDatePicker(),
 *             RequestedClose: () => TripMessage.RequestedCloseDatePicker(),
 *             RequestedMonth: ({ month }) => TripMessage.RequestedMonth({ month })
 *           },
 *           view: (datePicker) =>
 *             field.root(field.focusWithin(h.div)).children(
 *               datePicker.input(field.member(h.input.class("date"))).attr("aria-label", "Departure"),
 *               datePicker.trigger(h.button).children("Choose date"),
 *               datePicker.positioner(h.div).children(
 *                 datePicker.popup(h.div.attr("aria-label", "Departure")).children(
 *                   datePicker.root(h.div).children(
 *                     ...datePicker.months.map((month) =>
 *                       h.section(
 *                         month.heading(h.h2).children(month.title),
 *                         month.grid(h.table).children(
 *                           h.tbody(
 *                             ...month.weeks.map((week) =>
 *                               h.tr(
 *                                 ...week.map((date) =>
 *                                   month.cell({ element: h.td, date }).children(
 *                                     month.day({ element: h.button, date }).children(
 *                                       String(DateTime.getPartUtc(date, "day"))
 *                                     )
 *                                   )
 *                                 )
 *                               )
 *                             )
 *                           )
 *                         )
 *                       )
 *                     )
 *                   )
 *                 )
 *               )
 *             )
 *         })
 *     })
 * })
 *
 * const { html } = await Effect.runPromise(HtmlServer.renderToHtml(Trip, {}))
 * if (!/<input class="date"[^>]* value="15\/11\/2026"/.test(html)) throw new Error("the input doesn't show the date")
 * if (!/<button[^>]* aria-haspopup="dialog" aria-expanded="false"/.test(html)) throw new Error("the trigger doesn't name its popup")
 * ```
 *
 * @stability experimental
 * @since 0.1.0
 */
import type * as Component from "@effect/ui/Component";
import * as UiSchema from "@effect/ui/UiSchema";
import * as View from "@effect/ui/View";
import type * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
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
export declare const DatePickerProps: Schema.Struct<{
    readonly side: Schema.optional<Schema.Literals<readonly ["top", "bottom", "left", "right", "inline-start", "inline-end"]>>;
    readonly align: Schema.optional<Schema.Literals<readonly ["start", "center", "end"]>>;
    readonly sideOffset: Schema.optional<Schema.Number>;
    readonly alignOffset: Schema.optional<Schema.Number>;
    readonly collisionAvoidance: Schema.optional<Schema.Struct<{
        readonly side: Schema.optional<Schema.Literals<readonly ["flip", "shift", "none"]>>;
        readonly align: Schema.optional<Schema.Literals<readonly ["flip", "shift", "none"]>>;
        readonly fallbackAxisSide: Schema.optional<Schema.Literals<readonly ["start", "end", "none"]>>;
    }>>;
    readonly collisionBoundary: Schema.optional<Schema.Union<readonly [Schema.Literal<"clipping-ancestors">, Schema.Struct<{
        readonly id: Schema.String;
    }>, Schema.Struct<{
        readonly x: Schema.Number;
        readonly y: Schema.Number;
        readonly width: Schema.Number;
        readonly height: Schema.Number;
    }>]>>;
    readonly collisionPadding: Schema.optional<Schema.Union<readonly [Schema.Number, Schema.Struct<{
        readonly top: Schema.optional<Schema.Number>;
        readonly right: Schema.optional<Schema.Number>;
        readonly bottom: Schema.optional<Schema.Number>;
        readonly left: Schema.optional<Schema.Number>;
    }>]>>;
    readonly sticky: Schema.optional<Schema.Boolean>;
    readonly arrowPadding: Schema.optional<Schema.Number>;
    readonly positionMethod: Schema.optional<Schema.Literals<readonly ["absolute", "fixed"]>>;
    readonly disableAnchorTracking: Schema.optional<Schema.Boolean>;
    readonly anchor: Schema.optional<Schema.Union<readonly [Schema.String, Schema.Struct<{
        readonly x: Schema.Number;
        readonly y: Schema.Number;
        readonly width: Schema.Number;
        readonly height: Schema.Number;
    }>]>>;
    readonly topLayer: Schema.optional<Schema.Boolean>;
    readonly month: Schema.Union<readonly [Schema.DateTimeUtc, Schema.DateTimeZoned]>;
    readonly today: Schema.Union<readonly [Schema.DateTimeUtc, Schema.DateTimeZoned]>;
    readonly min: Schema.optional<Schema.Union<readonly [Schema.DateTimeUtc, Schema.DateTimeZoned]>>;
    readonly max: Schema.optional<Schema.Union<readonly [Schema.DateTimeUtc, Schema.DateTimeZoned]>>;
    readonly months: Schema.optional<Schema.Number>;
    readonly firstDayOfWeek: Schema.optional<Schema.Literals<readonly [0, 1, 2, 3, 4, 5, 6]>>;
    readonly locale: Schema.optional<Schema.Union<readonly [Schema.String, Schema.$Array<Schema.String>]>>;
    readonly disabled: Schema.optional<Schema.Boolean>;
    readonly readOnly: Schema.optional<Schema.Boolean>;
    readonly name: Schema.optional<Schema.String>;
    readonly form: Schema.optional<Schema.String>;
    readonly required: Schema.optional<Schema.Boolean>;
    readonly value: Schema.NullOr<Schema.Union<readonly [Schema.DateTimeUtc, Schema.DateTimeZoned]>>;
    readonly open: Schema.Boolean;
}>;
/**
 * The props of a `DatePicker`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type DatePickerProps = typeof DatePickerProps.Type;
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
export declare const DatePickerChangeReason: Schema.Literals<readonly ["trigger-press", "escape-key", "outside-press", "focus-out", "day-press"]>;
/**
 * Why a `DatePicker` asks to open or close its popup.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type DatePickerChangeReason = typeof DatePickerChangeReason.Type;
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
export declare const DatePickerEvents: UiSchema.TaggedEnum<{
    readonly Picked: Schema.TaggedStruct<"Picked", {
        readonly date: Schema.NullOr<Schema.DateTimeUtc>;
    }>;
    readonly RequestedClose: Schema.TaggedStruct<"RequestedClose", {
        readonly reason: Schema.Literals<readonly ["trigger-press", "escape-key", "outside-press", "focus-out", "day-press"]>;
    }>;
    readonly RequestedMonth: Schema.TaggedStruct<"RequestedMonth", {
        readonly month: Schema.DateTimeUtc;
    }>;
    readonly RequestedOpen: Schema.TaggedStruct<"RequestedOpen", {
        readonly reason: Schema.Literals<readonly ["trigger-press", "escape-key", "outside-press", "focus-out", "day-press"]>;
    }>;
}>;
/**
 * What a `DatePicker` emits.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type DatePickerEvents = typeof DatePickerEvents.Type;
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
export declare const DatePicker: Component.Headless<{
    readonly side?: "bottom" | "inline-end" | "inline-start" | "left" | "right" | "top" | undefined;
    readonly align?: "center" | "end" | "start" | undefined;
    readonly sideOffset?: number | undefined;
    readonly alignOffset?: number | undefined;
    readonly collisionAvoidance?: {
        readonly side?: "flip" | "none" | "shift" | undefined;
        readonly align?: "flip" | "none" | "shift" | undefined;
        readonly fallbackAxisSide?: "end" | "none" | "start" | undefined;
    } | undefined;
    readonly collisionBoundary?: "clipping-ancestors" | {
        readonly id: string;
    } | {
        readonly x: number;
        readonly y: number;
        readonly width: number;
        readonly height: number;
    } | undefined;
    readonly collisionPadding?: number | {
        readonly top?: number | undefined;
        readonly right?: number | undefined;
        readonly bottom?: number | undefined;
        readonly left?: number | undefined;
    } | undefined;
    readonly sticky?: boolean | undefined;
    readonly arrowPadding?: number | undefined;
    readonly positionMethod?: "absolute" | "fixed" | undefined;
    readonly disableAnchorTracking?: boolean | undefined;
    readonly anchor?: string | {
        readonly x: number;
        readonly y: number;
        readonly width: number;
        readonly height: number;
    } | undefined;
    readonly topLayer?: boolean | undefined;
    readonly month: DateTime.Utc | DateTime.Zoned;
    readonly today: DateTime.Utc | DateTime.Zoned;
    readonly min?: DateTime.Utc | DateTime.Zoned | undefined;
    readonly max?: DateTime.Utc | DateTime.Zoned | undefined;
    readonly months?: number | undefined;
    readonly firstDayOfWeek?: 0 | 1 | 2 | 3 | 4 | 5 | 6 | undefined;
    readonly locale?: string | readonly string[] | undefined;
    readonly disabled?: boolean | undefined;
    readonly readOnly?: boolean | undefined;
    readonly name?: string | undefined;
    readonly form?: string | undefined;
    readonly required?: boolean | undefined;
    readonly value: DateTime.Utc | DateTime.Zoned | null;
    readonly open: boolean;
}, {
    readonly _tag: "Picked";
    readonly date: DateTime.Utc | null;
} | {
    readonly _tag: "RequestedClose";
    readonly reason: "day-press" | "escape-key" | "focus-out" | "outside-press" | "trigger-press";
} | {
    readonly _tag: "RequestedMonth";
    readonly month: DateTime.Utc;
} | {
    readonly _tag: "RequestedOpen";
    readonly reason: "day-press" | "escape-key" | "focus-out" | "outside-press" | "trigger-press";
}, {
    months: readonly [{
        month: DateTime.Utc;
        title: string;
        weeks: readonly (readonly DateTime.Utc[])[];
        heading: View.Part<string, [], never>;
        grid: View.Part<"table", [], never>;
        cell: (<B extends import("./internal/attributes.ts").Keyed<"td">>({ date, element }: {
            readonly element: B;
            readonly date: DateTime.DateTime;
        }) => ReturnType<B["attr"]>) & Pick<View.Part<"td", [date: DateTime.Utc], never>, "~R">;
        day: (<B extends import("./internal/attributes.ts").Keyed<"button">>({ date, element, unavailable }: {
            readonly element: B;
            readonly date: DateTime.DateTime;
            readonly unavailable?: boolean | undefined;
        }) => ReturnType<B["attr"]>) & Pick<View.Part<"button", [date: DateTime.Utc, key: string, unavailable: boolean, gridMonth: DateTime.Utc], never>, "~R">;
    }, ...{
        month: DateTime.Utc;
        title: string;
        weeks: readonly (readonly DateTime.Utc[])[];
        heading: View.Part<string, [], never>;
        grid: View.Part<"table", [], never>;
        cell: (<B extends import("./internal/attributes.ts").Keyed<"td">>({ date, element }: {
            readonly element: B;
            readonly date: DateTime.DateTime;
        }) => ReturnType<B["attr"]>) & Pick<View.Part<"td", [date: DateTime.Utc], never>, "~R">;
        day: (<B extends import("./internal/attributes.ts").Keyed<"button">>({ date, element, unavailable }: {
            readonly element: B;
            readonly date: DateTime.DateTime;
            readonly unavailable?: boolean | undefined;
        }) => ReturnType<B["attr"]>) & Pick<View.Part<"button", [date: DateTime.Utc, key: string, unavailable: boolean, gridMonth: DateTime.Utc], never>, "~R">;
    }[]];
    weekdays: readonly import("./internal/calendar.ts").CalendarWeekdayName[];
    root: View.Part<string, [], never>;
    previous: View.Part<"button", [], never>;
    next: View.Part<"button", [], never>;
    weekday: (<B extends import("./internal/attributes.ts").Keyed<"th">>({ element, index }: {
        readonly element: B;
        readonly index: number;
    }) => ReturnType<B["attr"]>) & Pick<View.Part<"th", [index: number], never>, "~R">;
    value: DateTime.Utc | null;
    inputValue: string;
    pattern: string;
    disabled: boolean;
    readOnly: boolean;
    required: boolean;
    open: boolean;
    side: "bottom" | "inline-end" | "inline-start" | "left" | "right" | "top";
    align: "center" | "end" | "start";
    input: (<B extends View.PartTarget<"input">>(element: B) => ReturnType<B["attr"]>) & Pick<View.Part<"input", [], never>, "~R">;
    trigger: View.Part<"button", [], never>;
    positioner: View.Part<"div", [], never>;
    popup: View.Part<"div", [], never>;
}, never, never, never, never, never, never>;
//# sourceMappingURL=DatePicker.d.ts.map
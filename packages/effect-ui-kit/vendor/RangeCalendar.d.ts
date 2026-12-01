import * as UiSchema from "@effect/ui/UiSchema";
import * as View from "@effect/ui/View";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import { type Keyed } from "./internal/attributes.ts";
/**
 * Props for a `RangeCalendar`.
 *
 * **Details**
 *
 * - `value`: the committed range, or `null`. Both ends are normalized with
 *   `DateTime.removeTime`, and a `start` after `end` is read in order.
 * - The rest are `Calendar`'s: `month`, `months`, `today`, `min`, `max`,
 *   `firstDayOfWeek`, `locale`, `disabled` and `readOnly`. A disabled or
 *   read-only range calendar sets no anchor and shows no preview.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const RangeCalendarProps: Schema.Struct<{
    readonly month: Schema.Union<readonly [Schema.DateTimeUtc, Schema.DateTimeZoned]>;
    readonly today: Schema.Union<readonly [Schema.DateTimeUtc, Schema.DateTimeZoned]>;
    readonly min: Schema.optional<Schema.Union<readonly [Schema.DateTimeUtc, Schema.DateTimeZoned]>>;
    readonly max: Schema.optional<Schema.Union<readonly [Schema.DateTimeUtc, Schema.DateTimeZoned]>>;
    readonly months: Schema.optional<Schema.Number>;
    readonly firstDayOfWeek: Schema.optional<Schema.Literals<readonly [0, 1, 2, 3, 4, 5, 6]>>;
    readonly locale: Schema.optional<Schema.Union<readonly [Schema.String, Schema.$Array<Schema.String>]>>;
    readonly disabled: Schema.optional<Schema.Boolean>;
    readonly readOnly: Schema.optional<Schema.Boolean>;
    readonly value: Schema.NullOr<Schema.Struct<{
        readonly start: Schema.Union<readonly [Schema.DateTimeUtc, Schema.DateTimeZoned]>;
        readonly end: Schema.Union<readonly [Schema.DateTimeUtc, Schema.DateTimeZoned]>;
    }>>;
}>;
/**
 * The props of a `RangeCalendar`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type RangeCalendarProps = typeof RangeCalendarProps.Type;
/**
 * Events emitted by `RangeCalendar`.
 *
 * **Details**
 *
 * - `Picked`: the second press of a range, with its midnight-UTC `start` and
 *   `end` in order.
 * - `RequestedMonth`: as `Calendar`'s.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const RangeCalendarEvents: UiSchema.TaggedEnum<{
    readonly Picked: Schema.TaggedStruct<"Picked", {
        readonly start: Schema.DateTimeUtc;
        readonly end: Schema.DateTimeUtc;
    }>;
    readonly RequestedMonth: Schema.TaggedStruct<"RequestedMonth", {
        readonly month: Schema.DateTimeUtc;
    }>;
}>;
/**
 * What a `RangeCalendar` emits.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type RangeCalendarEvents = typeof RangeCalendarEvents.Type;
/**
 * A headless range calendar grid. Call it with the consumer's `h`, the
 * `props`, `onEmit`, and a `view` closure that draws `Calendar`'s parts.
 *
 * **Details**
 *
 * The parts write what `Calendar`'s do, and these over any values the
 * consumer set:
 *
 * - `grid`: `aria-multiselectable="true"`
 * - `cell`: `aria-selected="true"` on every day of `value`, even during a
 *   preview
 * - `day`: the data attributes above
 *
 * History restore drops the range in progress.
 *
 * @stability experimental
 * @category components
 * @since 0.1.0
 */
export declare const RangeCalendar: import("@effect/ui/Component").Headless<{
    readonly month: DateTime.Utc | DateTime.Zoned;
    readonly today: DateTime.Utc | DateTime.Zoned;
    readonly min?: DateTime.Utc | DateTime.Zoned | undefined;
    readonly max?: DateTime.Utc | DateTime.Zoned | undefined;
    readonly months?: number | undefined;
    readonly firstDayOfWeek?: 0 | 1 | 2 | 3 | 4 | 5 | 6 | undefined;
    readonly locale?: string | readonly string[] | undefined;
    readonly disabled?: boolean | undefined;
    readonly readOnly?: boolean | undefined;
    readonly value: {
        readonly start: DateTime.Utc | DateTime.Zoned;
        readonly end: DateTime.Utc | DateTime.Zoned;
    } | null;
}, {
    readonly _tag: "Picked";
    readonly start: DateTime.Utc;
    readonly end: DateTime.Utc;
} | {
    readonly _tag: "RequestedMonth";
    readonly month: DateTime.Utc;
}, {
    weekdays: readonly import("./internal/calendar.ts").CalendarWeekdayName[];
    root: View.Part<string, [], never>;
    previous: View.Part<"button", [], never>;
    next: View.Part<"button", [], never>;
    weekday: (<B extends Keyed<"th">>({ element, index }: {
        readonly element: B;
        readonly index: number;
    }) => ReturnType<B["attr"]>) & Pick<View.Part<"th", [index: number], never>, "~R">;
    anchor: DateTime.Utc | null;
    months: readonly [{
        month: DateTime.Utc;
        title: string;
        weeks: readonly (readonly DateTime.Utc[])[];
        heading: View.Part<string, [], never>;
        grid: (<B extends View.PartTarget<"table">>(element: B) => ReturnType<B["attr"]>) & Pick<View.Part<"table", [], never>, "~R">;
        cell: (<B extends Keyed<"td">>({ date, element }: {
            readonly element: B;
            readonly date: DateTime.DateTime;
        }) => ReturnType<B["attr"]>) & Pick<View.Part<"td", [date: DateTime.Utc], never>, "~R">;
        day: (<B extends Keyed<"button">>({ date, element, unavailable }: {
            readonly element: B;
            readonly date: DateTime.DateTime;
            readonly unavailable?: boolean | undefined;
        }) => ReturnType<B["attr"]>) & Pick<View.Part<"button", [date: DateTime.Utc, inert: boolean], never>, "~R">;
    }, ...{
        month: DateTime.Utc;
        title: string;
        weeks: readonly (readonly DateTime.Utc[])[];
        heading: View.Part<string, [], never>;
        grid: (<B extends View.PartTarget<"table">>(element: B) => ReturnType<B["attr"]>) & Pick<View.Part<"table", [], never>, "~R">;
        cell: (<B extends Keyed<"td">>({ date, element }: {
            readonly element: B;
            readonly date: DateTime.DateTime;
        }) => ReturnType<B["attr"]>) & Pick<View.Part<"td", [date: DateTime.Utc], never>, "~R">;
        day: (<B extends Keyed<"button">>({ date, element, unavailable }: {
            readonly element: B;
            readonly date: DateTime.DateTime;
            readonly unavailable?: boolean | undefined;
        }) => ReturnType<B["attr"]>) & Pick<View.Part<"button", [date: DateTime.Utc, inert: boolean], never>, "~R">;
    }[]];
}, never, never, never, never, never, never>;
//# sourceMappingURL=RangeCalendar.d.ts.map
import type * as Component from "@effect/ui/Component";
import * as UiSchema from "@effect/ui/UiSchema";
import * as View from "@effect/ui/View";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import { type Keyed } from "./internal/attributes.ts";
import { type CalendarWeekdayName } from "./internal/calendar.ts";
/**
 * Short and long localized names for a day of the week in `Calendar`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type CalendarWeekday = CalendarWeekdayName;
/**
 * Props for a `Calendar`.
 *
 * **Details**
 *
 * - `value`: the selected date, or `null` for none. Normalized with
 *   `DateTime.removeTime`.
 * - `month`: any date in the first month to display. Controlled so
 *   consumers can jump to a month and load its availability.
 * - `months`: how many consecutive months to show, a positive integer.
 *   Defaults to `1`.
 * - `today`: the current day, passed as a prop so `init` stays pure and
 *   server HTML matches the client. Prefer `DateTime.nowInCurrentZone` or
 *   another zoned `DateTime`.
 * - `min` and `max`: optional inclusive date bounds. Days outside the range
 *   are natively `disabled` and keyboard focus clamps to the bounds.
 * - `firstDayOfWeek`: `0` (Sunday) to `6` (Saturday). Defaults to the
 *   locale's first day via `Intl.Locale#getWeekInfo` (including a `-u-fw-`
 *   extension), or Monday (`1`) when unavailable.
 * - `locale`: BCP 47 locale tag or tags for month titles, weekday names and
 *   day labels, which always use the Gregorian calendar of the grid. Defaults
 *   to the runtime's default locale.
 * - `disabled`: disables every button and suppresses all interaction.
 * - `readOnly`: allows focus, keyboard navigation and month requests while
 *   suppressing `Picked`.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const CalendarProps: Schema.Struct<{
    readonly month: Schema.Union<readonly [Schema.DateTimeUtc, Schema.DateTimeZoned]>;
    readonly today: Schema.Union<readonly [Schema.DateTimeUtc, Schema.DateTimeZoned]>;
    readonly min: Schema.optional<Schema.Union<readonly [Schema.DateTimeUtc, Schema.DateTimeZoned]>>;
    readonly max: Schema.optional<Schema.Union<readonly [Schema.DateTimeUtc, Schema.DateTimeZoned]>>;
    readonly months: Schema.optional<Schema.Number>;
    readonly firstDayOfWeek: Schema.optional<Schema.Literals<readonly [0, 1, 2, 3, 4, 5, 6]>>;
    readonly locale: Schema.optional<Schema.Union<readonly [Schema.String, Schema.$Array<Schema.String>]>>;
    readonly disabled: Schema.optional<Schema.Boolean>;
    readonly readOnly: Schema.optional<Schema.Boolean>;
    readonly value: Schema.NullOr<Schema.Union<readonly [Schema.DateTimeUtc, Schema.DateTimeZoned]>>;
}>;
/**
 * The props of a `Calendar`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type CalendarProps = typeof CalendarProps.Type;
/**
 * Events emitted by `Calendar`.
 *
 * **Details**
 *
 * - `Picked`: emitted when the user presses an enabled, available day while
 *   not `readOnly`. Carries the normalized midnight-UTC `date`.
 * - `RequestedMonth`: emitted when the user presses `previous` or `next` or
 *   navigates with the keyboard outside the shown months. Carries the
 *   normalized first day of the requested first `month`.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const CalendarEvents: UiSchema.TaggedEnum<{
    readonly Picked: Schema.TaggedStruct<"Picked", {
        readonly date: Schema.DateTimeUtc;
    }>;
    readonly RequestedMonth: Schema.TaggedStruct<"RequestedMonth", {
        readonly month: Schema.DateTimeUtc;
    }>;
}>;
/**
 * What a `Calendar` emits.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type CalendarEvents = typeof CalendarEvents.Type;
/**
 * A headless calendar. Call it with the consumer's `h`, the `props`,
 * `onEmit`, and a `view` closure that draws `root`, `previous`, `next`,
 * `weekday`, and each entry of `months`: its `heading`, `grid`, `cell` and
 * `day`.
 *
 * **Details**
 *
 * The parts object also exposes `weekdays`, and each entry of `months` its
 * `month`, `title` and `weeks`.
 *
 * Each part's owned attributes win over values the consumer set on the
 * builder before applying the part, including attributes a state leaves
 * absent:
 *
 * - `root`: `tabindex="-1"`, `data-disabled` and `data-readonly`
 * - `heading`: `id`, `aria-live="polite"`, `data-disabled` and `data-readonly`
 * - `previous`, `next`: `type="button"`, `disabled`, `aria-disabled` and
 *   `data-disabled` (plus a fallback `aria-label` when the button has no
 *   accessible name)
 * - `grid`: `role="grid"`, `aria-labelledby` (appending the heading's id),
 *   `aria-disabled`, `aria-readonly`, `data-disabled` and `data-readonly`
 * - `weekday`: `scope="col"` and `abbr`
 * - `cell`: `role="gridcell"` and `aria-selected`
 * - `day`: `type="button"`, `tabindex`, `disabled`, `aria-label`,
 *   `aria-disabled`, `aria-current`, `data-selected`, `data-today`,
 *   `data-outside-month`, `data-unavailable`, `data-disabled` and
 *   `data-focused`
 *
 * `weekday` throws when `index` is not an integer between `0` and `6`.
 *
 * History restore saves nothing of the calendar's transient focus state:
 * after Back, forward or a reload it starts from `init`.
 *
 * @stability experimental
 * @category components
 * @since 0.1.0
 */
export declare const Calendar: Component.Headless<{
    readonly month: DateTime.Utc | DateTime.Zoned;
    readonly today: DateTime.Utc | DateTime.Zoned;
    readonly min?: DateTime.Utc | DateTime.Zoned | undefined;
    readonly max?: DateTime.Utc | DateTime.Zoned | undefined;
    readonly months?: number | undefined;
    readonly firstDayOfWeek?: 0 | 1 | 2 | 3 | 4 | 5 | 6 | undefined;
    readonly locale?: string | readonly string[] | undefined;
    readonly disabled?: boolean | undefined;
    readonly readOnly?: boolean | undefined;
    readonly value: DateTime.Utc | DateTime.Zoned | null;
}, {
    readonly _tag: "Picked";
    readonly date: DateTime.Utc;
} | {
    readonly _tag: "RequestedMonth";
    readonly month: DateTime.Utc;
}, {
    months: readonly [{
        month: DateTime.Utc;
        title: string;
        weeks: readonly (readonly DateTime.Utc[])[];
        heading: View.Part<string, [], never>;
        grid: View.Part<"table", [], never>;
        cell: (<B extends Keyed<"td">>({ date, element }: {
            readonly element: B;
            readonly date: DateTime.DateTime;
        }) => ReturnType<B["attr"]>) & Pick<View.Part<"td", [date: DateTime.Utc], never>, "~R">;
        day: (<B extends Keyed<"button">>({ date, element, unavailable }: {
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
        cell: (<B extends Keyed<"td">>({ date, element }: {
            readonly element: B;
            readonly date: DateTime.DateTime;
        }) => ReturnType<B["attr"]>) & Pick<View.Part<"td", [date: DateTime.Utc], never>, "~R">;
        day: (<B extends Keyed<"button">>({ date, element, unavailable }: {
            readonly element: B;
            readonly date: DateTime.DateTime;
            readonly unavailable?: boolean | undefined;
        }) => ReturnType<B["attr"]>) & Pick<View.Part<"button", [date: DateTime.Utc, key: string, unavailable: boolean, gridMonth: DateTime.Utc], never>, "~R">;
    }[]];
    weekdays: readonly CalendarWeekdayName[];
    root: View.Part<string, [], never>;
    previous: View.Part<"button", [], never>;
    next: View.Part<"button", [], never>;
    weekday: (<B extends Keyed<"th">>({ element, index }: {
        readonly element: B;
        readonly index: number;
    }) => ReturnType<B["attr"]>) & Pick<View.Part<"th", [index: number], never>, "~R">;
}, never, never, never, never, never, never>;
//# sourceMappingURL=Calendar.d.ts.map
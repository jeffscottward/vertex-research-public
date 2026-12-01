import * as Command from "@effect/ui/Command";
import * as HtmlCommand from "@effect/ui/html/HtmlCommand";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import { type Locale } from "./number.ts";
export declare const CalendarDate: Schema.Union<readonly [Schema.DateTimeUtc, Schema.DateTimeZoned]>;
export declare const CalendarLocale: Schema.Union<readonly [Schema.String, Schema.$Array<Schema.String>]>;
declare const CalendarWeekdayNumber: Schema.Literals<readonly [0, 1, 2, 3, 4, 5, 6]>;
export type CalendarWeekdayNumber = typeof CalendarWeekdayNumber.Type;
export interface CalendarWeekdayName {
    readonly short: string;
    readonly long: string;
}
export declare const CalendarGridKey: Schema.Literals<readonly ["previousDay", "nextDay", "previousWeek", "nextWeek", "startOfWeek", "endOfWeek", "previousMonth", "nextMonth", "previousYear", "nextYear"]>;
export type CalendarGridKey = typeof CalendarGridKey.Type;
export declare const CalendarGridPropsFields: {
    readonly month: Schema.Union<readonly [Schema.DateTimeUtc, Schema.DateTimeZoned]>;
    readonly today: Schema.Union<readonly [Schema.DateTimeUtc, Schema.DateTimeZoned]>;
    readonly min: Schema.optional<Schema.Union<readonly [Schema.DateTimeUtc, Schema.DateTimeZoned]>>;
    readonly max: Schema.optional<Schema.Union<readonly [Schema.DateTimeUtc, Schema.DateTimeZoned]>>;
    readonly months: Schema.optional<Schema.Number>;
    readonly firstDayOfWeek: Schema.optional<Schema.Literals<readonly [0, 1, 2, 3, 4, 5, 6]>>;
    readonly locale: Schema.optional<Schema.Union<readonly [Schema.String, Schema.$Array<Schema.String>]>>;
    readonly disabled: Schema.optional<Schema.Boolean>;
    readonly readOnly: Schema.optional<Schema.Boolean>;
};
export declare const CalendarGridModel: Schema.Struct<{
    readonly focusedDay: Schema.NullOr<Schema.DateTimeUtc>;
    readonly focused: Schema.Boolean;
    readonly shownMonth: Schema.DateTimeUtc;
    readonly shownMonths: Schema.Number;
    readonly pendingFocus: Schema.NullOr<Schema.DateTimeUtc>;
    readonly pickedDay: Schema.NullOr<Schema.DateTimeUtc>;
    readonly rtl: Schema.Boolean;
}>;
export type CalendarGridModel = typeof CalendarGridModel.Type;
type CalendarGridPhase = Pick<CalendarGridModel, "focusedDay" | "focused" | "pendingFocus"> & {
    readonly shouldFocus: boolean;
};
export declare const CalendarDayRef: import("@effect/ui/Renderer").Ref<HTMLButtonElement>;
export declare const toDay: (date: DateTime.DateTime) => DateTime.Utc;
export declare const normalizeOptional: (date: DateTime.DateTime | null | undefined) => DateTime.Utc | null;
export declare const startOfMonth: (date: DateTime.DateTime) => DateTime.Utc;
export declare const addMonths: (date: DateTime.Utc, months: number) => DateTime.Utc;
export declare const monthCount: (months: number | undefined) => number;
export declare const dateKey: (date: DateTime.Utc) => string;
export declare const sameDay: (a: DateTime.Utc, b: DateTime.Utc) => boolean;
export declare const sameMonth: (a: DateTime.Utc, b: DateTime.Utc) => boolean;
export declare const isOutOfRange: (date: DateTime.Utc, min: DateTime.Utc | null, max: DateTime.Utc | null) => boolean;
interface CalendarWindow {
    readonly monthStart: DateTime.Utc;
    readonly months: number;
}
export declare const inWindow: (window: CalendarWindow, date: DateTime.Utc) => boolean;
export declare const isCopy: (window: CalendarWindow, gridMonth: DateTime.Utc, date: DateTime.Utc) => boolean;
export declare const canStepMonth: ({ lastMonth, max, min, monthStart }: FocusContext, months: -1 | 1) => boolean;
export declare const focusDay: (date: DateTime.Utc) => Command.Issued<import("@effect/ui/Component").Noop, never, HtmlCommand.Found, "Effect", never>;
export declare const formatterOf: (locale: Locale, options: Intl.DateTimeFormatOptions) => Intl.DateTimeFormat;
export declare const firstDayOfWeek: (locale: Locale) => CalendarWeekdayNumber;
export declare const weeksOfMonth: (monthStart: DateTime.Utc, weekStartsOn: CalendarWeekdayNumber) => ReadonlyArray<ReadonlyArray<DateTime.Utc>>;
export declare const weekdayNames: (locale: Locale, weekStartsOn: CalendarWeekdayNumber) => ReadonlyArray<CalendarWeekdayName>;
export declare const formatMonthTitle: (monthStart: DateTime.Utc, locale: Locale) => string;
export declare const fullDateFormatter: (locale: Locale) => Intl.DateTimeFormat;
export declare const gridKeyOf: (key: string, shift: boolean, rtl: boolean) => CalendarGridKey | undefined;
export declare const moveDate: (date: DateTime.Utc, move: CalendarGridKey, weekStartsOn: CalendarWeekdayNumber, min: DateTime.Utc | null, max: DateTime.Utc | null) => DateTime.Utc;
interface FocusContext extends CalendarWindow {
    readonly lastMonth: DateTime.Utc;
    readonly weekStartsOn: CalendarWeekdayNumber;
    readonly preferred: DateTime.Utc | null;
    readonly today: DateTime.Utc;
    readonly min: DateTime.Utc | null;
    readonly max: DateTime.Utc | null;
}
export declare const syncMonthPhase: (model: CalendarGridModel, context: FocusContext) => CalendarGridPhase;
export declare const tabStopOf: (focusedDay: DateTime.Utc | null, picked: DateTime.Utc | null, context: FocusContext) => DateTime.Utc | null;
export {};
//# sourceMappingURL=calendar.d.ts.map
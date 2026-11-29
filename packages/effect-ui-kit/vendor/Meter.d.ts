import * as Schema from "effect/Schema";
/**
 * Props for the value of a `Meter`.
 *
 * **Details**
 *
 * - `value`: the measurement, between `min` and `max`. Required: the
 *   consumer owns it. A value outside the range is clamped to it, and
 *   `NaN` counts as `min`.
 * - `min` and `max`: the range, `0` and `100` by default.
 * - `valueText`: the text that describes the value, as the root's
 *   `aria-valuetext` and as what `value` shows. Left out, it is the
 *   percentage, rounded to a whole number, as `"40%"`, the same on the
 *   server and in the browser. Build your own text, such as
 *   `"12 of 16 GB"`, in the view from your Model.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const MeterProps: Schema.Struct<{
    readonly value: Schema.Number;
    readonly min: Schema.optional<Schema.Number>;
    readonly max: Schema.optional<Schema.Number>;
    readonly valueText: Schema.optional<Schema.String>;
}>;
/**
 * The props of a `Meter`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type MeterProps = typeof MeterProps.Type;
/**
 * A headless meter. Call it with the consumer's `h`, the `props`, and a
 * `view` closure that draws the root with `meter.root(h.div)`, usually with
 * a label, the value and a track holding the indicator inside it.
 *
 * **Details**
 *
 * The parts also return:
 *
 * - `percentage`: the value's share of the range, from 0 to 100
 * - `valueText`: the text `value` shows
 *
 * The meter's own attributes win over the ones the consumer set on the
 * builder before the part:
 *
 * - `root`: `role`, `aria-valuemin`, `aria-valuemax`, `aria-valuenow`
 *   (the clamped value) and `aria-valuetext`. `aria-labelledby` is a
 *   token list: the label's id is added to the consumer's own.
 * - `label`: `id` and `role="presentation"`
 * - `value`: `aria-hidden="true"`, as the root already reports the value
 *
 * A part writes them when it is applied, so an attribute the consumer
 * chains after the part is the consumer's to answer for. The indicator's
 * width and the root's hidden span are added when the element is built,
 * after everything the consumer chained.
 *
 * @stability experimental
 * @category components
 * @since 0.1.0
 */
export declare const Meter: import("@effect/ui/Component").Headless<{
    readonly value: number;
    readonly min?: number | undefined;
    readonly max?: number | undefined;
    readonly valueText?: string | undefined;
}, never, {
    percentage: number;
    valueText: string;
    root: import("@effect/ui/View").Part<"div", [], never>;
    label: import("@effect/ui/View").Part<"span", [], never>;
    value: import("@effect/ui/View").Part<"span", [], never>;
    track: import("@effect/ui/View").Part<"div", [], never>;
    indicator: import("@effect/ui/View").Part<"div", [], never>;
}, never, never, never, never, never, never>;
//# sourceMappingURL=Meter.d.ts.map
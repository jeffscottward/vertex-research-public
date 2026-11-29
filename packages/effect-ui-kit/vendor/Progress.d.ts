import * as Schema from "effect/Schema";
/**
 * Props for the value of a `Progress`.
 *
 * **Details**
 *
 * - `value`: how far the task has got, between `min` and `max`.
 *   Required: the consumer owns it. `null`, or a number that isn't
 *   finite, means the progress is unknown (indeterminate). A value
 *   outside the range is clamped to it.
 * - `min` and `max`: the range, `0` and `100` by default.
 * - `valueText`: the text that describes the value, as the root's
 *   `aria-valuetext` and as what `value` shows, in every state. Left out,
 *   it is the percentage, rounded to a whole number, as `"40%"`, the same
 *   on the server and in the browser. While indeterminate without `valueText`,
 *   `aria-valuetext` is omitted and `value` shows nothing. Build your own
 *   text, such as `"3 of 5 files"`, in the view from your Model.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const ProgressProps: Schema.Struct<{
    readonly value: Schema.NullOr<Schema.Number>;
    readonly min: Schema.optional<Schema.Number>;
    readonly max: Schema.optional<Schema.Number>;
    readonly valueText: Schema.optional<Schema.String>;
}>;
/**
 * The props of a `Progress`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type ProgressProps = typeof ProgressProps.Type;
/**
 * Where the task is: `"progressing"` below `max`, `"complete"` at
 * `max`, and `"indeterminate"` while the value is unknown.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type ProgressStatus = "indeterminate" | "progressing" | "complete";
/**
 * A headless progress bar. Call it with the consumer's `h`, the `props`,
 * and a `view` closure that draws the root with `progress.root(h.div)`, usually
 * with a label, the value and a track holding the indicator inside it.
 *
 * **Details**
 *
 * The parts also return:
 *
 * - `status`: a `ProgressStatus`
 * - `percentage`: the value's share of the range, from 0 to 100, or
 *   `null` while indeterminate
 * - `valueText`: the text `value` shows, or `undefined` when it shows
 *   none
 *
 * The progress bar's own attributes win over the ones the consumer set on
 * the builder before the part, including the ones a state leaves absent:
 *
 * - `root`: `role`, `aria-valuemin`, `aria-valuemax`, `aria-valuenow`
 *   (absent while indeterminate) and `aria-valuetext` (absent while
 *   indeterminate without `valueText`). `aria-labelledby` is a token
 *   list: the label's id is added to the consumer's own.
 * - `label`: `id` and `role="presentation"`
 * - `value`: `aria-hidden="true"`, as the root already reports the value
 * - every part: the data attributes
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
export declare const Progress: import("@effect/ui/Component").Headless<{
    readonly value: number | null;
    readonly min?: number | undefined;
    readonly max?: number | undefined;
    readonly valueText?: string | undefined;
}, never, {
    status: ProgressStatus;
    percentage: number | null;
    valueText: string | undefined;
    root: import("@effect/ui/View").Part<"div", [], never>;
    label: import("@effect/ui/View").Part<"span", [], never>;
    value: import("@effect/ui/View").Part<"span", [], never>;
    track: import("@effect/ui/View").Part<"div", [], never>;
    indicator: import("@effect/ui/View").Part<"div", [], never>;
}, never, never, never, never, never, never>;
//# sourceMappingURL=Progress.d.ts.map
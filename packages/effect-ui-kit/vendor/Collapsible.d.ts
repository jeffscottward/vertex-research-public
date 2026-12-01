import * as UiSchema from "@effect/ui/UiSchema";
import * as View from "@effect/ui/View";
import * as Schema from "effect/Schema";
/**
 * Controls whether the panel is open and how it stays in the page while
 * closed.
 *
 * **Details**
 *
 * - `open`: whether the panel shows. Required: the consumer owns it.
 * - `disabled`: the trigger gets the native `disabled`, and neither a press
 *   nor a find-in-page match emits `Toggled`.
 * - `keepMounted`: `true` keeps the closed panel in the page with `hidden`.
 *   `"css"` keeps it in the page with `data-closed` and no `hidden`, so CSS
 *   decides whether it shows.
 * - `hiddenUntilFound`: the closed panel stays in the page as
 *   `hidden="until-found"`, so find-in-page can reveal it. It wins over
 *   `keepMounted`.
 * - `holdExit`: a closed panel stays in its ending state while this is `true`,
 *   for an exit animation that the consumer runs itself. Set it back to
 *   `false` once that animation ends, and the panel closes and the collapsible
 *   emits `Settled`.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const CollapsibleProps: Schema.Struct<{
    readonly open: Schema.Boolean;
    readonly disabled: Schema.optional<Schema.Boolean>;
    readonly keepMounted: Schema.optional<Schema.Union<readonly [Schema.Boolean, Schema.Literal<"css">]>>;
    readonly hiddenUntilFound: Schema.optional<Schema.Boolean>;
    readonly holdExit: Schema.optional<Schema.Boolean>;
}>;
/**
 * The props of a `Collapsible`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type CollapsibleProps = typeof CollapsibleProps.Type;
/**
 * Why a collapsible asks to open or close: a press on its trigger, or a
 * find-in-page match in its hidden panel.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const CollapsibleToggleReason: Schema.Literals<readonly ["trigger-press", "find-in-page"]>;
/**
 * Why a collapsible asks to open or close.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type CollapsibleToggleReason = typeof CollapsibleToggleReason.Type;
/**
 * `Toggled` asks for the value in `open`, with the reason. Store it and pass it
 * back as the `open` prop. `Settled` reports that the transitions and
 * animations of an open or a close finished.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const CollapsibleEvents: UiSchema.TaggedEnum<{
    readonly Settled: Schema.TaggedStruct<"Settled", {
        readonly open: Schema.Boolean;
    }>;
    readonly Toggled: Schema.TaggedStruct<"Toggled", {
        readonly open: Schema.Boolean;
        readonly reason: Schema.Literals<readonly ["trigger-press", "find-in-page"]>;
    }>;
}>;
/**
 * What a `Collapsible` emits.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type CollapsibleEvents = typeof CollapsibleEvents.Type;
/**
 * Where a panel is in its open or close transition: `starting` for the first
 * frame after it opens, `ending` while it closes, and `null` otherwise.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type CollapsibleTransitionStatus = "starting" | "ending" | null;
/**
 * A headless collapsible. Call it with the consumer's `h` and a `view` closure
 * that draws the trigger with `collapsible.trigger` and the panel with
 * `collapsible.panel`, usually inside `collapsible.root`.
 *
 * **Details**
 *
 * The parts also return plain values for markup that depends on them: `open`,
 * `disabled`, `mounted` (the panel shows, through its exit transition) and
 * `transitionStatus`.
 *
 * Each part's attributes win over the ones the consumer set on the builder it
 * passes in, including the ones a state leaves absent: the data attributes on
 * every part; on the trigger `type`, `disabled`, `aria-disabled`, which it
 * removes, `aria-expanded` and `aria-controls`, which it sets only while the
 * panel is open; on the panel `hidden`, and `inert` while closing. The panel
 * keeps a consumer `id` and gets a generated one otherwise; the trigger's
 * `aria-controls` always points at the panel's final `id`, even when built
 * before the panel, wrapped with `forward`, or rendered without `root`. The
 * panel's CSS variables, and the `animation-name` and durations it overrides
 * to skip an animation, are added after the consumer's inline style. A
 * handler the consumer adds to a part runs after the collapsible's own.
 *
 * On the server and on a host that doesn't run mounts, a panel that opens
 * stays at `data-starting-style`, and one that closes stays in the page.
 *
 * History restore saves nothing of it: after Back, forward or a reload it
 * starts from `init`.
 *
 * @stability experimental
 * @category components
 * @since 0.1.0
 */
export declare const Collapsible: import("@effect/ui/Component").Headless<{
    readonly open: boolean;
    readonly disabled?: boolean | undefined;
    readonly keepMounted?: "css" | boolean | undefined;
    readonly hiddenUntilFound?: boolean | undefined;
    readonly holdExit?: boolean | undefined;
}, {
    readonly _tag: "Settled";
    readonly open: boolean;
} | {
    readonly _tag: "Toggled";
    readonly open: boolean;
    readonly reason: "find-in-page" | "trigger-press";
}, {
    open: boolean;
    disabled: boolean;
    mounted: boolean;
    transitionStatus: CollapsibleTransitionStatus;
    root: View.Part<string, [], never>;
    trigger: View.Part<"button", [], never>;
    panel: (<B extends View.PartTarget<string>>(element: B) => ReturnType<B["attr"]> | undefined) & Pick<View.Part<string, [id: string], never>, "~R">;
}, never, never, never, never, never, never>;
//# sourceMappingURL=Collapsible.d.ts.map
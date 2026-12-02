import * as UiSchema from "@effect/ui/UiSchema";
import * as View from "@effect/ui/View";
import * as Schema from "effect/Schema";
import { type CollapsibleTransitionStatus } from "./Collapsible.ts";
/**
 * The axis an accordion's items are laid out along.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const AccordionOrientation: Schema.Literals<readonly ["vertical", "horizontal"]>;
/**
 * The axis an accordion's items are laid out along.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type AccordionOrientation = typeof AccordionOrientation.Type;
/**
 * Controls which items are open and how closed panels stay in the page.
 *
 * **Details**
 *
 * - `value`: the values of the open items. Required: the consumer owns it.
 * - `multiple`: lets several items be open at once. Off by default, so
 *   opening an item closes the others.
 * - `disabled`: disables every item.
 * - `keepMounted`: closed panels stay in the page, with `hidden`. An item's
 *   own `keepMounted` wins.
 * - `hiddenUntilFound`: closed panels stay in the page as
 *   `hidden="until-found"`, so find-in-page can reveal them. It wins over
 *   `keepMounted`. An item's own `hiddenUntilFound` wins.
 * - `orientation`: written as `data-orientation` on every part, for styling.
 *   `"vertical"` by default. It doesn't change the keyboard.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const AccordionProps: Schema.Struct<{
    readonly value: Schema.$Array<Schema.String>;
    readonly multiple: Schema.optional<Schema.Boolean>;
    readonly disabled: Schema.optional<Schema.Boolean>;
    readonly keepMounted: Schema.optional<Schema.Boolean>;
    readonly hiddenUntilFound: Schema.optional<Schema.Boolean>;
    readonly orientation: Schema.optional<Schema.Literals<readonly ["vertical", "horizontal"]>>;
}>;
/**
 * The props of an `Accordion`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type AccordionProps = typeof AccordionProps.Type;
/**
 * What an accordion emits.
 *
 * **Details**
 *
 * - `Toggled`: the accordion's value the user asked for, with the reason.
 *   Opening an item gives `[value]`, and closing it gives `[]`. With
 *   `multiple`, the item's value is added at the end or removed. Store it and
 *   pass it back as the `value` prop. A disabled accordion or item emits
 *   nothing.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const AccordionEvents: UiSchema.TaggedEnum<{
    readonly Toggled: Schema.TaggedStruct<"Toggled", {
        readonly value: Schema.$Array<Schema.String>;
        readonly reason: Schema.Literals<readonly ["trigger-press", "find-in-page"]>;
    }>;
}>;
/**
 * What an `Accordion` emits.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type AccordionEvents = typeof AccordionEvents.Type;
/**
 * A headless accordion. Call it with the consumer's `h`, the `props`, an
 * `onEmit` for `Toggled`, and a `view` closure that draws the root with
 * `accordion.root(h.div)` and, inside it, one `AccordionItem` for each item.
 *
 * **Details**
 *
 * The parts also return `value`, `disabled`, `multiple` and `orientation`,
 * resolved, for markup that depends on them.
 *
 * The root numbers the `AccordionItem`s it holds in the order it draws them,
 * and passes each its position as `index` unless the item has one. An item
 * the root can't see, such as one drawn by another component's view, keeps
 * the `index` its caller gives it.
 *
 * The root's `data-orientation` and `data-disabled` win over the consumer's,
 * including when `disabled` leaves the attribute absent. A part writes them
 * when it is applied, so an attribute the consumer chains after the part is
 * the consumer's to answer for.
 *
 * The accordion shares `{ value, disabled, keepMounted, hiddenUntilFound,
 * orientation }` with the components in its `view` closure, which is how an
 * `AccordionItem` inside reads it, and an item asks it to open or close
 * with a `ToggledItem` message.
 *
 * @stability experimental
 * @category components
 * @since 0.1.0
 */
export declare const Accordion: import("@effect/ui/Component").Headless<{
    readonly value: readonly string[];
    readonly multiple?: boolean | undefined;
    readonly disabled?: boolean | undefined;
    readonly keepMounted?: boolean | undefined;
    readonly hiddenUntilFound?: boolean | undefined;
    readonly orientation?: "horizontal" | "vertical" | undefined;
}, {
    readonly _tag: "Toggled";
    readonly value: readonly string[];
    readonly reason: "find-in-page" | "trigger-press";
}, {
    value: readonly string[];
    disabled: boolean;
    multiple: boolean;
    orientation: "horizontal" | "vertical";
    root: View.Part<"div", [], never>;
}, never, {
    readonly _tag: "ToggledItem";
    readonly item: string;
    readonly open: boolean;
    readonly reason: "find-in-page" | "trigger-press";
}, import("@effect/ui/Component").Shared<"Accordion">, {
    readonly value: readonly string[];
    readonly disabled: boolean;
    readonly keepMounted: boolean;
    readonly hiddenUntilFound: boolean;
    readonly orientation: "horizontal" | "vertical";
}, never, never>;
/**
 * Controls one item of an accordion.
 *
 * **Details**
 *
 * - `value`: the item's value, which the accordion's `value` lists while the
 *   item is open. Required, and unique within its accordion.
 * - `index`: the item's position among the accordion's items, written as
 *   `data-index` on every part of the item. Left out, the accordion's root
 *   gives the item its position in the order the root draws its items, so a
 *   reordered list renumbers itself. Give it only for an item the root can't
 *   see, such as one drawn by another component's view.
 * - `disabled`: disables this item. A disabled accordion disables every item.
 * - `keepMounted` and `hiddenUntilFound`: as the accordion's, for this item's
 *   panel. Left out, the item follows the accordion.
 * - `holdExit`: a closed panel stays in its ending state while this is
 *   `true`, for an exit animation that the consumer runs itself. Set it back to
 *   `false` once that animation ends, and the panel closes and the item emits
 *   `Settled`.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const AccordionItemProps: Schema.Struct<{
    readonly value: Schema.String;
    readonly index: Schema.optional<Schema.Number>;
    readonly disabled: Schema.optional<Schema.Boolean>;
    readonly keepMounted: Schema.optional<Schema.Boolean>;
    readonly hiddenUntilFound: Schema.optional<Schema.Boolean>;
    readonly holdExit: Schema.optional<Schema.Boolean>;
}>;
/**
 * The props of an `AccordionItem`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type AccordionItemProps = typeof AccordionItemProps.Type;
/**
 * What an accordion item emits.
 *
 * **Details**
 *
 * - `Toggled`: the user asked to open or close this item, with the reason.
 *   The accordion's `Toggled` carries the value to store, so an item's
 *   `onEmit` is optional.
 * - `Settled`: the transitions and animations of the panel's open or close
 *   finished.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const AccordionItemEvents: UiSchema.TaggedEnum<{
    readonly Settled: Schema.TaggedStruct<"Settled", {
        readonly open: Schema.Boolean;
    }>;
    readonly Toggled: Schema.TaggedStruct<"Toggled", {
        readonly open: Schema.Boolean;
        readonly reason: Schema.Literals<readonly ["trigger-press", "find-in-page"]>;
    }>;
}>;
/**
 * What an `AccordionItem` emits.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type AccordionItemEvents = typeof AccordionItemEvents.Type;
/**
 * A headless item of an `Accordion`, built on `Collapsible`. Call it with the
 * consumer's `h`, a `key`, the `props`, and a `view` closure that draws the
 * root with `item.root(h.div)` and, inside it, the heading with
 * `item.header(h.h3)` around `item.trigger(h.button)`, and the panel with
 * `item.panel(h.div)`. It only renders inside an `Accordion`'s `view`
 * closure.
 *
 * **Details**
 *
 * The parts also return plain values for markup that depends on them:
 * `value`, `index`, `open`, `disabled`, `orientation`, `mounted` (the panel
 * shows, through its exit transition) and `transitionStatus`.
 *
 * Each part's attributes win over the ones the consumer set on the builder it
 * passes in, including the ones a state leaves absent: the data attributes on
 * every part; on the trigger `id`, `type`, `disabled`, `aria-disabled`,
 * which it removes, `aria-expanded` and `aria-controls`, which it sets only
 * while the panel is open; on the panel `role="region"`, `aria-labelledby`
 * (merging the trigger's `id` with any the consumer set), `hidden`, and
 * `inert` while closing. The item's root links whichever trigger it holds
 * regardless of build order, and adds no label when it holds none. The
 * trigger and the panel keep a consumer `id` and get a generated one
 * otherwise. The panel's CSS variables are added after the consumer's inline
 * style. A handler the consumer adds to a part runs after the item's own.
 *
 * On the server and on a host that doesn't run mounts, a panel that opens
 * stays at `data-starting-style`, and one that closes stays in the page.
 *
 * @stability experimental
 * @category components
 * @since 0.1.0
 */
export declare const AccordionItem: import("@effect/ui/Component").Headless<{
    readonly value: string;
    readonly index?: number | undefined;
    readonly disabled?: boolean | undefined;
    readonly keepMounted?: boolean | undefined;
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
    value: string;
    index: number | undefined;
    open: boolean;
    disabled: boolean;
    orientation: "horizontal" | "vertical";
    mounted: boolean;
    transitionStatus: CollapsibleTransitionStatus;
    root: (<B extends View.PartTarget<"div">>(element: B) => ReturnType<B["attr"]>) & Pick<View.Part<"div", [], never>, "~R">;
    header: View.Part<"h1" | "h2" | "h3" | "h4" | "h5" | "h6", [], never>;
    trigger: (<B extends View.PartTarget<"button">>(element: B) => ReturnType<B["attr"]>) & Pick<View.Part<"button", [id: string], never>, "~R">;
    panel: (<B extends View.PartTarget<"div">>(element: B) => ReturnType<B["attr"]> | undefined) & Pick<View.Part<"div", [], never>, "~R">;
}, import("@effect/ui/Component").Shared<"Accordion">, never, never, never, never, never>;
//# sourceMappingURL=Accordion.d.ts.map
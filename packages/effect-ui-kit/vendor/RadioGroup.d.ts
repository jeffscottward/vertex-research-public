/**
 * A controlled group of radio buttons. Pass the selected value as `value`,
 * the group's options as `items`, and update `value` when the group emits
 * `Picked`. Your view supplies the markup; the component owns roving focus,
 * arrow-key navigation, ARIA and data attributes, indicator transitions and
 * the form field.
 *
 * `RadioGroup` is a headless component: it keeps the highlighted radio and
 * the indicator transitions, and moves focus with a Command.
 *
 * **Anatomy**
 *
 * | Part        | Element                                          |
 * | :---------- | :----------------------------------------------- |
 * | `root`      | `<div role="radiogroup">`                        |
 * | `radio`     | `<button role="radio">` for each item            |
 * | `indicator` | `<span>` inside a radio, shown while it's picked |
 *
 * `root` takes the consumer's builder and returns it; `radio` and
 * `indicator` take an options object with `element` and `value` (and
 * `keepMounted` on `indicator`). `indicator` returns `undefined` while its
 * radio is unchecked and not leaving, unless `keepMounted` is `true`, so
 * chain children on it with `?.`:
 * `radioGroup.indicator({ element: h.span, value })?.children(...)`.
 *
 * When `name` is set, a value is picked, and neither the group nor the
 * checked item is disabled, `root` appends a hidden `<input>` after any
 * children already on the div and before children chained afterward.
 *
 * Name the group with `aria-label`, `aria-labelledby`, or a `Field`'s
 * `field.group` and `field.legend`. Name each radio with a wrapping
 * `<label>`, a sibling `<label for>`, `aria-label`, or text inside the
 * button. Inside a `Field`, apply `field.group` on the root, `field.member`
 * on each radio, and pass `disabled: field.disabled` and
 * `invalid: field.invalid`: `radio` removes the `aria-invalid` that
 * `field.member` sets so validity lives on the `radiogroup`.
 *
 * **Data attributes**
 *
 * Each present with an empty value or absent:
 *
 * - `root`: `data-disabled`, `data-readonly`, `data-required`
 * - `radio` and `indicator`: `data-checked` / `data-unchecked`,
 *   `data-disabled`, `data-readonly`, `data-required`
 * - `indicator`: `data-starting-style` for the first frame after its radio
 *   becomes checked, and `data-ending-style` while it stays mounted for exit
 *   animations after its radio becomes unchecked
 *
 * **Keyboard**
 *
 * One radio in the group sits in the tab order (`tabindex="0"`); the rest
 * have `tabindex="-1"`. Down and Right move focus to the next enabled radio
 * and pick it; Up and Left move to the previous one, wrapping at the ends.
 * In a right-to-left layout, Left and Right swap.
 * In a read-only group or on a read-only item, arrow keys move focus and
 * the tab stop without emitting `Picked`. Space picks the focused radio
 * through the native button click; Enter is cancelled. Arrow keys with
 * Ctrl, Alt or Meta held are left alone.
 *
 * **Example** (A labelled radio group whose value lives in the consumer's Model)
 *
 * ```ts import.meta.vitest
 * import { UiSchema } from "@effect/ui"
 * import { Html, HtmlServer } from "@effect/ui/html"
 * import { RadioGroup } from "@effect/ui-kit"
 * import { Effect, Schema } from "effect"
 *
 * const storage = [
 *   { value: "ssd", label: "SSD" },
 *   { value: "hdd", label: "HDD" }
 * ]
 *
 * const PickerMessage = UiSchema.TaggedEnum({ PickedStorage: { value: Schema.String } })
 *
 * const Picker = Html.component({
 *   name: "Picker",
 *   model: Schema.Struct({ storage: Schema.NullOr(Schema.String) }),
 *   message: PickerMessage
 * }).make({
 *   init: () => ({ storage: "ssd" }),
 *   update: {
 *     PickedStorage: ($, { value }) => $.evolve({ storage: value })
 *   },
 *   view: (h, model) =>
 *     RadioGroup(h, {
 *       props: { value: model.storage, items: storage, name: "storage" },
 *       onEmit: { Picked: ({ value }) => PickerMessage.PickedStorage({ value }) },
 *       view: (radioGroup) =>
 *         radioGroup.root(h.div.class("group").attr("aria-label", "Storage")).children(
 *           storage.map(({ label, value }) =>
 *             h.label.children(
 *               radioGroup.radio({ element: h.button.class("radio"), value }).children(
 *                 radioGroup.indicator({ element: h.span.class("dot"), value })
 *               ),
 *               label
 *             )
 *           )
 *         )
 *     })
 * })
 *
 * const { html } = await Effect.runPromise(HtmlServer.renderToHtml(Picker, {}))
 * if (!/<div class="group"[^>]* role="radiogroup"/.test(html)) throw new Error("the root isn't a styled radiogroup")
 * if (!/<input type="hidden" name="storage" value="ssd"/.test(html)) throw new Error("the hidden input is missing")
 * ```
 *
 * @stability experimental
 * @since 0.1.0
 */
import * as Command from "@effect/ui/Command";
import * as UiSchema from "@effect/ui/UiSchema";
import * as View from "@effect/ui/View";
import * as Schema from "effect/Schema";
declare const itemSchema: <S extends Schema.Codec<string, string>>(value: S) => Schema.Struct<{
    readonly value: S;
    readonly disabled: Schema.optional<Schema.Boolean>;
    readonly readOnly: Schema.optional<Schema.Boolean>;
}>;
/**
 * One option in a `RadioGroup`.
 *
 * **Details**
 *
 * - `value`: unique string identifying the radio in the group.
 * - `disabled`: disables this radio, skips it during arrow-key navigation
 *   and prevents it from submitting a form value.
 * - `readOnly`: keeps this radio focusable while preventing clicks and
 *   arrow keys from picking it.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const RadioGroupItem: Schema.Struct<{
    readonly value: Schema.String;
    readonly disabled: Schema.optional<Schema.Boolean>;
    readonly readOnly: Schema.optional<Schema.Boolean>;
}>;
/**
 * One option in a `RadioGroup`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type RadioGroupItem<V extends string = string> = ReturnType<typeof itemSchema<Schema.Codec<V, string>>>["Type"];
declare const propsSchema: <S extends Schema.Codec<string, string>>(value: S) => Schema.Struct<{
    readonly value: Schema.NullOr<S>;
    readonly items: Schema.$Array<Schema.Struct<{
        readonly value: S;
        readonly disabled: Schema.optional<Schema.Boolean>;
        readonly readOnly: Schema.optional<Schema.Boolean>;
    }>>;
    readonly disabled: Schema.optional<Schema.Boolean>;
    readonly readOnly: Schema.optional<Schema.Boolean>;
    readonly required: Schema.optional<Schema.Boolean>;
    readonly invalid: Schema.optional<Schema.Boolean>;
    readonly name: Schema.optional<Schema.String>;
    readonly form: Schema.optional<Schema.String>;
}>;
/**
 * Props for controlling a `RadioGroup` and the value it submits.
 *
 * **Details**
 *
 * - `value`: the currently picked radio's `value`, or `null` when none is
 *   picked. Required: the consumer owns it.
 * - `items`: the radios in navigation order, each with its `value` and
 *   optional `disabled` and `readOnly` flags.
 * - `disabled`: disables every radio in the group and prevents form
 *   submission.
 * - `readOnly`: keeps radios focusable and navigable with arrow keys while
 *   preventing any pick from emitting `Picked`.
 * - `required`: sets `aria-required` on the root and `data-required` on
 *   every part.
 * - `invalid`: sets `aria-invalid` on the root.
 * - `name` and `form`: the hidden form input's attributes when a non-disabled
 *   radio is picked.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const RadioGroupProps: Schema.Struct<{
    readonly value: Schema.NullOr<Schema.String>;
    readonly items: Schema.$Array<Schema.Struct<{
        readonly value: Schema.String;
        readonly disabled: Schema.optional<Schema.Boolean>;
        readonly readOnly: Schema.optional<Schema.Boolean>;
    }>>;
    readonly disabled: Schema.optional<Schema.Boolean>;
    readonly readOnly: Schema.optional<Schema.Boolean>;
    readonly required: Schema.optional<Schema.Boolean>;
    readonly invalid: Schema.optional<Schema.Boolean>;
    readonly name: Schema.optional<Schema.String>;
    readonly form: Schema.optional<Schema.String>;
}>;
/**
 * The props of a `RadioGroup`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type RadioGroupProps<V extends string = string> = ReturnType<typeof propsSchema<Schema.Codec<V, string>>>["Type"];
declare const eventsSchema: <S extends Schema.Codec<string, string>>(value: S) => UiSchema.TaggedEnum<{
    readonly Picked: Schema.TaggedStruct<"Picked", {
        readonly value: S;
    }>;
}>;
/**
 * `Picked` asks for the radio the user chose. Store `value` and pass it
 * back as the `value` prop to update the group.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const RadioGroupEvents: UiSchema.TaggedEnum<{
    readonly Picked: Schema.TaggedStruct<"Picked", {
        readonly value: Schema.String;
    }>;
}>;
/**
 * What a `RadioGroup` emits.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type RadioGroupEvents<V extends string = string> = ReturnType<typeof eventsSchema<Schema.Codec<V, string>>>["Type"];
type KeyedButton = View.PartTarget<"button"> & {
    readonly key: (key: string) => View.PartTarget<"button">;
};
/**
 * Creates a radio group whose selected value, items, value-taking parts and
 * `Picked` event use the supplied string-valued schema. `Picked` returns an
 * item value, not an unchecked DOM string.
 *
 * The schema must encode to a string. Create the component once at module
 * level: each call creates a new component. The existing `RadioGroup` export
 * uses `Schema.String`.
 *
 * **Example** (A radio group typed by a literal union)
 *
 * ```ts import.meta.vitest
 * import { UiSchema } from "@effect/ui"
 * import { Html, HtmlServer } from "@effect/ui/html"
 * import { makeRadioGroup } from "@effect/ui-kit"
 * import { Effect, Schema } from "effect"
 *
 * const Scope = Schema.Literals(["All", "League", "Cup"])
 * const ScopeRadioGroup = makeRadioGroup({ value: Scope })
 * const items = Scope.literals.map((value) => ({ value }))
 *
 * const Message = UiSchema.TaggedEnum({ PickedScope: { scope: Scope } })
 *
 * const Filter = Html.component({
 *   name: "Filter",
 *   model: Schema.Struct({ scope: Scope }),
 *   message: Message
 * }).make({
 *   init: () => ({ scope: "All" as const }),
 *   update: {
 *     PickedScope: ($, { scope }) => $.evolve({ scope })
 *   },
 *   view: (h, model) =>
 *     ScopeRadioGroup(h, {
 *       props: { value: model.scope, items },
 *       // `value` is "All" | "League" | "Cup"
 *       onEmit: { Picked: ({ value }) => Message.PickedScope({ scope: value }) },
 *       view: (radioGroup) =>
 *         radioGroup.root(h.div.attr("aria-label", "Scope")).children(
 *           items.map(({ value }) =>
 *             radioGroup.radio({ element: h.button, value }).children(value)
 *           )
 *         )
 *     })
 * })
 *
 * const { html } = await Effect.runPromise(HtmlServer.renderToHtml(Filter, {}))
 * if (!html.includes('aria-checked="true"')) throw new Error("no radio is checked")
 * ```
 *
 * @stability experimental
 * @category components
 * @since 0.1.0
 */
export declare const makeRadioGroup: <V extends string>(options: {
    readonly value: Schema.Codec<V, string>;
}) => import("@effect/ui/Component").Headless<{
    readonly value: V | null;
    readonly items: readonly {
        readonly value: V;
        readonly disabled?: boolean | undefined;
        readonly readOnly?: boolean | undefined;
    }[];
    readonly disabled?: boolean | undefined;
    readonly readOnly?: boolean | undefined;
    readonly required?: boolean | undefined;
    readonly invalid?: boolean | undefined;
    readonly name?: string | undefined;
    readonly form?: string | undefined;
}, {
    readonly _tag: "Picked";
    readonly value: V;
}, {
    value: V | null;
    disabled: boolean;
    readOnly: boolean;
    required: boolean;
    invalid: boolean;
    root: View.Part<"div", [], never>;
    radio: (<B extends KeyedButton>({ element, value }: {
        readonly element: B;
        readonly value: V;
    }) => ReturnType<B["attr"]>) & Pick<(<B extends View.PartTarget<"button"> & {
        readonly key: (key: string) => View.PartTarget<"button">;
    }>(element: B, value: V) => ReturnType<B["attr"]>) & Pick<View.Part<"button", [value: V], never>, "~R">, "~R">;
    indicator: (<B extends View.PartTarget<"span">>({ element, keepMounted, value }: {
        readonly element: B;
        readonly value: V;
        readonly keepMounted?: boolean | undefined;
    }) => ReturnType<B["attr"]> | undefined) & Pick<View.Part<"span", [value: V], never>, "~R">;
}, Exclude<View.PartRequirements<V>, Command.FrameworkService>, never, never, never, never, never>;
/**
 * A headless radio group. Call it with the consumer's `h`, the `props`,
 * `onEmit`, and a `view` closure that draws `radioGroup.root(h.div)` with
 * `radioGroup.radio({ element: h.button, value })` and optional
 * `radioGroup.indicator({ element: h.span, value })` children.
 *
 * **Details**
 *
 * The parts object also exposes `value`, `disabled`, `readOnly`,
 * `required` and `invalid` for markup that depends on the group's state.
 *
 * Each part's attributes win over values the consumer set on the builder
 * before applying the part, including attributes a state leaves absent: on
 * `root`, `role`, `aria-required`, `aria-disabled`, `aria-readonly`,
 * `aria-invalid` and the data attributes; on `radio`, `type`, `role`,
 * `aria-checked`, `aria-disabled`, `aria-invalid`, `disabled`, `tabindex`
 * and the data attributes; on `indicator`, `aria-hidden="true"`, the radio's
 * data attributes, `data-starting-style` and `data-ending-style`.
 * The hidden indicator's content stays out of the radio's accessible name.
 *
 * `radio` and `indicator` throw when given a `value` that is not in
 * `items`. The group follows the nearest `DirectionProvider` above it or,
 * without one, the root's CSS `direction`.
 *
 * History restore saves nothing of the group's transient focus or indicator
 * transition state: after Back, forward or a reload it starts from `init`.
 *
 * @stability experimental
 * @category components
 * @since 0.1.0
 */
export declare const RadioGroup: import("@effect/ui/Component").Headless<{
    readonly value: string | null;
    readonly items: readonly {
        readonly value: string;
        readonly disabled?: boolean | undefined;
        readonly readOnly?: boolean | undefined;
    }[];
    readonly disabled?: boolean | undefined;
    readonly readOnly?: boolean | undefined;
    readonly required?: boolean | undefined;
    readonly invalid?: boolean | undefined;
    readonly name?: string | undefined;
    readonly form?: string | undefined;
}, {
    readonly _tag: "Picked";
    readonly value: string;
}, {
    value: string | null;
    disabled: boolean;
    readOnly: boolean;
    required: boolean;
    invalid: boolean;
    root: View.Part<"div", [], never>;
    radio: (<B extends KeyedButton>({ element, value }: {
        readonly element: B;
        readonly value: string;
    }) => ReturnType<B["attr"]>) & Pick<(<B extends View.PartTarget<"button"> & {
        readonly key: (key: string) => View.PartTarget<"button">;
    }>(element: B, value: string) => ReturnType<B["attr"]>) & Pick<View.Part<"button", [value: string], never>, "~R">, "~R">;
    indicator: (<B extends View.PartTarget<"span">>({ element, keepMounted, value }: {
        readonly element: B;
        readonly value: string;
        readonly keepMounted?: boolean | undefined;
    }) => ReturnType<B["attr"]> | undefined) & Pick<View.Part<"span", [value: string], never>, "~R">;
}, never, never, never, never, never, never>;
export {};
//# sourceMappingURL=RadioGroup.d.ts.map
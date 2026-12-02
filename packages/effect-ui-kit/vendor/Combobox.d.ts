import * as UiSchema from "@effect/ui/UiSchema";
import * as Schema from "effect/Schema";
import * as Engine from "./internal/combobox.ts";
import { type TextFilter } from "./internal/filter.ts";
import { valueSchema } from "./internal/formInputs.ts";
/**
 * One option of a `Combobox`.
 *
 * **Details**
 *
 * - `value`: what's selected and submitted. Unique among the items.
 * - `label`: the text matched while filtering, put in the input when the
 *   item is picked, and shown in the `value` part.
 * - `disabled`: the item can be highlighted but not picked.
 * - `group`: the key of the group it's drawn in, for `combobox.groups`.
 * - `row`: the row it's drawn in, for `grid`. Neighbouring items of a group
 *   with the same `row` share a row.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const ComboboxItem: Schema.Struct<{
    readonly value: Schema.String;
    readonly label: Schema.String;
    readonly disabled: Schema.optional<Schema.Boolean>;
    readonly group: Schema.optional<Schema.String>;
    readonly row: Schema.optional<Schema.Number>;
}>;
/**
 * One option of a `Combobox`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type ComboboxItem<V extends string = string> = Engine.Item<V>;
/**
 * What a `Combobox` holds: the selected value, the values with
 * `multiple`, or `null` for none.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const ComboboxValue: Schema.NullOr<Schema.Union<readonly [Schema.String, Schema.$Array<Schema.String>]>>;
/**
 * What a `Combobox` holds.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type ComboboxValue<V extends string = string> = ReturnType<typeof valueSchema<Schema.Codec<V, string>>>["Type"];
/**
 * How the combobox was opened or closed: `"keyboard"` for a key or a
 * click from no pointer.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const ComboboxInteraction: Schema.Literals<readonly ["mouse", "touch", "pen", "keyboard"]>;
/**
 * How the combobox was opened or closed.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type ComboboxInteraction = typeof ComboboxInteraction.Type;
/**
 * Why a `Combobox` asks to open, close or change its value or its text.
 *
 * **Details**
 *
 * - `"trigger-press"`: a press on the trigger
 * - `"input-press"`: a press on the input or the input group
 * - `"outside-press"`: a press outside the combobox and the popup, other
 *   than on a scrollbar
 * - `"item-press"`: an item was picked, with the pointer or the keyboard
 * - `"close-press"`: the visually hidden dismiss button in the popup, for
 *   screen readers
 * - `"escape-key"`: Escape in the input
 * - `"list-navigation"`: ArrowDown or ArrowUp opened the popup
 * - `"focus-out"`: focus left the combobox and the popup
 * - `"input-change"`: the user edited the input's text
 * - `"input-clear"`: the combobox cleared the text, or the user emptied
 *   it, which clears a single value
 * - `"clear-press"`: the clear button
 * - `"chip-remove-press"`: a chip's remove button
 * - `"cancel-open"`: the press that opened it was released away from the
 *   trigger and the popup
 * - `"none"`: anything else, such as typeahead on the trigger, autofill,
 *   Backspace removing a chip, or the selected label put back in the input
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const ComboboxChangeReason: Schema.Literals<readonly ["trigger-press", "input-press", "outside-press", "item-press", "close-press", "escape-key", "list-navigation", "focus-out", "input-change", "input-clear", "clear-press", "cancel-open", "none", "chip-remove-press"]>;
/**
 * Why a `Combobox` asks to open, close or change its value or its text.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type ComboboxChangeReason = typeof ComboboxChangeReason.Type;
/**
 * What moved the highlight: `"keyboard"`, `"pointer"`, or
 * `"none"` for the combobox itself, as when it opens or the list
 * changes.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const ComboboxHighlightReason: Schema.Literals<readonly ["keyboard", "pointer", "none"]>;
/**
 * What moved the highlight.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type ComboboxHighlightReason = typeof ComboboxHighlightReason.Type;
/**
 * How a `Combobox` matches its items against the text.
 *
 * **Details**
 *
 * - `"contains"`: the label contains the text
 * - `"startsWith"`: the label starts with it
 * - `"endsWith"`: the label ends with it
 * - `"none"`: every item is drawn, for a consumer that filters `items`
 *   itself
 *
 * Matching ignores case, accents and punctuation, in the `locale`.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const ComboboxFilterMode: Schema.Literals<readonly ["contains", "startsWith", "endsWith", "none"]>;
/**
 * How a `Combobox` matches its items against the text.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type ComboboxFilterMode = typeof ComboboxFilterMode.Type;
declare const propsSchema: <S extends Schema.Codec<string, string>>(value: S) => Schema.Struct<{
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
    readonly open: Schema.Boolean;
    readonly inputValue: Schema.String;
    readonly items: Schema.$Array<Schema.Struct<{
        readonly value: S;
        readonly label: Schema.String;
        readonly disabled: Schema.optional<Schema.Boolean>;
        readonly group: Schema.optional<Schema.String>;
        readonly row: Schema.optional<Schema.Number>;
    }>>;
    readonly value: Schema.optional<Schema.NullOr<Schema.Union<readonly [S, Schema.$Array<S>]>>>;
    readonly multiple: Schema.optional<Schema.Boolean>;
    readonly filter: Schema.optional<Schema.Literals<readonly ["contains", "startsWith", "endsWith", "none"]>>;
    readonly filteredItems: Schema.optional<Schema.$Array<Schema.Struct<{
        readonly value: S;
        readonly label: Schema.String;
        readonly disabled: Schema.optional<Schema.Boolean>;
        readonly group: Schema.optional<Schema.String>;
        readonly row: Schema.optional<Schema.Number>;
    }>>>;
    readonly locale: Schema.optional<Schema.String>;
    readonly limit: Schema.optional<Schema.Number>;
    readonly autoHighlight: Schema.optional<Schema.Boolean>;
    readonly highlightItemOnHover: Schema.optional<Schema.Boolean>;
    readonly loopFocus: Schema.optional<Schema.Boolean>;
    readonly openOnInputClick: Schema.optional<Schema.Boolean>;
    readonly inputInPopup: Schema.optional<Schema.Boolean>;
    readonly inline: Schema.optional<Schema.Boolean>;
    readonly grid: Schema.optional<Schema.Boolean>;
    readonly virtualized: Schema.optional<Schema.Boolean>;
    readonly placeholder: Schema.optional<Schema.String>;
    readonly disabled: Schema.optional<Schema.Boolean>;
    readonly readOnly: Schema.optional<Schema.Boolean>;
    readonly required: Schema.optional<Schema.Boolean>;
    readonly name: Schema.optional<Schema.String>;
    readonly form: Schema.optional<Schema.String>;
    readonly autoComplete: Schema.optional<Schema.String>;
    readonly id: Schema.optional<Schema.String>;
    readonly dir: Schema.optional<Schema.Literals<readonly ["ltr", "rtl"]>>;
    readonly modal: Schema.optional<Schema.Boolean>;
    readonly dismissLabel: Schema.optional<Schema.String>;
    readonly removedLabel: Schema.optional<Schema.String>;
    readonly finalFocus: Schema.optional<Schema.Boolean>;
    readonly holdExit: Schema.optional<Schema.Boolean>;
}>;
/**
 * The props of a `Combobox`.
 *
 * **Details**
 *
 * - `open`: whether the popup shows. The combobox only asks, with
 *   `RequestedOpen` and `RequestedClose`.
 * - `inputValue`: the input's text. The combobox only asks, with
 *   `RequestedInputValue`.
 * - `items`: every option, in the order they're drawn.
 * - `value`: the selected value, or values with `multiple`. `null` when
 *   left out. The combobox only asks, with `Picked`.
 * - `multiple`: more than one item can be selected, and picking one
 *   leaves the popup open unless the text filtered the list. False when
 *   left out.
 * - `filter`: how the text matches the items. `"contains"` when left out.
 * - `filteredItems`: the items to draw, from the consumer's own filter,
 *   in place of `filter`.
 * - `locale`: the locale the filter compares in. The runtime's when left
 *   out.
 * - `limit`: the most items drawn. All of them when left out.
 * - `autoHighlight`: typing highlights the first match, so Enter picks
 *   it. False when left out.
 * - `highlightItemOnHover`: the pointer highlights the item it's over.
 *   True when left out.
 * - `loopFocus`: the arrow keys go past the ends of the list and around.
 *   True when left out.
 * - `openOnInputClick`: a press on the input opens the popup. True when
 *   left out.
 * - `inputInPopup`: the input is drawn inside the popup, and the trigger
 *   is the combobox. False when left out.
 * - `inline`: the list is drawn without a popup and is always expanded.
 *   False when left out.
 * - `grid`: the items are drawn in rows, by their `row`, and the list is
 *   a grid. False when left out.
 * - `virtualized`: the consumer draws only some of the items, so the
 *   combobox doesn't scroll the highlighted one into view; scroll to it on
 *   `Highlighted`. False when left out.
 * - `placeholder`: the `value` part's text while nothing is selected.
 * - `disabled`, `readOnly`, `required`: as on a native `<input>`.
 *   A read-only combobox opens and can be browsed but not changed.
 * - `name`, `form`, `autoComplete`: the form field.
 * - `id`: the input's id, or the trigger's with `inputInPopup`, unless
 *   the builder has one. Generated when left out.
 * - `dir`: the writing direction, for the horizontal arrow keys. When
 *   left out, the nearest `DirectionProvider`'s or, without one, the CSS
 *   `direction` of the chips for the chip keys, and of the popup or an
 *   inline list for the item keys.
 * - `modal`: while open, the page doesn't scroll and a press outside only
 *   closes the popup. With `inputInPopup`, the popup is also a modal
 *   dialog that Tab doesn't leave. False when left out.
 * - `dismissLabel`: the name of the visually hidden dismiss button in the
 *   popup. `"Dismiss"` when left out.
 * - `removedLabel`: announced after a chip's label once `value` drops
 *   it. `"removed"` when left out.
 * - `finalFocus`: with `inputInPopup`, on close, focus goes back to the
 *   trigger, or to a `finalFocus` part. False leaves it where it is. True
 *   when left out.
 * - `holdExit`: keeps the closing popup shown, for an exit animation the
 *   consumer ends by clearing it.
 * - the `Positioning.PositionerFields`, for the popup, `topLayer: false`
 *   among them to draw it in place, as the module describes. `side` is
 *   `"bottom"` when left out, and the anchor is the input group, or the
 *   input without one, or the trigger with `inputInPopup`.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const ComboboxProps: Schema.Struct<{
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
    readonly open: Schema.Boolean;
    readonly inputValue: Schema.String;
    readonly items: Schema.$Array<Schema.Struct<{
        readonly value: Schema.String;
        readonly label: Schema.String;
        readonly disabled: Schema.optional<Schema.Boolean>;
        readonly group: Schema.optional<Schema.String>;
        readonly row: Schema.optional<Schema.Number>;
    }>>;
    readonly value: Schema.optional<Schema.NullOr<Schema.Union<readonly [Schema.String, Schema.$Array<Schema.String>]>>>;
    readonly multiple: Schema.optional<Schema.Boolean>;
    readonly filter: Schema.optional<Schema.Literals<readonly ["contains", "startsWith", "endsWith", "none"]>>;
    readonly filteredItems: Schema.optional<Schema.$Array<Schema.Struct<{
        readonly value: Schema.String;
        readonly label: Schema.String;
        readonly disabled: Schema.optional<Schema.Boolean>;
        readonly group: Schema.optional<Schema.String>;
        readonly row: Schema.optional<Schema.Number>;
    }>>>;
    readonly locale: Schema.optional<Schema.String>;
    readonly limit: Schema.optional<Schema.Number>;
    readonly autoHighlight: Schema.optional<Schema.Boolean>;
    readonly highlightItemOnHover: Schema.optional<Schema.Boolean>;
    readonly loopFocus: Schema.optional<Schema.Boolean>;
    readonly openOnInputClick: Schema.optional<Schema.Boolean>;
    readonly inputInPopup: Schema.optional<Schema.Boolean>;
    readonly inline: Schema.optional<Schema.Boolean>;
    readonly grid: Schema.optional<Schema.Boolean>;
    readonly virtualized: Schema.optional<Schema.Boolean>;
    readonly placeholder: Schema.optional<Schema.String>;
    readonly disabled: Schema.optional<Schema.Boolean>;
    readonly readOnly: Schema.optional<Schema.Boolean>;
    readonly required: Schema.optional<Schema.Boolean>;
    readonly name: Schema.optional<Schema.String>;
    readonly form: Schema.optional<Schema.String>;
    readonly autoComplete: Schema.optional<Schema.String>;
    readonly id: Schema.optional<Schema.String>;
    readonly dir: Schema.optional<Schema.Literals<readonly ["ltr", "rtl"]>>;
    readonly modal: Schema.optional<Schema.Boolean>;
    readonly dismissLabel: Schema.optional<Schema.String>;
    readonly removedLabel: Schema.optional<Schema.String>;
    readonly finalFocus: Schema.optional<Schema.Boolean>;
    readonly holdExit: Schema.optional<Schema.Boolean>;
}>;
/**
 * The props of a `Combobox`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type ComboboxProps<V extends string = string> = ReturnType<typeof propsSchema<Schema.Codec<V, string>>>["Type"];
declare const eventsSchema: <S extends Schema.Codec<string, string>>(value: S) => UiSchema.TaggedEnum<{
    readonly Highlighted: Schema.TaggedStruct<"Highlighted", {
        readonly value: Schema.NullOr<S>;
        readonly index: Schema.Number;
        readonly reason: Schema.Literals<readonly ["keyboard", "pointer", "none"]>;
    }>;
    readonly Picked: Schema.TaggedStruct<"Picked", {
        readonly value: Schema.NullOr<Schema.Union<readonly [S, Schema.$Array<S>]>>;
        readonly reason: Schema.Literals<readonly ["trigger-press", "input-press", "outside-press", "item-press", "close-press", "escape-key", "list-navigation", "focus-out", "input-change", "input-clear", "clear-press", "cancel-open", "none", "chip-remove-press"]>;
    }>;
    readonly RequestedClose: Schema.TaggedStruct<"RequestedClose", {
        readonly reason: Schema.Literals<readonly ["trigger-press", "input-press", "outside-press", "item-press", "close-press", "escape-key", "list-navigation", "focus-out", "input-change", "input-clear", "clear-press", "cancel-open", "none", "chip-remove-press"]>;
    }>;
    readonly RequestedInputValue: Schema.TaggedStruct<"RequestedInputValue", {
        readonly inputValue: Schema.String;
        readonly reason: Schema.Literals<readonly ["trigger-press", "input-press", "outside-press", "item-press", "close-press", "escape-key", "list-navigation", "focus-out", "input-change", "input-clear", "clear-press", "cancel-open", "none", "chip-remove-press"]>;
    }>;
    readonly RequestedOpen: Schema.TaggedStruct<"RequestedOpen", {
        readonly reason: Schema.Literals<readonly ["trigger-press", "input-press", "outside-press", "item-press", "close-press", "escape-key", "list-navigation", "focus-out", "input-change", "input-clear", "clear-press", "cancel-open", "none", "chip-remove-press"]>;
    }>;
    readonly Settled: Schema.TaggedStruct<"Settled", {
        readonly open: Schema.Boolean;
    }>;
}>;
/**
 * What a `Combobox` emits.
 *
 * **Details**
 *
 * - `RequestedOpen`: asks for `open` to be true.
 * - `RequestedClose`: asks for `open` to be false.
 * - `Picked`: asks for `value` to be `value`, the whole new selection.
 * - `RequestedInputValue`: asks for `inputValue` to be `inputValue`. A
 *   single pick asks for the picked label, and after the popup closes the
 *   combobox asks for the selected label back, or for empty text with
 *   `multiple` or `inputInPopup`.
 * - `Highlighted`: reports that the highlighted item changed, to `value` at
 *   `index` in `combobox.items`, or to none with `null` and `-1`. For a
 *   virtualized list to scroll to it.
 * - `Settled`: reports that the popup's transitions ended, after it
 *   opened or closed.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const ComboboxEvents: UiSchema.TaggedEnum<{
    readonly Highlighted: Schema.TaggedStruct<"Highlighted", {
        readonly value: Schema.NullOr<Schema.String>;
        readonly index: Schema.Number;
        readonly reason: Schema.Literals<readonly ["keyboard", "pointer", "none"]>;
    }>;
    readonly Picked: Schema.TaggedStruct<"Picked", {
        readonly value: Schema.NullOr<Schema.Union<readonly [Schema.String, Schema.$Array<Schema.String>]>>;
        readonly reason: Schema.Literals<readonly ["trigger-press", "input-press", "outside-press", "item-press", "close-press", "escape-key", "list-navigation", "focus-out", "input-change", "input-clear", "clear-press", "cancel-open", "none", "chip-remove-press"]>;
    }>;
    readonly RequestedClose: Schema.TaggedStruct<"RequestedClose", {
        readonly reason: Schema.Literals<readonly ["trigger-press", "input-press", "outside-press", "item-press", "close-press", "escape-key", "list-navigation", "focus-out", "input-change", "input-clear", "clear-press", "cancel-open", "none", "chip-remove-press"]>;
    }>;
    readonly RequestedInputValue: Schema.TaggedStruct<"RequestedInputValue", {
        readonly inputValue: Schema.String;
        readonly reason: Schema.Literals<readonly ["trigger-press", "input-press", "outside-press", "item-press", "close-press", "escape-key", "list-navigation", "focus-out", "input-change", "input-clear", "clear-press", "cancel-open", "none", "chip-remove-press"]>;
    }>;
    readonly RequestedOpen: Schema.TaggedStruct<"RequestedOpen", {
        readonly reason: Schema.Literals<readonly ["trigger-press", "input-press", "outside-press", "item-press", "close-press", "escape-key", "list-navigation", "focus-out", "input-change", "input-clear", "clear-press", "cancel-open", "none", "chip-remove-press"]>;
    }>;
    readonly Settled: Schema.TaggedStruct<"Settled", {
        readonly open: Schema.Boolean;
    }>;
}>;
/**
 * What a `Combobox` emits.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type ComboboxEvents<V extends string = string> = ReturnType<typeof eventsSchema<Schema.Codec<V, string>>>["Type"];
/**
 * Where a combobox's popup is in its transitions: `"starting"` for the
 * first frame after it opens, `"ending"` while it closes, `null`
 * otherwise.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type ComboboxTransitionStatus = Engine.TransitionStatus;
/**
 * A run of items to draw under one group label: the items whose `group`
 * is `key`, in order, and the same items split into rows by their
 * `row`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface ComboboxGroup<V extends string = string> extends Engine.Group<V> {
}
/**
 * The matchers a `Combobox` filters with, for a consumer's own filter.
 *
 * **Details**
 *
 * Each takes an item's text and the query, and ignores case, accents and
 * punctuation. An empty query matches everything.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface ComboboxFilter extends TextFilter {
}
/**
 * The `ComboboxFilter` for a locale, the runtime's when left out. It's
 * cached, so calling it for each render is cheap.
 *
 * **Example** (Filtering items the consumer fetched)
 *
 * ```ts
 * import { makeComboboxFilter } from "@effect/ui-kit"
 *
 * const filter = makeComboboxFilter("fr")
 * filter.startsWith("Éclair", "ecl") // true
 * ```
 *
 * @stability experimental
 * @category constructors
 * @since 0.1.0
 */
export declare const makeComboboxFilter: (locale?: string | undefined) => ComboboxFilter;
/**
 * Creates a combobox whose selected values, items, value-taking parts and
 * `Picked` and `Highlighted` events use the supplied string-valued schema.
 * Input text remains a `string`. Selections come from `items` or `value`;
 * autofill selects only a matching item.
 *
 * The schema must encode to a string. Create the component once at module
 * level: each call creates a new component. The existing `Combobox` export
 * uses `Schema.String`.
 *
 * **Example** (A combobox typed by a literal union)
 *
 * ```ts import.meta.vitest
 * import { UiSchema } from "@effect/ui"
 * import { Html, HtmlServer } from "@effect/ui/html"
 * import { makeCombobox } from "@effect/ui-kit"
 * import { Effect, Schema } from "effect"
 *
 * const Fruit = Schema.Literals(["apple", "pear"])
 * const FruitCombobox = makeCombobox({ value: Fruit })
 * const items = [{ value: "apple", label: "Apple" }, { value: "pear", label: "Pear" }] as const
 *
 * const Message = UiSchema.TaggedEnum({
 *   PickedFruit: { fruit: Schema.NullOr(Fruit) },
 *   Typed: { text: Schema.String }
 * })
 *
 * const Picker = Html.component({
 *   name: "Picker",
 *   model: Schema.Struct({ fruit: Schema.NullOr(Fruit), text: Schema.String }),
 *   message: Message
 * }).make({
 *   init: () => ({ fruit: "pear" as const, text: "Pear" }),
 *   update: {
 *     PickedFruit: ($, { fruit }) => $.evolve({ fruit }),
 *     Typed: ($, { text }) => $.evolve({ text })
 *   },
 *   view: (h, model) =>
 *     FruitCombobox(h, {
 *       props: { open: false, value: model.fruit, inputValue: model.text, items },
 *       onEmit: {
 *         // `value` is "apple" | "pear" | ReadonlyArray<"apple" | "pear"> | null
 *         Picked: ({ value }) => Message.PickedFruit({ fruit: typeof value === "string" ? value : null }),
 *         RequestedInputValue: ({ inputValue }) => Message.Typed({ text: inputValue }),
 *         RequestedOpen: () => undefined,
 *         RequestedClose: () => undefined,
 *         Highlighted: () => undefined,
 *         Settled: () => undefined
 *       },
 *       view: (combobox) => combobox.input(h.input.attr("aria-label", "Fruit"))
 *     })
 * })
 *
 * const { html } = await Effect.runPromise(HtmlServer.renderToHtml(Picker, {}))
 * if (!html.includes('value="Pear"')) throw new Error("the input doesn't show the label")
 * ```
 *
 * @stability experimental
 * @category components
 * @since 0.1.0
 */
export declare const makeCombobox: <V extends string>(options: {
    readonly value: Schema.Codec<V, string>;
}) => import("@effect/ui/Component").Headless<{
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
    readonly open: boolean;
    readonly inputValue: string;
    readonly items: readonly {
        readonly value: V;
        readonly label: string;
        readonly disabled?: boolean | undefined;
        readonly group?: string | undefined;
        readonly row?: number | undefined;
    }[];
    readonly value?: V | readonly V[] | null | undefined;
    readonly multiple?: boolean | undefined;
    readonly filter?: "contains" | "endsWith" | "none" | "startsWith" | undefined;
    readonly filteredItems?: readonly {
        readonly value: V;
        readonly label: string;
        readonly disabled?: boolean | undefined;
        readonly group?: string | undefined;
        readonly row?: number | undefined;
    }[] | undefined;
    readonly locale?: string | undefined;
    readonly limit?: number | undefined;
    readonly autoHighlight?: boolean | undefined;
    readonly highlightItemOnHover?: boolean | undefined;
    readonly loopFocus?: boolean | undefined;
    readonly openOnInputClick?: boolean | undefined;
    readonly inputInPopup?: boolean | undefined;
    readonly inline?: boolean | undefined;
    readonly grid?: boolean | undefined;
    readonly virtualized?: boolean | undefined;
    readonly placeholder?: string | undefined;
    readonly disabled?: boolean | undefined;
    readonly readOnly?: boolean | undefined;
    readonly required?: boolean | undefined;
    readonly name?: string | undefined;
    readonly form?: string | undefined;
    readonly autoComplete?: string | undefined;
    readonly id?: string | undefined;
    readonly dir?: "ltr" | "rtl" | undefined;
    readonly modal?: boolean | undefined;
    readonly dismissLabel?: string | undefined;
    readonly removedLabel?: string | undefined;
    readonly finalFocus?: boolean | undefined;
    readonly holdExit?: boolean | undefined;
}, {
    readonly _tag: "Highlighted";
    readonly value: V | null;
    readonly index: number;
    readonly reason: "keyboard" | "none" | "pointer";
} | {
    readonly _tag: "Picked";
    readonly value: V | readonly V[] | null;
    readonly reason: "cancel-open" | "chip-remove-press" | "clear-press" | "close-press" | "escape-key" | "focus-out" | "input-change" | "input-clear" | "input-press" | "item-press" | "list-navigation" | "none" | "outside-press" | "trigger-press";
} | {
    readonly _tag: "RequestedClose";
    readonly reason: "cancel-open" | "chip-remove-press" | "clear-press" | "close-press" | "escape-key" | "focus-out" | "input-change" | "input-clear" | "input-press" | "item-press" | "list-navigation" | "none" | "outside-press" | "trigger-press";
} | {
    readonly _tag: "RequestedInputValue";
    readonly inputValue: string;
    readonly reason: "cancel-open" | "chip-remove-press" | "clear-press" | "close-press" | "escape-key" | "focus-out" | "input-change" | "input-clear" | "input-press" | "item-press" | "list-navigation" | "none" | "outside-press" | "trigger-press";
} | {
    readonly _tag: "RequestedOpen";
    readonly reason: "cancel-open" | "chip-remove-press" | "clear-press" | "close-press" | "escape-key" | "focus-out" | "input-change" | "input-clear" | "input-press" | "item-press" | "list-navigation" | "none" | "outside-press" | "trigger-press";
} | {
    readonly _tag: "Settled";
    readonly open: boolean;
}, {
    open: boolean;
    mounted: boolean;
    transitionStatus: Engine.TransitionStatus;
    inline: boolean;
    selected: V | readonly V[] | null;
    selectedItems: {
        readonly value: V;
        readonly label: string;
        readonly disabled?: boolean | undefined;
        readonly group?: string | undefined;
        readonly row?: number | undefined;
    }[];
    placeholder: boolean;
    disabled: boolean;
    readOnly: boolean;
    required: boolean;
    multiple: boolean;
    side: "bottom" | "inline-end" | "inline-start" | "left" | "right" | "top";
    align: "center" | "end" | "start";
    highlighted: V | null;
    openMethod: "keyboard" | "mouse" | "pen" | "touch" | null;
    items: readonly {
        readonly value: V;
        readonly label: string;
        readonly disabled?: boolean | undefined;
        readonly group?: string | undefined;
        readonly row?: number | undefined;
    }[];
    groups: readonly Engine.Group<V>[];
    listEmpty: boolean;
    label: import("@effect/ui/View").Part<"div", [], never>;
    value: import("@effect/ui/View").Part<"span", [], never>;
    inputGroup: import("@effect/ui/View").Part<"div", [], never>;
    input: import("@effect/ui/View").Part<"input", [], never>;
    trigger: import("@effect/ui/View").Part<"button", [], never>;
    icon: import("@effect/ui/View").Part<"span", [], never>;
    clear: (<B extends import("@effect/ui/View").PartTarget<"button">>({ element, keepMounted }: {
        readonly element: B;
        readonly keepMounted?: boolean | undefined;
    }) => ReturnType<B["attr"]> | undefined) & Pick<import("@effect/ui/View").Part<"button", [], never>, "~R">;
    chips: import("@effect/ui/View").Part<"div", [], never>;
    chip: (<B extends import("./internal/attributes.ts").Keyed<"div">>({ element, value }: {
        readonly element: B;
        readonly value: V;
    }) => ReturnType<B["attr"]>) & Pick<import("@effect/ui/View").Part<"div", [value: V], never>, "~R">;
    chipRemove: (<B extends import("@effect/ui/View").PartTarget<"button">>({ element, value }: {
        readonly element: B;
        readonly value: V;
    }) => ReturnType<B["attr"]>) & Pick<import("@effect/ui/View").Part<"button", [value: V], never>, "~R">;
    backdrop: import("@effect/ui/View").Part<"div", [], never>;
    positioner: import("@effect/ui/View").Part<"div", [], never>;
    popup: import("@effect/ui/View").Part<"div", [], never>;
    arrow: import("@effect/ui/View").Part<"div", [], never>;
    list: import("@effect/ui/View").Part<"div", [], never>;
    row: import("@effect/ui/View").Part<"div", [], never>;
    item: (<B extends import("./internal/attributes.ts").Keyed<"div">>({ element, value }: {
        readonly element: B;
        readonly value: V;
    }) => ReturnType<B["attr"]>) & Pick<import("@effect/ui/View").Part<"div", [value: V], never>, "~R">;
    itemIndicator: (<B extends import("@effect/ui/View").PartTarget<"span">>({ element, keepMounted, value }: {
        readonly element: B;
        readonly value: V;
        readonly keepMounted?: boolean | undefined;
    }) => ReturnType<B["attr"]> | undefined) & Pick<import("@effect/ui/View").Part<"span", [], never>, "~R">;
    group: (<B extends import("@effect/ui/View").PartTarget<"div">>({ element, group }: {
        readonly element: B;
        readonly group: string;
    }) => ReturnType<B["attr"]>) & Pick<import("@effect/ui/View").Part<"div", [group: string], never>, "~R">;
    groupLabel: (<B extends import("@effect/ui/View").PartTarget<"div">>({ element, group }: {
        readonly element: B;
        readonly group: string;
    }) => ReturnType<B["attr"]>) & Pick<import("@effect/ui/View").Part<"div", [group: string], never>, "~R">;
    separator: import("@effect/ui/View").Part<"div", [], never>;
    empty: import("@effect/ui/View").Part<"div", [], never>;
    status: import("@effect/ui/View").Part<"div", [], never>;
    finalFocus: import("@effect/ui/View").Part<string, [], never>;
}, Exclude<import("@effect/ui/View").PartRequirements<V>, import("@effect/ui/Command").FrameworkService>, never, never, never, never, never>;
/**
 * A combobox: an input that filters a list of options as the user types.
 *
 * **Details**
 *
 * The parts also return plain values for markup that depends on them:
 * `open`, `mounted` (the popup shows, through its exit transition),
 * `transitionStatus`, `inline`, `selected` (the `value` prop, or
 * `null`), `selectedItems` (the selected values with their labels, for
 * chips), `placeholder` (nothing is selected), `disabled`, `readOnly`,
 * `required`, `multiple`, `side` and `align` (where the popup ended
 * up), `highlighted` (the value of the highlighted item), `openMethod`,
 * which is `null` once the popup closes, `items` (the filtered items to
 * draw), `groups` and `listEmpty`.
 *
 * Each part's attributes win over the ones the consumer set on the builder
 * before the part, including the ones a state leaves absent. Besides the
 * ones under **Data attributes** in the module docs, they are:
 *
 * - `input`: `role="combobox"`, `aria-expanded`, `aria-haspopup`
 *   (`"grid"` with `grid`, otherwise `"listbox"`), `aria-controls` and
 *   `aria-activedescendant` while the list can be navigated,
 *   `aria-autocomplete`, `aria-readonly`, `aria-required`, `readonly`,
 *   `disabled`, `value`, and `autocomplete="off"`, `spellcheck`,
 *   `autocorrect` and `autocapitalize`. Its `id` is the one already on
 *   the builder, as from `field.control`. Otherwise it's the `id` prop, or
 *   a generated one with `inputInPopup`.
 * - `trigger`: `type="button"`, `aria-expanded`, `aria-haspopup`
 *   (`"dialog"` with `inputInPopup`, else as on the input),
 *   `aria-controls` while open, `disabled`, and `tabindex="-1"` and a
 *   fallback `aria-label="Open popup"` without `inputInPopup`. With `inputInPopup` it takes focus and is a combobox
 *   as well as the input: `role="combobox"`, `aria-required`,
 *   `aria-readonly`, an `id`, the one on the builder or else the `id`
 *   prop, and `aria-labelledby` pointing at `label` when the builder has
 *   none.
 * - `inputGroup`: `role="group"`
 * - `clear`, `chipRemove`: `type="button"`, `tabindex="-1"`, `disabled`,
 *   and a fallback `aria-label="Clear"` or `aria-label="Remove"`. It's
 *   left out when the builder has a name or text children, and is a
 *   `title` when a child is a component, so text the component renders
 *   still wins
 * - `chips`: `role="toolbar"` while a value is selected, and a visually
 *   hidden `role="status"` that says which chip `value` lost last
 * - `chip`: `tabindex="-1"`, and `aria-keyshortcuts="Backspace Delete"`
 *   unless `disabled` or `readOnly`
 * - `label`: `id`
 * - `backdrop`, `positioner`: `role="presentation"` and
 *   `popover="manual"`
 * - `popup`: `id`, `tabindex="-1"` and `role="presentation"`, or with
 *   `inputInPopup` `role="dialog"`, `aria-modal` and `aria-labelledby`
 *   pointing at `label`
 * - `list`: `id`, `role="listbox"`, or `"grid"` with `grid`,
 *   `tabindex="-1"`, `aria-multiselectable`, `aria-readonly`, and
 *   `aria-labelledby` pointing at `label`
 * - `row`: `role="row"`
 * - `item`: `id`, `role="option"`, or `"gridcell"` with `grid`,
 *   `aria-selected`, `aria-disabled`
 * - `group`: `role="group"`, or `"rowgroup"` with `grid`, and
 *   `aria-labelledby` pointing at its `groupLabel`
 * - `groupLabel`: `id` and `aria-hidden="true"`
 * - `icon`, `arrow`, `itemIndicator`: `aria-hidden="true"`, and `id` on
 *   the arrow
 * - `separator`: `role="separator"`, `aria-orientation="horizontal"`
 * - `empty`, `status`: `role="status"`, `aria-live="polite"`,
 *   `aria-atomic="true"`
 *
 * A part adds the ids it lists in `aria-controls`, and a group's
 * `aria-labelledby`, to the consumer's. Other names are fallbacks, left
 * out when the builder has an `aria-label` or `aria-labelledby`. Except
 * with `inline`, or with `inputInPopup` and not `modal`, the positioner
 * also holds a visually hidden Dismiss button for screen readers.
 *
 * The parts handle these events on a layer of their own, so the
 * consumer's handlers for them still run:
 *
 * - `input`: `input`, `compositionend`, `keydown`, `keyup` and
 *   `mousedown`, and `focusin` and `focusout` with `inline`
 * - `trigger`: `mousedown`, `mouseup`, `click` and `keydown`
 * - `inputGroup`, `chips`: `mousedown`, and the chips' `keydown` through
 *   the mount on `chips`
 * - `clear`, `chipRemove`: `mousedown` and `click`
 * - `label`: `click`
 * - `item`: `mouseenter`, `mouseleave`, `mousedown`, `mouseup` and
 *   `click`
 *
 * They cancel the keys they handle, and the `mousedown` on the input
 * group, the chips, the clear and remove buttons, the trigger without
 * `inputInPopup` and the items, so focus stays in the input. The
 * positioner's mount places the popup and listens for presses and focus
 * outside it. The mounts on the positioner, the chips and an inline list
 * also read their CSS `direction`.
 *
 * It emits `RequestedOpen`, `RequestedClose`, `Picked`,
 * `RequestedInputValue`, `Highlighted` and `Settled`.
 *
 * History restore saves nothing of it: after Back, forward or a reload it
 * starts from `init`.
 *
 * @stability experimental
 * @category components
 * @since 0.1.0
 */
export declare const Combobox: import("@effect/ui/Component").Headless<{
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
    readonly open: boolean;
    readonly inputValue: string;
    readonly items: readonly {
        readonly value: string;
        readonly label: string;
        readonly disabled?: boolean | undefined;
        readonly group?: string | undefined;
        readonly row?: number | undefined;
    }[];
    readonly value?: string | readonly string[] | null | undefined;
    readonly multiple?: boolean | undefined;
    readonly filter?: "contains" | "endsWith" | "none" | "startsWith" | undefined;
    readonly filteredItems?: readonly {
        readonly value: string;
        readonly label: string;
        readonly disabled?: boolean | undefined;
        readonly group?: string | undefined;
        readonly row?: number | undefined;
    }[] | undefined;
    readonly locale?: string | undefined;
    readonly limit?: number | undefined;
    readonly autoHighlight?: boolean | undefined;
    readonly highlightItemOnHover?: boolean | undefined;
    readonly loopFocus?: boolean | undefined;
    readonly openOnInputClick?: boolean | undefined;
    readonly inputInPopup?: boolean | undefined;
    readonly inline?: boolean | undefined;
    readonly grid?: boolean | undefined;
    readonly virtualized?: boolean | undefined;
    readonly placeholder?: string | undefined;
    readonly disabled?: boolean | undefined;
    readonly readOnly?: boolean | undefined;
    readonly required?: boolean | undefined;
    readonly name?: string | undefined;
    readonly form?: string | undefined;
    readonly autoComplete?: string | undefined;
    readonly id?: string | undefined;
    readonly dir?: "ltr" | "rtl" | undefined;
    readonly modal?: boolean | undefined;
    readonly dismissLabel?: string | undefined;
    readonly removedLabel?: string | undefined;
    readonly finalFocus?: boolean | undefined;
    readonly holdExit?: boolean | undefined;
}, {
    readonly _tag: "Highlighted";
    readonly value: string | null;
    readonly index: number;
    readonly reason: "keyboard" | "none" | "pointer";
} | {
    readonly _tag: "Picked";
    readonly value: string | readonly string[] | null;
    readonly reason: "cancel-open" | "chip-remove-press" | "clear-press" | "close-press" | "escape-key" | "focus-out" | "input-change" | "input-clear" | "input-press" | "item-press" | "list-navigation" | "none" | "outside-press" | "trigger-press";
} | {
    readonly _tag: "RequestedClose";
    readonly reason: "cancel-open" | "chip-remove-press" | "clear-press" | "close-press" | "escape-key" | "focus-out" | "input-change" | "input-clear" | "input-press" | "item-press" | "list-navigation" | "none" | "outside-press" | "trigger-press";
} | {
    readonly _tag: "RequestedInputValue";
    readonly inputValue: string;
    readonly reason: "cancel-open" | "chip-remove-press" | "clear-press" | "close-press" | "escape-key" | "focus-out" | "input-change" | "input-clear" | "input-press" | "item-press" | "list-navigation" | "none" | "outside-press" | "trigger-press";
} | {
    readonly _tag: "RequestedOpen";
    readonly reason: "cancel-open" | "chip-remove-press" | "clear-press" | "close-press" | "escape-key" | "focus-out" | "input-change" | "input-clear" | "input-press" | "item-press" | "list-navigation" | "none" | "outside-press" | "trigger-press";
} | {
    readonly _tag: "Settled";
    readonly open: boolean;
}, {
    open: boolean;
    mounted: boolean;
    transitionStatus: Engine.TransitionStatus;
    inline: boolean;
    selected: string | readonly string[] | null;
    selectedItems: {
        readonly value: string;
        readonly label: string;
        readonly disabled?: boolean | undefined;
        readonly group?: string | undefined;
        readonly row?: number | undefined;
    }[];
    placeholder: boolean;
    disabled: boolean;
    readOnly: boolean;
    required: boolean;
    multiple: boolean;
    side: "bottom" | "inline-end" | "inline-start" | "left" | "right" | "top";
    align: "center" | "end" | "start";
    highlighted: string | null;
    openMethod: "keyboard" | "mouse" | "pen" | "touch" | null;
    items: readonly {
        readonly value: string;
        readonly label: string;
        readonly disabled?: boolean | undefined;
        readonly group?: string | undefined;
        readonly row?: number | undefined;
    }[];
    groups: readonly Engine.Group<string>[];
    listEmpty: boolean;
    label: import("@effect/ui/View").Part<"div", [], never>;
    value: import("@effect/ui/View").Part<"span", [], never>;
    inputGroup: import("@effect/ui/View").Part<"div", [], never>;
    input: import("@effect/ui/View").Part<"input", [], never>;
    trigger: import("@effect/ui/View").Part<"button", [], never>;
    icon: import("@effect/ui/View").Part<"span", [], never>;
    clear: (<B extends import("@effect/ui/View").PartTarget<"button">>({ element, keepMounted }: {
        readonly element: B;
        readonly keepMounted?: boolean | undefined;
    }) => ReturnType<B["attr"]> | undefined) & Pick<import("@effect/ui/View").Part<"button", [], never>, "~R">;
    chips: import("@effect/ui/View").Part<"div", [], never>;
    chip: (<B extends import("./internal/attributes.ts").Keyed<"div">>({ element, value }: {
        readonly element: B;
        readonly value: string;
    }) => ReturnType<B["attr"]>) & Pick<import("@effect/ui/View").Part<"div", [value: string], never>, "~R">;
    chipRemove: (<B extends import("@effect/ui/View").PartTarget<"button">>({ element, value }: {
        readonly element: B;
        readonly value: string;
    }) => ReturnType<B["attr"]>) & Pick<import("@effect/ui/View").Part<"button", [value: string], never>, "~R">;
    backdrop: import("@effect/ui/View").Part<"div", [], never>;
    positioner: import("@effect/ui/View").Part<"div", [], never>;
    popup: import("@effect/ui/View").Part<"div", [], never>;
    arrow: import("@effect/ui/View").Part<"div", [], never>;
    list: import("@effect/ui/View").Part<"div", [], never>;
    row: import("@effect/ui/View").Part<"div", [], never>;
    item: (<B extends import("./internal/attributes.ts").Keyed<"div">>({ element, value }: {
        readonly element: B;
        readonly value: string;
    }) => ReturnType<B["attr"]>) & Pick<import("@effect/ui/View").Part<"div", [value: string], never>, "~R">;
    itemIndicator: (<B extends import("@effect/ui/View").PartTarget<"span">>({ element, keepMounted, value }: {
        readonly element: B;
        readonly value: string;
        readonly keepMounted?: boolean | undefined;
    }) => ReturnType<B["attr"]> | undefined) & Pick<import("@effect/ui/View").Part<"span", [], never>, "~R">;
    group: (<B extends import("@effect/ui/View").PartTarget<"div">>({ element, group }: {
        readonly element: B;
        readonly group: string;
    }) => ReturnType<B["attr"]>) & Pick<import("@effect/ui/View").Part<"div", [group: string], never>, "~R">;
    groupLabel: (<B extends import("@effect/ui/View").PartTarget<"div">>({ element, group }: {
        readonly element: B;
        readonly group: string;
    }) => ReturnType<B["attr"]>) & Pick<import("@effect/ui/View").Part<"div", [group: string], never>, "~R">;
    separator: import("@effect/ui/View").Part<"div", [], never>;
    empty: import("@effect/ui/View").Part<"div", [], never>;
    status: import("@effect/ui/View").Part<"div", [], never>;
    finalFocus: import("@effect/ui/View").Part<string, [], never>;
}, never, never, never, never, never, never>;
export {};
//# sourceMappingURL=Combobox.d.ts.map
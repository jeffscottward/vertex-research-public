import * as UiSchema from "@effect/ui/UiSchema";
import * as Schema from "effect/Schema";
import * as Engine from "./internal/combobox.ts";
import { type TextFilter } from "./internal/filter.ts";
/**
 * One suggestion of an `Autocomplete`.
 *
 * **Details**
 *
 * - `value`: what identifies the item, in `Highlighted`. Unique among the
 *   items.
 * - `label`: the text matched while filtering, and put in the input when
 *   the item is picked.
 * - `disabled`: the item can be highlighted but not picked.
 * - `group`: the key of the group it's drawn in, for
 *   `autocomplete.groups`.
 * - `row`: the row it's drawn in, for `grid`. Neighbouring items of a
 *   group with the same `row` share a row.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const AutocompleteItem: Schema.Struct<{
    readonly value: Schema.String;
    readonly label: Schema.String;
    readonly disabled: Schema.optional<Schema.Boolean>;
    readonly group: Schema.optional<Schema.String>;
    readonly row: Schema.optional<Schema.Number>;
}>;
/**
 * One suggestion of an `Autocomplete`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type AutocompleteItem = typeof AutocompleteItem.Type;
/**
 * Why an `Autocomplete` asks to open, close or change its text.
 *
 * **Details**
 *
 * - `"trigger-press"`: a press on the trigger
 * - `"input-press"`: a press on the input or the input group
 * - `"outside-press"`: a press outside the autocomplete and the popup,
 *   other than on a scrollbar
 * - `"item-press"`: an item was picked, with the pointer or the keyboard
 * - `"close-press"`: the visually hidden dismiss button in the popup, for
 *   screen readers
 * - `"escape-key"`: Escape in the input
 * - `"list-navigation"`: ArrowDown or ArrowUp opened the popup
 * - `"focus-out"`: focus left the autocomplete and the popup
 * - `"input-change"`: the user edited the input's text
 * - `"input-clear"`: the user emptied the input
 * - `"clear-press"`: the clear button
 * - `"cancel-open"`: the press that opened it was released away from the
 *   trigger and the popup
 * - `"none"`: anything else, such as Enter with nothing highlighted
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const AutocompleteChangeReason: Schema.Literals<readonly ["trigger-press", "input-press", "outside-press", "item-press", "close-press", "escape-key", "list-navigation", "focus-out", "input-change", "input-clear", "clear-press", "cancel-open", "none"]>;
/**
 * Why an `Autocomplete` asks to open, close or change its text.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type AutocompleteChangeReason = typeof AutocompleteChangeReason.Type;
/**
 * What moved the highlight: `"keyboard"`, `"pointer"`, or `"none"` for
 * the autocomplete itself, as when it opens or the list changes.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const AutocompleteHighlightReason: Schema.Literals<readonly ["keyboard", "pointer", "none"]>;
/**
 * What moved the highlight.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type AutocompleteHighlightReason = typeof AutocompleteHighlightReason.Type;
/**
 * How an `Autocomplete` matches its items against the text.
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
export declare const AutocompleteFilterMode: Schema.Literals<readonly ["contains", "startsWith", "endsWith", "none"]>;
/**
 * How an `Autocomplete` matches its items against the text.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type AutocompleteFilterMode = typeof AutocompleteFilterMode.Type;
/**
 * How an `Autocomplete`'s text relates to its list.
 *
 * **Details**
 *
 * - `"list"`: the text filters the items
 * - `"both"`: the text filters the items, and the arrow keys show the
 *   highlighted item's label in the input
 * - `"inline"`: every item is drawn, and the arrow keys show the
 *   highlighted item's label in the input
 * - `"none"`: every item is drawn, and the input only shows the text
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const AutocompleteMode: Schema.Literals<readonly ["list", "both", "inline", "none"]>;
/**
 * How an `Autocomplete`'s text relates to its list.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type AutocompleteMode = typeof AutocompleteMode.Type;
/**
 * The props of an `Autocomplete`.
 *
 * **Details**
 *
 * - `open`: whether the popup shows. The autocomplete only asks, with
 *   `RequestedOpen` and `RequestedClose`.
 * - `value`: the input's text. The autocomplete only asks, with
 *   `Updated`.
 * - `items`: every suggestion, in the order they're drawn.
 * - `mode`: how the text relates to the list, as `AutocompleteMode`
 *   describes. `"list"` when left out.
 * - `filter`: how the text matches the items, with `mode` `"list"` or
 *   `"both"`. `"contains"` when left out.
 * - `filteredItems`: the items to draw, from the consumer's own filter,
 *   in place of `filter`.
 * - `locale`: the locale the filter compares in. The runtime's when left
 *   out.
 * - `limit`: the most items drawn. All of them when left out.
 * - `autoHighlight`: typing highlights the first match, so Enter picks
 *   it, and opening with the arrow keys highlights the first or last item.
 *   `"always"` also highlights the first item whenever the list shows.
 *   False when left out.
 * - `keepHighlight`: the highlight stays when the pointer leaves the
 *   list. False when left out.
 * - `highlightItemOnHover`: the pointer highlights the item it's over.
 *   True when left out.
 * - `loopFocus`: the arrow keys go past the ends of the list and around.
 *   True when left out.
 * - `openOnInputClick`: a press on the input opens the popup. False when
 *   left out.
 * - `submitOnItemClick`: picking an item submits the autocomplete's form.
 *   False when left out.
 * - `inline`: the list is drawn without a popup and is always expanded.
 *   False when left out.
 * - `inputInPopup`: the input is drawn inside the popup, and the trigger
 *   is the combobox that opens it. The `value` part shows the text in the
 *   trigger. False when left out.
 * - `grid`: the items are drawn in rows, by their `row`, and the list is
 *   a grid. False when left out.
 * - `virtualized`: the consumer draws only some of the items, so the
 *   autocomplete doesn't scroll the highlighted one into view; scroll to it
 *   on `Highlighted`. False when left out.
 * - `disabled`, `readOnly`, `required`, `name`, `form`: as on a native
 *   `<input>`, and put on the input. A read-only autocomplete opens and
 *   can be browsed but not changed.
 * - `id`: the input's id, unless the builder has one. Generated when left
 *   out.
 * - `dir`: the writing direction, for the horizontal arrow keys. When
 *   left out, the nearest `DirectionProvider`'s or, without one, the CSS
 *   `direction` of the popup or an inline list.
 * - `modal`: while open, the page doesn't scroll and a press outside only
 *   closes the popup. With `inputInPopup`, the popup is also a modal
 *   dialog that Tab doesn't leave. False when left out.
 * - `dismissLabel`: the name of the visually hidden dismiss button in the
 *   popup. `"Dismiss"` when left out.
 * - `holdExit`: keeps the closing popup shown, for an exit animation the
 *   consumer ends by clearing it.
 * - the `Positioning.PositionerFields`, for the popup, `topLayer: false`
 *   among them to draw it in place, as the module describes. `side` is
 *   `"bottom"` when left out, and the anchor is the input group, or the
 *   input without one.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const AutocompleteProps: Schema.Struct<{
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
    readonly value: Schema.String;
    readonly items: Schema.$Array<Schema.Struct<{
        readonly value: Schema.String;
        readonly label: Schema.String;
        readonly disabled: Schema.optional<Schema.Boolean>;
        readonly group: Schema.optional<Schema.String>;
        readonly row: Schema.optional<Schema.Number>;
    }>>;
    readonly mode: Schema.optional<Schema.Literals<readonly ["list", "both", "inline", "none"]>>;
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
    readonly autoHighlight: Schema.optional<Schema.Union<readonly [Schema.Boolean, Schema.Literal<"always">]>>;
    readonly keepHighlight: Schema.optional<Schema.Boolean>;
    readonly highlightItemOnHover: Schema.optional<Schema.Boolean>;
    readonly loopFocus: Schema.optional<Schema.Boolean>;
    readonly openOnInputClick: Schema.optional<Schema.Boolean>;
    readonly submitOnItemClick: Schema.optional<Schema.Boolean>;
    readonly inline: Schema.optional<Schema.Boolean>;
    readonly inputInPopup: Schema.optional<Schema.Boolean>;
    readonly grid: Schema.optional<Schema.Boolean>;
    readonly virtualized: Schema.optional<Schema.Boolean>;
    readonly disabled: Schema.optional<Schema.Boolean>;
    readonly readOnly: Schema.optional<Schema.Boolean>;
    readonly required: Schema.optional<Schema.Boolean>;
    readonly name: Schema.optional<Schema.String>;
    readonly form: Schema.optional<Schema.String>;
    readonly id: Schema.optional<Schema.String>;
    readonly dir: Schema.optional<Schema.Literals<readonly ["ltr", "rtl"]>>;
    readonly modal: Schema.optional<Schema.Boolean>;
    readonly dismissLabel: Schema.optional<Schema.String>;
    readonly holdExit: Schema.optional<Schema.Boolean>;
}>;
/**
 * The props of an `Autocomplete`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type AutocompleteProps = typeof AutocompleteProps.Type;
/**
 * What an `Autocomplete` emits.
 *
 * **Details**
 *
 * - `RequestedOpen`: asks for `open` to be true.
 * - `RequestedClose`: asks for `open` to be false.
 * - `Updated`: asks for `value` to be `value`, the new text. A pick asks
 *   for the picked label.
 * - `Highlighted`: reports that the highlighted item changed, to `value` at
 *   `index` in `autocomplete.items`, or to none with `null` and `-1`. For a
 *   virtualized list to scroll to it.
 * - `Settled`: reports that the popup's transitions ended, after it
 *   opened or closed.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const AutocompleteEvents: UiSchema.TaggedEnum<{
    readonly Highlighted: Schema.TaggedStruct<"Highlighted", {
        readonly value: Schema.NullOr<Schema.String>;
        readonly index: Schema.Number;
        readonly reason: Schema.Literals<readonly ["keyboard", "pointer", "none"]>;
    }>;
    readonly RequestedClose: Schema.TaggedStruct<"RequestedClose", {
        readonly reason: Schema.Literals<readonly ["trigger-press", "input-press", "outside-press", "item-press", "close-press", "escape-key", "list-navigation", "focus-out", "input-change", "input-clear", "clear-press", "cancel-open", "none"]>;
    }>;
    readonly RequestedOpen: Schema.TaggedStruct<"RequestedOpen", {
        readonly reason: Schema.Literals<readonly ["trigger-press", "input-press", "outside-press", "item-press", "close-press", "escape-key", "list-navigation", "focus-out", "input-change", "input-clear", "clear-press", "cancel-open", "none"]>;
    }>;
    readonly Settled: Schema.TaggedStruct<"Settled", {
        readonly open: Schema.Boolean;
    }>;
    readonly Updated: Schema.TaggedStruct<"Updated", {
        readonly value: Schema.String;
        readonly reason: Schema.Literals<readonly ["trigger-press", "input-press", "outside-press", "item-press", "close-press", "escape-key", "list-navigation", "focus-out", "input-change", "input-clear", "clear-press", "cancel-open", "none"]>;
    }>;
}>;
/**
 * What an `Autocomplete` emits.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type AutocompleteEvents = typeof AutocompleteEvents.Type;
/**
 * Where an autocomplete's popup is in its transitions: `"starting"` for
 * the first frame after it opens, `"ending"` while it closes, `null`
 * otherwise.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type AutocompleteTransitionStatus = Engine.TransitionStatus;
/**
 * A run of items to draw under one group label: the items whose `group`
 * is `key`, in order, and the same items split into rows by their
 * `row`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface AutocompleteGroup extends Engine.Group {
}
/**
 * The matchers an `Autocomplete` filters with, for a consumer's own
 * filter.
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
export interface AutocompleteFilter extends TextFilter {
}
/**
 * The `AutocompleteFilter` for a locale, the runtime's when left out. It's
 * cached, so calling it for each render is cheap.
 *
 * **Example** (Filtering suggestions the consumer fetched)
 *
 * ```ts
 * import { makeAutocompleteFilter } from "@effect/ui-kit"
 *
 * const filter = makeAutocompleteFilter("fr")
 * filter.contains("Crème brûlée", "creme") // true
 * ```
 *
 * @stability experimental
 * @category constructors
 * @since 0.1.0
 */
export declare const makeAutocompleteFilter: (locale?: string | undefined) => AutocompleteFilter;
/**
 * An autocomplete: an input that suggests completions from a list as the
 * user types.
 *
 * **Details**
 *
 * The parts also return plain values for markup that depends on them:
 * `open`, `mounted` (the popup shows, through its exit transition),
 * `transitionStatus`, `inline`, `disabled`, `readOnly`, `required`,
 * `side` and `align` (where the popup ended up), `highlighted` (the
 * value of the highlighted item), `openMethod`, which is `null` once the
 * popup closes, `items` (the filtered items to draw), `groups` and
 * `listEmpty`.
 *
 * Each part writes the attributes and handles the events that the
 * `Combobox` part of the same name does, listed under {@link Combobox},
 * over the ones the consumer set on the builder before the part. As
 * nothing is selected, the items have no `aria-selected`. Without
 * `inputInPopup`, the input also takes `name`, `form` and `required`.
 *
 * It emits `RequestedOpen`, `RequestedClose`, `Updated`, `Highlighted`
 * and `Settled`.
 *
 * History restore saves nothing of it: after Back, forward or a reload it
 * starts from `init`.
 *
 * @stability experimental
 * @category components
 * @since 0.1.0
 */
export declare const Autocomplete: import("@effect/ui/Component").Headless<{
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
    readonly value: string;
    readonly items: readonly {
        readonly value: string;
        readonly label: string;
        readonly disabled?: boolean | undefined;
        readonly group?: string | undefined;
        readonly row?: number | undefined;
    }[];
    readonly mode?: "both" | "inline" | "list" | "none" | undefined;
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
    readonly autoHighlight?: "always" | boolean | undefined;
    readonly keepHighlight?: boolean | undefined;
    readonly highlightItemOnHover?: boolean | undefined;
    readonly loopFocus?: boolean | undefined;
    readonly openOnInputClick?: boolean | undefined;
    readonly submitOnItemClick?: boolean | undefined;
    readonly inline?: boolean | undefined;
    readonly inputInPopup?: boolean | undefined;
    readonly grid?: boolean | undefined;
    readonly virtualized?: boolean | undefined;
    readonly disabled?: boolean | undefined;
    readonly readOnly?: boolean | undefined;
    readonly required?: boolean | undefined;
    readonly name?: string | undefined;
    readonly form?: string | undefined;
    readonly id?: string | undefined;
    readonly dir?: "ltr" | "rtl" | undefined;
    readonly modal?: boolean | undefined;
    readonly dismissLabel?: string | undefined;
    readonly holdExit?: boolean | undefined;
}, {
    readonly _tag: "Highlighted";
    readonly value: string | null;
    readonly index: number;
    readonly reason: "keyboard" | "none" | "pointer";
} | {
    readonly _tag: "RequestedClose";
    readonly reason: "cancel-open" | "clear-press" | "close-press" | "escape-key" | "focus-out" | "input-change" | "input-clear" | "input-press" | "item-press" | "list-navigation" | "none" | "outside-press" | "trigger-press";
} | {
    readonly _tag: "RequestedOpen";
    readonly reason: "cancel-open" | "clear-press" | "close-press" | "escape-key" | "focus-out" | "input-change" | "input-clear" | "input-press" | "item-press" | "list-navigation" | "none" | "outside-press" | "trigger-press";
} | {
    readonly _tag: "Settled";
    readonly open: boolean;
} | {
    readonly _tag: "Updated";
    readonly value: string;
    readonly reason: "cancel-open" | "clear-press" | "close-press" | "escape-key" | "focus-out" | "input-change" | "input-clear" | "input-press" | "item-press" | "list-navigation" | "none" | "outside-press" | "trigger-press";
}, {
    open: boolean;
    mounted: boolean;
    transitionStatus: Engine.TransitionStatus;
    inline: boolean;
    disabled: boolean;
    readOnly: boolean;
    required: boolean;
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
}, never, never, never, never, never, never>;
//# sourceMappingURL=Autocomplete.d.ts.map
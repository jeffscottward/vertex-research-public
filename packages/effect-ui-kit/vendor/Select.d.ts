/**
 * A button that opens a list of options, showing the selected one.
 *
 * `Select` is headless: it owns the keyboard and pointer behaviour, focus,
 * placement, the data attributes and the form inputs, and the consumer draws
 * the markup. The consumer owns whether the popup is open and what's
 * selected, passes them as `open` and `value`, and stores what the
 * `RequestedOpen`, `RequestedClose` and `Picked` events ask for. Values are
 * strings, and `items` lists every option with its label, in the order
 * they're drawn.
 *
 * **Anatomy**
 *
 * | Part              | Element                                              |
 * | :---------------- | :--------------------------------------------------- |
 * | `label`           | `<div>` that names the trigger                       |
 * | `trigger`         | `<button>` that opens the popup                      |
 * | `value`           | `<span>` inside the trigger, the selected label      |
 * | `icon`            | `<span>` inside the trigger                          |
 * | `backdrop`        | `<div>`, a manual popover under the positioner       |
 * | `positioner`      | `<div>`, a manual popover placed by the select       |
 * | `popup`           | `<div>` inside the positioner                        |
 * | `list`            | `<div>` inside the popup, when it holds more than items |
 * | `arrow`           | `<div>` inside the popup                             |
 * | `item`            | `<div>`, one per value, inside the popup or the list |
 * | `itemText`        | `<div>` inside an item, its label                    |
 * | `itemIndicator`   | `<span>` inside an item, shown while it's selected   |
 * | `group`           | `<div>` around items                                 |
 * | `groupLabel`      | `<div>` inside a group                               |
 * | `separator`       | `<div>` between items                                |
 * | `scrollUpArrow`   | `<div>` inside the popup                             |
 * | `scrollDownArrow` | `<div>` inside the popup                             |
 * | `finalFocus`      | any focusable element, focused on close              |
 *
 * Each part takes the consumer's builder and returns it with the part
 * applied, and the consumer adds the children. `item` and `itemIndicator`
 * take an options object, `{ element, value }`, and `group` and
 * `groupLabel` take `{ element, group }`, where `group` is the `group` of
 * the items inside. The scroll arrows take `{ element }`. `arrow`,
 * `itemIndicator` and the scroll arrows return `undefined` while they're
 * hidden; a `keepMounted` field keeps the indicator and the scroll arrows
 * drawn. Every `item` value has to be in `items`, and `item` keys its
 * element with the value.
 *
 * In a `Field`, wrap the trigger and the positioner in `field.focusWithin`
 * and draw the trigger with `field.member`, so focus moving into the popup
 * doesn't mark the field touched. Name it with `select.label`, not a field
 * label: `select.label` names the trigger, and a click on it focuses the
 * trigger without opening.
 *
 * The positioner is a manual popover, so it renders in the top layer and
 * needs no portal. The browser gives a popover a border, padding, a
 * background and `overflow: auto`, so reset those on the positioner and
 * the backdrop and style the popup instead.
 *
 * **CSS variables**
 *
 * Set on the positioner:
 *
 * - `--anchor-width`, `--anchor-height`: the trigger's size
 * - `--available-width`, `--available-height`: the space between the
 *   trigger and the edge of the collision boundary, for a `max-height`
 *
 * Set on the popup: `--transform-origin`, the point the popup grows from.
 *
 * **Data attributes**
 *
 * Each present with an empty value or absent, except `data-side`,
 * `data-align`, `data-popup-side`, `data-direction` and
 * `data-orientation`, which hold a value:
 *
 * - `trigger`: `data-popup-open`, `data-pressed`, `data-popup-side`,
 *   `data-disabled`, `data-readonly`, `data-required`,
 *   `data-placeholder`
 * - `value`: `data-placeholder`
 * - `icon`: `data-popup-open`
 * - `backdrop`: `data-open` / `data-closed`, `data-starting-style`,
 *   `data-ending-style`
 * - `positioner`: `data-open` / `data-closed`, `data-starting-style`,
 *   `data-ending-style`, `data-side`, `data-align`, `data-anchor-hidden`
 * - `popup`, `arrow`: as on the positioner, without
 *   `data-anchor-hidden`; the arrow adds `data-uncentered`
 * - `item`: `data-selected`, `data-highlighted`, `data-disabled`
 * - `separator`: `data-orientation`
 * - `scrollUpArrow`, `scrollDownArrow`: `data-direction`, `data-side`,
 *   `data-visible`
 *
 * `data-side` is `none` while the popup is aligned with the trigger.
 *
 * **Keyboard**
 *
 * On the trigger, Enter, Space, ArrowDown and ArrowUp open the popup and
 * move focus to the selected item, or to the first or, for ArrowUp, the
 * last item. Inside a vertical `Toolbar`, ArrowDown and ArrowUp move focus
 * instead. Typing a letter selects the next matching item without
 * opening. In the popup, ArrowDown, ArrowUp, Home and End move between
 * items, disabled ones included, and typing moves to the next item whose
 * label starts with what's typed, skipping disabled ones. Enter and Space
 * pick the focused item. Escape closes the popup, and Shift+Tab closes it
 * and returns focus to the trigger.
 *
 * **Placement**
 *
 * By default the popup covers the trigger, with the selected item over the
 * trigger's text, and grows as its list scrolls. It falls back to placing
 * the popup below the trigger when the trigger is within 20px of the top
 * or bottom of the viewport, when there's no room for the popup's
 * `min-height` (100px when unset), and for a select opened by touch.
 * While aligned, the positioner's `margin-top` and `margin-bottom` in CSS
 * are the gaps it keeps to the top and bottom of the viewport, 10px each
 * when unset. A margin of 0 puts it against that edge, also when the 0
 * comes from a reset such as `* { margin: 0 }`. A resize of the window
 * closes an aligned popup. Set
 * `alignItemWithTrigger: false` to always place it next to the trigger,
 * where the `Positioning` props apply and it flips when it doesn't fit.
 *
 * **In place**
 *
 * With `topLayer: false`, the backdrop and the positioner render in place
 * as ordinary elements, `hidden` while closed, and the popup is placed and
 * clipped inside its containing block, as `Positioning` describes. The
 * backdrop covers that block, and the select is never modal or aligned with
 * its trigger, whatever `modal` and `alignItemWithTrigger` say.
 *
 * **Form**
 *
 * With `name`, `required` or `autoComplete`, the trigger is wrapped in
 * a `display: contents` span that holds a visually hidden input, so
 * `required` blocks a form's submission, the browser can autofill it, and
 * the value is submitted. A `multiple` select submits one hidden input per
 * value. A `modal` select locks the page's scroll and blocks presses
 * outside, except on the trigger. An empty string counts as no value.
 *
 * **Example** (A theme picker in a field, with the open state and the value in the consumer's Model)
 *
 * ```ts import.meta.vitest
 * import { UiSchema } from "@effect/ui"
 * import { Html, HtmlServer } from "@effect/ui/html"
 * import { Field, Select } from "@effect/ui-kit"
 * import { Effect, Schema } from "effect"
 *
 * const themes = [
 *   { value: "light", label: "Light" },
 *   { value: "dark", label: "Dark" },
 *   { value: "system", label: "System" }
 * ]
 *
 * const SettingsMessage = UiSchema.TaggedEnum({
 *   RequestedOpenTheme: {},
 *   RequestedCloseTheme: {},
 *   PickedTheme: { theme: Schema.String }
 * })
 *
 * const Settings = Html.component({
 *   name: "Settings",
 *   model: Schema.Struct({ open: Schema.Boolean, theme: Schema.String }),
 *   message: SettingsMessage
 * }).make({
 *   init: () => ({ open: false, theme: "system" }),
 *   update: {
 *     RequestedOpenTheme: ($) => $.evolve({ open: true }),
 *     RequestedCloseTheme: ($) => $.evolve({ open: false }),
 *     PickedTheme: ($, { theme }) => $.evolve({ theme })
 *   },
 *   view: (h, model) =>
 *     Field(h, {
 *       props: { filled: true },
 *       view: (field) =>
 *         Select(h, {
 *           props: { open: model.open, value: model.theme, items: themes, name: "theme", disabled: field.disabled },
 *           onEmit: {
 *             RequestedOpen: () => SettingsMessage.RequestedOpenTheme(),
 *             RequestedClose: () => SettingsMessage.RequestedCloseTheme(),
 *             Picked: ({ value }) => SettingsMessage.PickedTheme({ theme: String(value) }),
 *             Settled: () => undefined
 *           },
 *           view: (select) =>
 *             field.root(h.div).children(
 *               select.label(h.div).children("Theme"),
 *               field.focusWithin(h.div).children(
 *                 select.trigger(field.member(h.button)).children(select.value(h.span), select.icon(h.span).children("▾")),
 *                 select.positioner(h.div).children(
 *                   select.popup(h.div).children(
 *                     themes.map(({ label, value }) =>
 *                       select.item({ element: h.div, value }).children(
 *                         select.itemText(h.div).children(label),
 *                         select.itemIndicator({ element: h.span, value })?.children("✓")
 *                       )
 *                     )
 *                   )
 *                 )
 *               )
 *             )
 *         })
 *     })
 * })
 *
 * // The trigger is a combobox that shows the selected theme.
 * const { html } = await Effect.runPromise(HtmlServer.renderToHtml(Settings, {}))
 * if (!/<button[^>]* role="combobox"[^>]*>.*System/.test(html)) throw new Error("the trigger doesn't show the theme")
 * ```
 *
 * @stability experimental
 * @since 0.1.0
 */
import * as Command from "@effect/ui/Command";
import type * as Component from "@effect/ui/Component";
import * as UiSchema from "@effect/ui/UiSchema";
import * as View from "@effect/ui/View";
import * as Schema from "effect/Schema";
import { valueSchema } from "./internal/formInputs.ts";
declare const itemSchema: <S extends Schema.Codec<string, string>>(value: S) => Schema.Struct<{
    readonly value: S;
    readonly label: Schema.String;
    readonly disabled: Schema.optional<Schema.Boolean>;
}>;
/**
 * One option of a `Select`: the value it submits, the text the trigger shows
 * and typeahead matches, and whether it can be picked.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const SelectItem: Schema.Struct<{
    readonly value: Schema.String;
    readonly label: Schema.String;
    readonly disabled: Schema.optional<Schema.Boolean>;
}>;
/**
 * One option of a `Select`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type SelectItem<V extends string = string> = ReturnType<typeof itemSchema<Schema.Codec<V, string>>>["Type"];
/**
 * What a `Select` holds: one value, the values of a `multiple` select, or
 * `null` for none. An empty string counts as no value too.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const SelectValue: Schema.NullOr<Schema.Union<readonly [Schema.String, Schema.$Array<Schema.String>]>>;
/**
 * What a `Select` holds.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type SelectValue<V extends string = string> = ReturnType<typeof valueSchema<Schema.Codec<V, string>>>["Type"];
/**
 * How the select was opened or closed: `"keyboard"` for a key or a click
 * from no pointer.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const SelectInteraction: Schema.Literals<readonly ["mouse", "touch", "pen", "keyboard"]>;
/**
 * How the select was opened or closed.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type SelectInteraction = typeof SelectInteraction.Type;
/**
 * Why a `Select` asks to open, close or change its value.
 *
 * **Details**
 *
 * - `"trigger-press"`: a press, or Enter or Space, on the trigger
 * - `"list-navigation"`: ArrowDown or ArrowUp on the closed trigger
 * - `"item-press"`: an item was picked
 * - `"outside-press"`: a press outside the trigger and the popup, other
 *   than on a scrollbar
 * - `"escape-key"`: Escape in the popup or on the open trigger
 * - `"focus-out"`: focus left the trigger and the popup, or Shift+Tab in
 *   the popup
 * - `"close-press"`: the visually hidden dismiss button in a `modal`
 *   popup, for screen readers
 * - `"cancel-open"`: the press that opened it was released away from the
 *   trigger and the popup
 * - `"window-resize"`: the window resized while the popup covered the
 *   trigger
 * - `"none"`: typeahead on the closed trigger, autofill, or focus coming
 *   back to the trigger while the popup covers it
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const SelectChangeReason: Schema.Literals<readonly ["trigger-press", "list-navigation", "item-press", "outside-press", "escape-key", "focus-out", "close-press", "cancel-open", "window-resize", "none"]>;
/**
 * Why a `Select` asks to open, close or change its value.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type SelectChangeReason = typeof SelectChangeReason.Type;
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
    readonly items: Schema.$Array<Schema.Struct<{
        readonly value: S;
        readonly label: Schema.String;
        readonly disabled: Schema.optional<Schema.Boolean>;
    }>>;
    readonly value: Schema.optional<Schema.NullOr<Schema.Union<readonly [S, Schema.$Array<S>]>>>;
    readonly multiple: Schema.optional<Schema.Boolean>;
    readonly placeholder: Schema.optional<Schema.String>;
    readonly disabled: Schema.optional<Schema.Boolean>;
    readonly readOnly: Schema.optional<Schema.Boolean>;
    readonly required: Schema.optional<Schema.Boolean>;
    readonly name: Schema.optional<Schema.String>;
    readonly form: Schema.optional<Schema.String>;
    readonly autoComplete: Schema.optional<Schema.String>;
    readonly id: Schema.optional<Schema.String>;
    readonly modal: Schema.optional<Schema.Boolean>;
    readonly dismissLabel: Schema.optional<Schema.String>;
    readonly highlightItemOnHover: Schema.optional<Schema.Boolean>;
    readonly alignItemWithTrigger: Schema.optional<Schema.Boolean>;
    readonly finalFocus: Schema.optional<Schema.Boolean>;
    readonly holdExit: Schema.optional<Schema.Boolean>;
}>;
/**
 * The props of a `Select`.
 *
 * **Details**
 *
 * - `open`: whether the popup shows. The select only asks, with `RequestedOpen`
 *   and `RequestedClose`.
 * - `items`: every option, in the order they're drawn. Navigation,
 *   typeahead and the trigger's text read them, so list each item drawn.
 * - `value`: the selected value, or values with `multiple`. `null` when
 *   left out. The select only asks, with `Picked`.
 * - `multiple`: more than one item can be selected, and picking one
 *   leaves the popup open. False when left out.
 * - `placeholder`: the trigger's text while nothing is selected.
 * - `disabled`, `readOnly`, `required`: as on a native `<select>`.
 *   A read-only select opens and can be browsed but not changed.
 * - `name`, `form`, `autoComplete`: the form field.
 * - `id`: the trigger's id. Generated when left out.
 * - `modal`: while open, the page doesn't scroll, a press outside only
 *   closes the popup, and screen readers see only the trigger and the
 *   popup. True when left out.
 * - `dismissLabel`: the name of the visually hidden dismiss button in a
 *   `modal` popup. `"Dismiss"` when left out.
 * - `highlightItemOnHover`: the pointer highlights the item it's over.
 *   True when left out.
 * - `alignItemWithTrigger`: the popup covers the trigger, with the
 *   selected item over the trigger's text. True when left out. It's off for
 *   a select opened by touch, and falls back to placing the popup next to
 *   the trigger when there isn't room.
 * - `finalFocus`: on close, focus goes back to the trigger, or to a
 *   `finalFocus` part. False leaves it where it is. True when left out.
 * - `holdExit`: keeps the closing popup shown, for an exit animation the
 *   consumer ends by clearing it.
 * - the `Positioning.PositionerFields`, for the popup when it isn't
 *   aligned with the trigger. `side` is `"bottom"` when left out.
 *   `topLayer: false` draws the backdrop and the positioner in place, as
 *   the module describes.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const SelectProps: Schema.Struct<{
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
    readonly items: Schema.$Array<Schema.Struct<{
        readonly value: Schema.String;
        readonly label: Schema.String;
        readonly disabled: Schema.optional<Schema.Boolean>;
    }>>;
    readonly value: Schema.optional<Schema.NullOr<Schema.Union<readonly [Schema.String, Schema.$Array<Schema.String>]>>>;
    readonly multiple: Schema.optional<Schema.Boolean>;
    readonly placeholder: Schema.optional<Schema.String>;
    readonly disabled: Schema.optional<Schema.Boolean>;
    readonly readOnly: Schema.optional<Schema.Boolean>;
    readonly required: Schema.optional<Schema.Boolean>;
    readonly name: Schema.optional<Schema.String>;
    readonly form: Schema.optional<Schema.String>;
    readonly autoComplete: Schema.optional<Schema.String>;
    readonly id: Schema.optional<Schema.String>;
    readonly modal: Schema.optional<Schema.Boolean>;
    readonly dismissLabel: Schema.optional<Schema.String>;
    readonly highlightItemOnHover: Schema.optional<Schema.Boolean>;
    readonly alignItemWithTrigger: Schema.optional<Schema.Boolean>;
    readonly finalFocus: Schema.optional<Schema.Boolean>;
    readonly holdExit: Schema.optional<Schema.Boolean>;
}>;
/**
 * The props of a `Select`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type SelectProps<V extends string = string> = ReturnType<typeof propsSchema<Schema.Codec<V, string>>>["Type"];
declare const eventsSchema: <S extends Schema.Codec<string, string>>(value: S) => UiSchema.TaggedEnum<{
    readonly Picked: Schema.TaggedStruct<"Picked", {
        readonly value: Schema.NullOr<Schema.Union<readonly [S, Schema.$Array<S>]>>;
        readonly reason: Schema.Literals<readonly ["trigger-press", "list-navigation", "item-press", "outside-press", "escape-key", "focus-out", "close-press", "cancel-open", "window-resize", "none"]>;
    }>;
    readonly RequestedClose: Schema.TaggedStruct<"RequestedClose", {
        readonly reason: Schema.Literals<readonly ["trigger-press", "list-navigation", "item-press", "outside-press", "escape-key", "focus-out", "close-press", "cancel-open", "window-resize", "none"]>;
    }>;
    readonly RequestedOpen: Schema.TaggedStruct<"RequestedOpen", {
        readonly reason: Schema.Literals<readonly ["trigger-press", "list-navigation", "item-press", "outside-press", "escape-key", "focus-out", "close-press", "cancel-open", "window-resize", "none"]>;
    }>;
    readonly Settled: Schema.TaggedStruct<"Settled", {
        readonly open: Schema.Boolean;
    }>;
}>;
type SelectEventsSchema<V extends string> = ReturnType<typeof eventsSchema<Schema.Codec<V, string>>>;
/**
 * What a `Select` emits.
 *
 * **Details**
 *
 * - `RequestedOpen`: asks for `open` to be true.
 * - `RequestedClose`: asks for `open` to be false.
 * - `Picked`: asks for `value` to be `value`, the whole new selection.
 * - `Settled`: reports that the popup's transitions ended, after it
 *   opened or closed.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const SelectEvents: UiSchema.TaggedEnum<{
    readonly Picked: Schema.TaggedStruct<"Picked", {
        readonly value: Schema.NullOr<Schema.Union<readonly [Schema.String, Schema.$Array<Schema.String>]>>;
        readonly reason: Schema.Literals<readonly ["trigger-press", "list-navigation", "item-press", "outside-press", "escape-key", "focus-out", "close-press", "cancel-open", "window-resize", "none"]>;
    }>;
    readonly RequestedClose: Schema.TaggedStruct<"RequestedClose", {
        readonly reason: Schema.Literals<readonly ["trigger-press", "list-navigation", "item-press", "outside-press", "escape-key", "focus-out", "close-press", "cancel-open", "window-resize", "none"]>;
    }>;
    readonly RequestedOpen: Schema.TaggedStruct<"RequestedOpen", {
        readonly reason: Schema.Literals<readonly ["trigger-press", "list-navigation", "item-press", "outside-press", "escape-key", "focus-out", "close-press", "cancel-open", "window-resize", "none"]>;
    }>;
    readonly Settled: Schema.TaggedStruct<"Settled", {
        readonly open: Schema.Boolean;
    }>;
}>;
/**
 * What a `Select` emits.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type SelectEvents<V extends string = string> = SelectEventsSchema<V>["Type"];
/**
 * Where a select's popup is in its transitions: `"starting"` for the
 * first frame after it opens, `"ending"` while it closes, `null` otherwise.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type SelectTransitionStatus = "starting" | "ending" | null;
/**
 * Creates a select whose selected values, items, `item` and `itemIndicator`
 * parts and `Picked` event use the supplied string-valued schema. Autofill
 * selects only a matching item.
 *
 * The schema must encode to a string. Create the component once at module
 * level: each call creates a new component. The existing `Select` export
 * uses `Schema.String`.
 *
 * **Example** (A select typed by a literal union)
 *
 * ```ts import.meta.vitest
 * import { UiSchema } from "@effect/ui"
 * import { Html, HtmlServer } from "@effect/ui/html"
 * import { makeSelect } from "@effect/ui-kit"
 * import { Effect, Schema } from "effect"
 *
 * const Theme = Schema.Literals(["light", "dark"])
 * const ThemeSelect = makeSelect({ value: Theme })
 * const items = [{ value: "light", label: "Light" }, { value: "dark", label: "Dark" }] as const
 *
 * const Message = UiSchema.TaggedEnum({
 *   PickedTheme: { theme: Theme },
 *   Toggled: { open: Schema.Boolean }
 * })
 *
 * const Settings = Html.component({
 *   name: "Settings",
 *   model: Schema.Struct({ theme: Theme, open: Schema.Boolean }),
 *   message: Message
 * }).make({
 *   init: () => ({ theme: "light" as const, open: false }),
 *   update: {
 *     PickedTheme: ($, { theme }) => $.evolve({ theme }),
 *     Toggled: ($, { open }) => $.evolve({ open })
 *   },
 *   view: (h, model) =>
 *     ThemeSelect(h, {
 *       props: { open: model.open, value: model.theme, items },
 *       onEmit: {
 *         // `value` is "light" | "dark" | ReadonlyArray<"light" | "dark"> | null
 *         Picked: ({ value }) => typeof value === "string" ? Message.PickedTheme({ theme: value }) : undefined,
 *         RequestedOpen: () => Message.Toggled({ open: true }),
 *         RequestedClose: () => Message.Toggled({ open: false }),
 *         Settled: () => undefined
 *       },
 *       view: (select) => select.trigger(h.button).children(select.value(h.span))
 *     })
 * })
 *
 * const { html } = await Effect.runPromise(HtmlServer.renderToHtml(Settings, {}))
 * if (!html.includes("Light")) throw new Error("the trigger doesn't show the value")
 * ```
 *
 * @stability experimental
 * @category components
 * @since 0.1.0
 */
export declare const makeSelect: <V extends string>(options: {
    readonly value: Schema.Codec<V, string>;
}) => Component.Headless<{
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
        readonly x: number;
        readonly y: number;
        readonly width: number;
        readonly height: number;
    } | {
        readonly id: string;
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
    readonly items: readonly {
        readonly value: V;
        readonly label: string;
        readonly disabled?: boolean | undefined;
    }[];
    readonly value?: V | readonly V[] | null | undefined;
    readonly multiple?: boolean | undefined;
    readonly placeholder?: string | undefined;
    readonly disabled?: boolean | undefined;
    readonly readOnly?: boolean | undefined;
    readonly required?: boolean | undefined;
    readonly name?: string | undefined;
    readonly form?: string | undefined;
    readonly autoComplete?: string | undefined;
    readonly id?: string | undefined;
    readonly modal?: boolean | undefined;
    readonly dismissLabel?: string | undefined;
    readonly highlightItemOnHover?: boolean | undefined;
    readonly alignItemWithTrigger?: boolean | undefined;
    readonly finalFocus?: boolean | undefined;
    readonly holdExit?: boolean | undefined;
}, {
    readonly _tag: "Picked";
    readonly value: V | readonly V[] | null;
    readonly reason: "cancel-open" | "close-press" | "escape-key" | "focus-out" | "item-press" | "list-navigation" | "none" | "outside-press" | "trigger-press" | "window-resize";
} | {
    readonly _tag: "RequestedClose";
    readonly reason: "cancel-open" | "close-press" | "escape-key" | "focus-out" | "item-press" | "list-navigation" | "none" | "outside-press" | "trigger-press" | "window-resize";
} | {
    readonly _tag: "RequestedOpen";
    readonly reason: "cancel-open" | "close-press" | "escape-key" | "focus-out" | "item-press" | "list-navigation" | "none" | "outside-press" | "trigger-press" | "window-resize";
} | {
    readonly _tag: "Settled";
    readonly open: boolean;
}, {
    open: boolean;
    mounted: boolean;
    transitionStatus: SelectTransitionStatus;
    selected: V | readonly V[] | null;
    placeholder: boolean;
    disabled: boolean;
    readOnly: boolean;
    required: boolean;
    multiple: boolean;
    side: string;
    align: "center" | "end" | "start";
    alignedWithTrigger: boolean;
    highlighted: V | null;
    openMethod: "keyboard" | "mouse" | "pen" | "touch" | null;
    label: View.Part<"div", [], never>;
    trigger: View.Part<"button", [], never>;
    value: View.Part<"span", [], never>;
    icon: View.Part<"span", [], never>;
    backdrop: View.Part<"div", [], never>;
    positioner: View.Part<"div", [], never>;
    popup: View.Part<"div", [], never>;
    list: View.Part<"div", [], never>;
    arrow: (<B extends View.PartTarget<"div">>(element: B) => ReturnType<B["attr"]> | undefined) & Pick<View.Part<"div", [], never>, "~R">;
    item: (<B extends import("./internal/attributes.ts").Keyed<"div">>({ element, value }: {
        readonly element: B;
        readonly value: V;
    }) => ReturnType<B["attr"]>) & Pick<View.Part<"div", [value: V], never>, "~R">;
    itemText: View.Part<"div", [], never>;
    itemIndicator: (<B extends View.PartTarget<"span">>({ element, keepMounted, value }: {
        readonly element: B;
        readonly value: V;
        readonly keepMounted?: boolean | undefined;
    }) => ReturnType<B["attr"]> | undefined) & Pick<View.Part<"span", [], never>, "~R">;
    group: (<B extends View.PartTarget<"div">>({ element, group }: {
        readonly element: B;
        readonly group: string;
    }) => ReturnType<B["attr"]>) & Pick<View.Part<"div", [group: string], never>, "~R">;
    groupLabel: (<B extends View.PartTarget<"div">>({ element, group }: {
        readonly element: B;
        readonly group: string;
    }) => ReturnType<B["attr"]>) & Pick<View.Part<"div", [group: string], never>, "~R">;
    separator: View.Part<"div", [], never>;
    scrollUpArrow: (<B extends View.PartTarget<"div">>({ element, keepMounted }: {
        readonly element: B;
        readonly keepMounted?: boolean | undefined;
    }) => ReturnType<B["attr"]> | undefined) & Pick<View.Part<"div", [], never>, "~R">;
    scrollDownArrow: (<B extends View.PartTarget<"div">>({ element, keepMounted }: {
        readonly element: B;
        readonly keepMounted?: boolean | undefined;
    }) => ReturnType<B["attr"]> | undefined) & Pick<View.Part<"div", [], never>, "~R">;
    finalFocus: View.Part<string, [], never>;
}, Exclude<View.PartRequirements<V>, Command.FrameworkService>, never, never, never, never, never>;
/**
 * A select: a button that opens a list of options, the selected one shown on
 * the button.
 *
 * **Details**
 *
 * The parts also return plain values for markup that depends on them:
 * `open`, `mounted` (the popup shows, through its exit transition),
 * `transitionStatus`, `selected` (the `value` prop, or `null`),
 * `placeholder` (nothing is selected), `disabled`, `readOnly`,
 * `required`, `multiple`, `side` and `align` (where the popup ended up,
 * `side` being `"none"` while it's aligned with the trigger),
 * `alignedWithTrigger`, `highlighted` (the value of the item with focus) and
 * `openMethod`, which is `null` once the popup closes.
 *
 * Each part's attributes win over the ones the consumer set on the builder
 * before the part, including the ones a state leaves absent. Besides the
 * ones under **Data attributes** in the module docs, they are:
 *
 * - `trigger`: `id`, which the `id` prop sets, `type="button"`,
 *   `role="combobox"`, `aria-haspopup="listbox"`, `aria-expanded`,
 *   `aria-readonly`, `aria-required`, `disabled`, no `aria-disabled`,
 *   `aria-controls` while open, pointing at the list or else the popup, and
 *   `aria-labelledby` pointing at `label` unless the builder has one
 * - `label`: `id`
 * - `backdrop`, `positioner`: `role="presentation"` and
 *   `popover="manual"`
 * - `popup`: `id`, `tabindex="-1"`, and `role="listbox"`,
 *   `aria-multiselectable`, `aria-readonly` and `aria-labelledby`
 *   pointing at `label` unless the builder has a name, or
 *   `role="presentation"` when a `list` is drawn inside it
 * - `list`: `id`, `role="listbox"`, `aria-multiselectable`,
 *   `aria-readonly`, and `aria-labelledby` as on the popup
 * - `item`: `id`, `role="option"`, `aria-selected`, `aria-disabled`,
 *   and `tabindex`, `"0"` while it's highlighted in an open popup and
 *   `"-1"` otherwise
 * - `group`: `role="group"` and `aria-labelledby` pointing at its
 *   `groupLabel`
 * - `groupLabel`: `id` and `aria-hidden="true"`
 * - `icon`, `arrow`, `itemIndicator`, `scrollUpArrow`,
 *   `scrollDownArrow`: `aria-hidden="true"`, and `id` on the arrow
 * - `separator`: `role="separator"`, `aria-orientation="horizontal"`
 *
 * With `modal`, the positioner also holds a visually hidden Dismiss button
 * for screen readers.
 *
 * The parts handle these events on a layer of their own, so the
 * consumer's handlers for them still run:
 *
 * - `trigger`: `mousedown`, `mouseup`, `click` and `keydown`
 * - `label`: `click`
 * - `popup`: `keydown` and `keyup`
 * - `item`: `mouseenter`, `mouseleave`, `mousedown`, `mouseup` and
 *   `click`
 *
 * The trigger and the popup cancel the keys they handle. The positioner's
 * mount places the popup, moves focus into it, scrolls it and listens for
 * presses and focus outside it. If it opens during `mousedown`, it cancels
 * the default action to keep focus in the popup.
 *
 * It emits `RequestedOpen`, `RequestedClose`, `Picked` and `Settled`.
 *
 * History restore saves nothing of it: after Back, forward or a reload it
 * starts from `init`.
 *
 * @stability experimental
 * @category components
 * @since 0.1.0
 */
export declare const Select: Component.Headless<{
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
        readonly x: number;
        readonly y: number;
        readonly width: number;
        readonly height: number;
    } | {
        readonly id: string;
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
    readonly items: readonly {
        readonly value: string;
        readonly label: string;
        readonly disabled?: boolean | undefined;
    }[];
    readonly value?: string | readonly string[] | null | undefined;
    readonly multiple?: boolean | undefined;
    readonly placeholder?: string | undefined;
    readonly disabled?: boolean | undefined;
    readonly readOnly?: boolean | undefined;
    readonly required?: boolean | undefined;
    readonly name?: string | undefined;
    readonly form?: string | undefined;
    readonly autoComplete?: string | undefined;
    readonly id?: string | undefined;
    readonly modal?: boolean | undefined;
    readonly dismissLabel?: string | undefined;
    readonly highlightItemOnHover?: boolean | undefined;
    readonly alignItemWithTrigger?: boolean | undefined;
    readonly finalFocus?: boolean | undefined;
    readonly holdExit?: boolean | undefined;
}, {
    readonly _tag: "Picked";
    readonly value: string | readonly string[] | null;
    readonly reason: "cancel-open" | "close-press" | "escape-key" | "focus-out" | "item-press" | "list-navigation" | "none" | "outside-press" | "trigger-press" | "window-resize";
} | {
    readonly _tag: "RequestedClose";
    readonly reason: "cancel-open" | "close-press" | "escape-key" | "focus-out" | "item-press" | "list-navigation" | "none" | "outside-press" | "trigger-press" | "window-resize";
} | {
    readonly _tag: "RequestedOpen";
    readonly reason: "cancel-open" | "close-press" | "escape-key" | "focus-out" | "item-press" | "list-navigation" | "none" | "outside-press" | "trigger-press" | "window-resize";
} | {
    readonly _tag: "Settled";
    readonly open: boolean;
}, {
    open: boolean;
    mounted: boolean;
    transitionStatus: SelectTransitionStatus;
    selected: string | readonly string[] | null;
    placeholder: boolean;
    disabled: boolean;
    readOnly: boolean;
    required: boolean;
    multiple: boolean;
    side: string;
    align: "center" | "end" | "start";
    alignedWithTrigger: boolean;
    highlighted: string | null;
    openMethod: "keyboard" | "mouse" | "pen" | "touch" | null;
    label: View.Part<"div", [], never>;
    trigger: View.Part<"button", [], never>;
    value: View.Part<"span", [], never>;
    icon: View.Part<"span", [], never>;
    backdrop: View.Part<"div", [], never>;
    positioner: View.Part<"div", [], never>;
    popup: View.Part<"div", [], never>;
    list: View.Part<"div", [], never>;
    arrow: (<B extends View.PartTarget<"div">>(element: B) => ReturnType<B["attr"]> | undefined) & Pick<View.Part<"div", [], never>, "~R">;
    item: (<B extends import("./internal/attributes.ts").Keyed<"div">>({ element, value }: {
        readonly element: B;
        readonly value: string;
    }) => ReturnType<B["attr"]>) & Pick<View.Part<"div", [value: string], never>, "~R">;
    itemText: View.Part<"div", [], never>;
    itemIndicator: (<B extends View.PartTarget<"span">>({ element, keepMounted, value }: {
        readonly element: B;
        readonly value: string;
        readonly keepMounted?: boolean | undefined;
    }) => ReturnType<B["attr"]> | undefined) & Pick<View.Part<"span", [], never>, "~R">;
    group: (<B extends View.PartTarget<"div">>({ element, group }: {
        readonly element: B;
        readonly group: string;
    }) => ReturnType<B["attr"]>) & Pick<View.Part<"div", [group: string], never>, "~R">;
    groupLabel: (<B extends View.PartTarget<"div">>({ element, group }: {
        readonly element: B;
        readonly group: string;
    }) => ReturnType<B["attr"]>) & Pick<View.Part<"div", [group: string], never>, "~R">;
    separator: View.Part<"div", [], never>;
    scrollUpArrow: (<B extends View.PartTarget<"div">>({ element, keepMounted }: {
        readonly element: B;
        readonly keepMounted?: boolean | undefined;
    }) => ReturnType<B["attr"]> | undefined) & Pick<View.Part<"div", [], never>, "~R">;
    scrollDownArrow: (<B extends View.PartTarget<"div">>({ element, keepMounted }: {
        readonly element: B;
        readonly keepMounted?: boolean | undefined;
    }) => ReturnType<B["attr"]> | undefined) & Pick<View.Part<"div", [], never>, "~R">;
    finalFocus: View.Part<string, [], never>;
}, never, never, never, never, never, never>;
export {};
//# sourceMappingURL=Select.d.ts.map
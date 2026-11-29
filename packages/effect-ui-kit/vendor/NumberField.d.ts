/**
 * A controlled input for a number, with stepper buttons and an area to drag
 * across. Pass the current value as `value`, a number or `null` for an
 * empty field, and store the one `Updated` carries. Your view supplies the
 * markup; the component formats and parses the text for a locale, steps the
 * value from the keyboard, the buttons, the wheel and a drag, and adds the
 * ARIA and data attributes. It is a headless component, because it keeps the
 * text being typed and the press or drag under way.
 *
 * **Anatomy**
 *
 * | Part              | Element                                              |
 * | :---------------- | :--------------------------------------------------- |
 * | `root`            | any element that can contain an `<input>`, around every other part |
 * | `group`           | any element, `role="group"`, around the input and the buttons |
 * | `input`           | `<input>`, the text field                           |
 * | `decrement`       | `<button>`                                           |
 * | `increment`       | `<button>`                                           |
 * | `scrubArea`       | any element, dragged across to change the value      |
 * | `scrubAreaCursor` | any element inside the scrub area, shown during a drag |
 *
 * `root`, `group`, `input` and `scrubAreaCursor` each take the consumer's
 * builder and return it, so the consumer goes on chaining and adds children
 * with `.children(...)`. The others take an options object and return its
 * `element`:
 *
 * - `decrement({ element, disabled })` and `increment({ element, disabled })`:
 *   `disabled` makes that one button unavailable.
 * - `scrubArea({ element, direction, pixelSensitivity, teleportDistance })`:
 *   `direction` is `"horizontal"` by default, or `"vertical"`.
 *   `pixelSensitivity`, `2` by default, is how many pixels the pointer
 *   moves before the value changes. `teleportDistance` is how far the
 *   cursor goes from the scrub area before it comes back in on the other
 *   side. Without it the cursor wraps at the edges of the viewport.
 *
 * `root` adds a visually hidden `<input type="number">` after the
 * children you chain, which holds the form value. `scrubAreaCursor` returns
 * `undefined` unless a drag holds the pointer lock, so write
 * `numberField.scrubAreaCursor(h.span)?.children(icon)`.
 *
 * The parts also return `value`, `inputValue`, the text the input shows,
 * `disabled`, `readOnly`, `required` and `scrubbing`, for markup that
 * depends on them.
 *
 * The kit sets no look. A button and the scrub area get `user-select: none`
 * and the scrub area `touch-action: none`. The cursor is a popover, so it
 * sits in the top layer, and it gets `position: fixed`, its `inset`,
 * `margin: 0`, `pointer-events: none` and the `transform` that moves it.
 * A browser also gives a popover a border, padding, a background and
 * `overflow: auto`, so reset those on the cursor.
 *
 * **Naming**
 *
 * Name the input with a `<label for>`, an `aria-label`, or a `Field`: draw
 * it with `numberField.input(field.control(h.input))` and pass
 * `disabled: field.disabled`. The input keeps the id its builder has, the
 * field's or your own, and gets a generated one otherwise. Each button
 * points at it with `aria-controls`. The buttons default to `aria-label`
 * "Decrease" and "Increase"; set `aria-label` on each builder to override
 * or localize them.
 *
 * **Data attributes**
 *
 * On every part, each present with an empty value or absent:
 *
 * - `data-disabled`: on a button, also while the value is at that
 *   button's bound or the button has `disabled`
 * - `data-readonly`
 * - `data-required`
 * - `data-scrubbing`: a drag on a scrub area is under way
 *
 * A `Field`'s data attributes, such as `data-invalid` and `data-touched`, go
 * on its own parts and on the input `field.control` decorates.
 *
 * **Keyboard**
 *
 * On the input:
 *
 * - ArrowUp and ArrowDown add `step` and take it away
 * - Shift with an arrow moves by `largeStep`, and Alt by `smallStep`
 * - Home and End go to `min` and `max`, when they are set
 *
 * Only the characters the locale and the format can show may be typed: its
 * digits, separators, signs, and the currency or unit. A second sign or
 * decimal separator is refused unless the selection replaces the first.
 * Digits of the Arabic-Indic, Persian, fullwidth and Han systems are read
 * too, and so are a typed percent or permille sign. Pasted text goes in at
 * the caret without the characters that may not be typed, and is dropped
 * unless the text then reads as a number. The buttons have
 * `tabindex="-1"`, as the arrows do their job from the input.
 *
 * The input's `keydown` handler cancels the default of the stepping keys
 * and of a character that may not be typed, so the input gets every
 * `keydown` while it has focus, and an ancestor's `keydown` handler never
 * sees them. To handle them, add a `keydown` handler to the input's
 * builder.
 *
 * **Pointer**
 *
 * A press on a button steps once, and holding it repeats the step after
 * 400 ms, every 60 ms, until the release or the bound. A mouse press also
 * moves focus to the input. A tap steps once, and a touch that scrolls the
 * page steps nothing.
 *
 * A drag across a scrub area steps the value by the pixels moved times the
 * step, with Shift and Alt as on the keyboard. A mouse or pen drag asks for
 * the pointer lock, so it can go on past the edge of the screen, and
 * `scrubAreaCursor` stands in for the pointer the lock hides. The browser
 * may show a notice for the lock. Touch, WebKit and a refused lock drag
 * without it, and then no cursor is drawn.
 *
 * With `allowWheelScrub`, the wheel over the focused input steps the value.
 *
 * **Events**
 *
 * `Updated` reports each value the user asks for: while typing, once the
 * text reads as a number, and for each step. `Committed` reports the value
 * once the user is done: when the input loses focus, after each key and
 * wheel turn, and when a button or a drag is released. Both carry a
 * `reason`. To refuse a change, don't store it: the typed text stays until
 * the input loses focus, and then it shows the stored value again.
 *
 * While typing, the input shows the text as typed, and the value is kept
 * within `min` and `max` unless `allowOutOfRange` is set. When the input
 * loses focus it shows the value, formatted. Text that doesn't read as a
 * number is dropped then.
 *
 * **Forms**
 *
 * The hidden input submits the value as a plain number under `name`, to
 * the form around the root or the one `form` names. It carries `min`, `max`,
 * `step` and `required`, so the browser refuses to submit a value outside
 * the range, or off the step, that `allowOutOfRange` or the consumer let in.
 * Pass `step: "any"` to submit any fraction. A disabled field submits
 * nothing.
 *
 * The server formats with its own default locale, which may differ from the
 * browser's. Pass `locale` when the field is rendered on a server.
 *
 * **Example** (A price in euros whose value lives in the consumer's Model)
 *
 * ```ts import.meta.vitest
 * import { UiSchema } from "@effect/ui"
 * import { Html, HtmlServer } from "@effect/ui/html"
 * import { Field, NumberField } from "@effect/ui-kit"
 * import { Effect, Schema } from "effect"
 *
 * const CartMessage = UiSchema.TaggedEnum({ UpdatedPrice: { value: Schema.NullOr(Schema.Number) } })
 *
 * const Cart = Html.component({
 *   name: "Cart",
 *   model: Schema.Struct({ price: Schema.NullOr(Schema.Number) }),
 *   message: CartMessage
 * }).make({
 *   init: () => ({ price: 1234.5 }),
 *   update: {
 *     UpdatedPrice: ($, { value }) => $.evolve({ price: value })
 *   },
 *   view: (h, model) =>
 *     Field(h, {
 *       view: (field) =>
 *         NumberField(h, {
 *           props: {
 *             value: model.price,
 *             min: 0,
 *             name: "price",
 *             locale: "de-DE",
 *             format: { style: "currency", currency: "EUR" },
 *             disabled: field.disabled
 *           },
 *           onEmit: {
 *             Updated: ({ value }) => CartMessage.UpdatedPrice({ value }),
 *             Committed: () => undefined
 *           },
 *           view: (numberField) =>
 *             numberField.root(field.root(h.div)).children(
 *               numberField.scrubArea({ element: h.span }).children(
 *                 field.label(h.label).children("Price"),
 *                 numberField.scrubAreaCursor(h.span)?.children("↔")
 *               ),
 *               numberField.group(h.div).children(
 *                 numberField.decrement({ element: h.button }).children("-"),
 *                 numberField.input(field.control(h.input.class("amount"))),
 *                 numberField.increment({ element: h.button }).children("+")
 *               )
 *             )
 *         })
 *     })
 * })
 *
 * // The input shows the price as the locale writes it, and the hidden input holds the number.
 * const { html } = await Effect.runPromise(HtmlServer.renderToHtml(Cart, {}))
 * const input = /<input class="amount" id="([^"]+)"[^>]*>/.exec(html)
 * if (input === null || !html.includes('<label for="' + input[1] + '"')) throw new Error("the input isn't labelled")
 * if (!/value="1\.234,50\s€"/.test(input[0])) throw new Error("the input doesn't show the formatted price")
 * if (!/<input[^>]*type="number"[^>]*name="price"[^>]*value="1234.5"/.test(html)) throw new Error("no form value")
 * ```
 *
 * @stability experimental
 * @since 0.1.0
 */
import type * as Component from "@effect/ui/Component";
import * as UiSchema from "@effect/ui/UiSchema";
import * as View from "@effect/ui/View";
import * as Schema from "effect/Schema";
/**
 * How a `NumberField` writes its number: the options of
 * `Intl.NumberFormat`, such as `{ style: "currency", currency: "EUR" }`.
 *
 * **Details**
 *
 * The input shows the value in this format and reads what is typed by it.
 * `notation: "compact"` shows a value such as `1.2K`, which can't be read
 * back, so its suffix can't be typed.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const NumberFieldFormat: Schema.Struct<{
    readonly localeMatcher: Schema.optional<Schema.Literals<readonly ["lookup", "best fit"]>>;
    readonly numberingSystem: Schema.optional<Schema.String>;
    readonly style: Schema.optional<Schema.Literals<readonly ["decimal", "percent", "currency", "unit"]>>;
    readonly currency: Schema.optional<Schema.String>;
    readonly currencyDisplay: Schema.optional<Schema.Literals<readonly ["code", "symbol", "narrowSymbol", "name"]>>;
    readonly currencySign: Schema.optional<Schema.Literals<readonly ["standard", "accounting"]>>;
    readonly unit: Schema.optional<Schema.String>;
    readonly unitDisplay: Schema.optional<Schema.Literals<readonly ["short", "long", "narrow"]>>;
    readonly notation: Schema.optional<Schema.Literals<readonly ["standard", "scientific", "engineering", "compact"]>>;
    readonly compactDisplay: Schema.optional<Schema.Literals<readonly ["short", "long"]>>;
    readonly signDisplay: Schema.optional<Schema.Literals<readonly ["auto", "never", "always", "exceptZero", "negative"]>>;
    readonly useGrouping: Schema.optional<Schema.Union<readonly [Schema.Boolean, Schema.Literals<readonly ["always", "auto", "min2", "true", "false"]>]>>;
    readonly minimumIntegerDigits: Schema.optional<Schema.Number>;
    readonly minimumFractionDigits: Schema.optional<Schema.Number>;
    readonly maximumFractionDigits: Schema.optional<Schema.Number>;
    readonly minimumSignificantDigits: Schema.optional<Schema.Number>;
    readonly maximumSignificantDigits: Schema.optional<Schema.Number>;
    readonly roundingPriority: Schema.optional<Schema.Literals<readonly ["auto", "morePrecision", "lessPrecision"]>>;
    readonly roundingIncrement: Schema.optional<Schema.Number>;
    readonly roundingMode: Schema.optional<Schema.Literals<readonly ["ceil", "floor", "expand", "trunc", "halfCeil", "halfFloor", "halfExpand", "halfTrunc", "halfEven"]>>;
    readonly trailingZeroDisplay: Schema.optional<Schema.Literals<readonly ["auto", "stripIfInteger"]>>;
}>;
/**
 * How a `NumberField` writes its number.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type NumberFieldFormat = typeof NumberFieldFormat.Type;
/**
 * Props for the number field's value, its range, its steps and its format.
 *
 * **Details**
 *
 * - `value`: the number, or `null` for an empty field.
 * - `min` and `max`: the range. Typed values and steps are kept within it.
 * - `step`: what an arrow key, a button, the wheel and a dragged pixel
 *   change the value by, `1` by default. `"any"` steps by `1` and lets the
 *   form submit any fraction.
 * - `smallStep`: the step while Alt is held, `0.1` by default.
 * - `largeStep`: the step while Shift is held, `10` by default.
 * - `snapOnStep`: a step lands on a multiple of the step from `min`, or
 *   from `0` without one.
 * - `allowOutOfRange`: a typed value may be outside `min` and `max`, for
 *   the form's own validation to report. Steps still stay within them.
 * - `allowWheelScrub`: the wheel over the focused input steps the value.
 * - `format`: the options of `Intl.NumberFormat`.
 * - `locale`: the locale to format and parse with, the runtime's default
 *   when left out.
 * - `disabled`: disables the input, makes the buttons unavailable, and the
 *   field emits and submits nothing.
 * - `readOnly`: the value can be read and focused, not changed.
 * - `required`: the form needs a value.
 * - `name`: the name the value is submitted under.
 * - `form`: the id of the form that submits it, when the field isn't
 *   inside one.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const NumberFieldProps: Schema.Struct<{
    readonly value: Schema.NullOr<Schema.Number>;
    readonly min: Schema.optional<Schema.Number>;
    readonly max: Schema.optional<Schema.Number>;
    readonly step: Schema.optional<Schema.Union<readonly [Schema.Number, Schema.Literal<"any">]>>;
    readonly smallStep: Schema.optional<Schema.Number>;
    readonly largeStep: Schema.optional<Schema.Number>;
    readonly snapOnStep: Schema.optional<Schema.Boolean>;
    readonly allowOutOfRange: Schema.optional<Schema.Boolean>;
    readonly allowWheelScrub: Schema.optional<Schema.Boolean>;
    readonly format: Schema.optional<Schema.Struct<{
        readonly localeMatcher: Schema.optional<Schema.Literals<readonly ["lookup", "best fit"]>>;
        readonly numberingSystem: Schema.optional<Schema.String>;
        readonly style: Schema.optional<Schema.Literals<readonly ["decimal", "percent", "currency", "unit"]>>;
        readonly currency: Schema.optional<Schema.String>;
        readonly currencyDisplay: Schema.optional<Schema.Literals<readonly ["code", "symbol", "narrowSymbol", "name"]>>;
        readonly currencySign: Schema.optional<Schema.Literals<readonly ["standard", "accounting"]>>;
        readonly unit: Schema.optional<Schema.String>;
        readonly unitDisplay: Schema.optional<Schema.Literals<readonly ["short", "long", "narrow"]>>;
        readonly notation: Schema.optional<Schema.Literals<readonly ["standard", "scientific", "engineering", "compact"]>>;
        readonly compactDisplay: Schema.optional<Schema.Literals<readonly ["short", "long"]>>;
        readonly signDisplay: Schema.optional<Schema.Literals<readonly ["auto", "never", "always", "exceptZero", "negative"]>>;
        readonly useGrouping: Schema.optional<Schema.Union<readonly [Schema.Boolean, Schema.Literals<readonly ["always", "auto", "min2", "true", "false"]>]>>;
        readonly minimumIntegerDigits: Schema.optional<Schema.Number>;
        readonly minimumFractionDigits: Schema.optional<Schema.Number>;
        readonly maximumFractionDigits: Schema.optional<Schema.Number>;
        readonly minimumSignificantDigits: Schema.optional<Schema.Number>;
        readonly maximumSignificantDigits: Schema.optional<Schema.Number>;
        readonly roundingPriority: Schema.optional<Schema.Literals<readonly ["auto", "morePrecision", "lessPrecision"]>>;
        readonly roundingIncrement: Schema.optional<Schema.Number>;
        readonly roundingMode: Schema.optional<Schema.Literals<readonly ["ceil", "floor", "expand", "trunc", "halfCeil", "halfFloor", "halfExpand", "halfTrunc", "halfEven"]>>;
        readonly trailingZeroDisplay: Schema.optional<Schema.Literals<readonly ["auto", "stripIfInteger"]>>;
    }>>;
    readonly locale: Schema.optional<Schema.Union<readonly [Schema.String, Schema.$Array<Schema.String>]>>;
    readonly disabled: Schema.optional<Schema.Boolean>;
    readonly readOnly: Schema.optional<Schema.Boolean>;
    readonly required: Schema.optional<Schema.Boolean>;
    readonly name: Schema.optional<Schema.String>;
    readonly form: Schema.optional<Schema.String>;
}>;
/**
 * The props of a `NumberField`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type NumberFieldProps = typeof NumberFieldProps.Type;
/**
 * Why a `NumberField` asks to change its value.
 *
 * **Details**
 *
 * - `"input-change"`: the text was typed into
 * - `"input-clear"`: the text was emptied
 * - `"input-paste"`: text was pasted
 * - `"input-blur"`: the input lost focus, and the value was rounded to the
 *   format or brought within the range
 * - `"keyboard"`: an arrow key, Home or End
 * - `"increment-press"` and `"decrement-press"`: a button
 * - `"wheel"`: the wheel over the input
 * - `"scrub"`: a drag across a scrub area
 * - `"none"`: the browser filled the form value in
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const NumberFieldChangeReason: Schema.Literals<readonly ["input-change", "input-clear", "input-paste", "input-blur", "keyboard", "increment-press", "decrement-press", "wheel", "scrub", "none"]>;
/**
 * Why a `NumberField` asks to change its value.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type NumberFieldChangeReason = typeof NumberFieldChangeReason.Type;
/**
 * What ended the change a `NumberField` commits: the input losing focus
 * with a value or without one, a key, the release of a button, a wheel
 * turn, or the release of a drag.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const NumberFieldCommitReason: Schema.Literals<readonly ["input-blur", "input-clear", "keyboard", "increment-press", "decrement-press", "wheel", "scrub"]>;
/**
 * What ended the change a `NumberField` commits.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type NumberFieldCommitReason = typeof NumberFieldCommitReason.Type;
/**
 * What a `NumberField` emits.
 *
 * **Details**
 *
 * - `Updated`: asks for `value` to be `value`. A step also carries its
 *   `direction`, `1` up or `-1` down.
 * - `Committed`: reports that the user is done changing the value, and `value`
 *   is the one they left.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const NumberFieldEvents: UiSchema.TaggedEnum<{
    readonly Committed: Schema.TaggedStruct<"Committed", {
        readonly value: Schema.NullOr<Schema.Number>;
        readonly reason: Schema.Literals<readonly ["input-blur", "input-clear", "keyboard", "increment-press", "decrement-press", "wheel", "scrub"]>;
    }>;
    readonly Updated: Schema.TaggedStruct<"Updated", {
        readonly value: Schema.NullOr<Schema.Number>;
        readonly reason: Schema.Literals<readonly ["input-change", "input-clear", "input-paste", "input-blur", "keyboard", "increment-press", "decrement-press", "wheel", "scrub", "none"]>;
        readonly direction: Schema.optional<Schema.Literals<readonly [-1, 1]>>;
    }>;
}>;
/**
 * What a `NumberField` emits.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type NumberFieldEvents = typeof NumberFieldEvents.Type;
/**
 * A headless number field. Call it with the consumer's `h`, the `props`, and
 * a `view` closure that draws the root and, inside it, the input and the
 * parts it needs of the group, the buttons and the scrub area.
 *
 * **Details**
 *
 * The parts also return `value`, `inputValue`, `disabled`, `readOnly`,
 * `required` and `scrubbing`, for markup that depends on them.
 *
 * The field's own attributes win over the ones the consumer set on the
 * builder before the part, including the ones a state leaves absent:
 *
 * - every part: the data attributes
 * - `group`: `role`
 * - `input`: `id`, `type`, `inputmode`, `form`, `required`, `readonly`,
 *   `disabled` and `value`
 * - `decrement` and `increment`: `type`, `tabindex`, `aria-controls`,
 *   `aria-disabled`, and `disabled`, which they remove: an unavailable
 *   button stays focusable, so a press that reaches the bound isn't lost
 * - `scrubArea`: `role`
 * - `scrubAreaCursor`: `id`, `aria-hidden` and `popover`
 *
 * The styles the buttons, the scrub area and the cursor need are added to
 * the consumer's `style`, after it. The input's `autocomplete`,
 * `autocorrect` and `spellcheck`, and a button's `aria-label`, are
 * written only when the builder has none.
 *
 * The input handles `input`, `blur` and `keydown` on a layer of its own, so
 * the consumer's handlers for them, and a `Field`'s, still run.
 *
 * History restore saves nothing of it: after Back, forward or a reload it
 * starts from `init`.
 *
 * @stability experimental
 * @category components
 * @since 0.1.0
 */
export declare const NumberField: Component.Headless<{
    readonly value: number | null;
    readonly min?: number | undefined;
    readonly max?: number | undefined;
    readonly step?: number | "any" | undefined;
    readonly smallStep?: number | undefined;
    readonly largeStep?: number | undefined;
    readonly snapOnStep?: boolean | undefined;
    readonly allowOutOfRange?: boolean | undefined;
    readonly allowWheelScrub?: boolean | undefined;
    readonly format?: {
        readonly localeMatcher?: "best fit" | "lookup" | undefined;
        readonly numberingSystem?: string | undefined;
        readonly style?: "currency" | "decimal" | "percent" | "unit" | undefined;
        readonly currency?: string | undefined;
        readonly currencyDisplay?: "code" | "name" | "narrowSymbol" | "symbol" | undefined;
        readonly currencySign?: "accounting" | "standard" | undefined;
        readonly unit?: string | undefined;
        readonly unitDisplay?: "long" | "narrow" | "short" | undefined;
        readonly notation?: "compact" | "engineering" | "scientific" | "standard" | undefined;
        readonly compactDisplay?: "long" | "short" | undefined;
        readonly signDisplay?: "always" | "auto" | "exceptZero" | "negative" | "never" | undefined;
        readonly useGrouping?: "always" | "auto" | "false" | "min2" | "true" | boolean | undefined;
        readonly minimumIntegerDigits?: number | undefined;
        readonly minimumFractionDigits?: number | undefined;
        readonly maximumFractionDigits?: number | undefined;
        readonly minimumSignificantDigits?: number | undefined;
        readonly maximumSignificantDigits?: number | undefined;
        readonly roundingPriority?: "auto" | "lessPrecision" | "morePrecision" | undefined;
        readonly roundingIncrement?: number | undefined;
        readonly roundingMode?: "ceil" | "expand" | "floor" | "halfCeil" | "halfEven" | "halfExpand" | "halfFloor" | "halfTrunc" | "trunc" | undefined;
        readonly trailingZeroDisplay?: "auto" | "stripIfInteger" | undefined;
    } | undefined;
    readonly locale?: string | readonly string[] | undefined;
    readonly disabled?: boolean | undefined;
    readonly readOnly?: boolean | undefined;
    readonly required?: boolean | undefined;
    readonly name?: string | undefined;
    readonly form?: string | undefined;
}, {
    readonly _tag: "Committed";
    readonly value: number | null;
    readonly reason: "decrement-press" | "increment-press" | "input-blur" | "input-clear" | "keyboard" | "scrub" | "wheel";
} | {
    readonly _tag: "Updated";
    readonly value: number | null;
    readonly reason: "decrement-press" | "increment-press" | "input-blur" | "input-change" | "input-clear" | "input-paste" | "keyboard" | "none" | "scrub" | "wheel";
    readonly direction?: -1 | 1 | undefined;
}, {
    value: number | null;
    inputValue: string;
    disabled: boolean;
    readOnly: boolean;
    required: boolean;
    scrubbing: boolean;
    root: View.Part<string, [], never>;
    group: View.Part<string, [], never>;
    input: (<B extends View.PartTarget<"input">>(element: B) => ReturnType<B["attr"]>) & Pick<View.Part<"input", [id: string], never>, "~R">;
    decrement: (<B extends View.PartTarget<"button">>({ disabled: own, element }: {
        readonly element: B;
        readonly disabled?: boolean | undefined;
    }) => ReturnType<B["attr"]>) & Pick<View.Part<"button", [direction: -1 | 1, own: boolean], never>, "~R">;
    increment: (<B extends View.PartTarget<"button">>({ disabled: own, element }: {
        readonly element: B;
        readonly disabled?: boolean | undefined;
    }) => ReturnType<B["attr"]>) & Pick<View.Part<"button", [direction: -1 | 1, own: boolean], never>, "~R">;
    scrubArea: (<B extends View.PartTarget<string>>({ direction, element, pixelSensitivity, teleportDistance }: {
        readonly element: B;
        readonly direction?: "horizontal" | "vertical" | undefined;
        readonly pixelSensitivity?: number | undefined;
        readonly teleportDistance?: number | undefined;
    }) => ReturnType<B["attr"]>) & Pick<View.Part<string, [vertical: boolean, pixelSensitivity: number, teleportDistance: number | undefined], never>, "~R">;
    scrubAreaCursor: (<B extends View.PartTarget<string>>(element: B) => ReturnType<B["attr"]> | undefined) & Pick<View.Part<string, [], never>, "~R">;
}, never, never, never, never, never, never>;
//# sourceMappingURL=NumberField.d.ts.map
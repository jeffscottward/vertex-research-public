/**
 * Tabs: a list of tabs, each showing one panel when it is active. Pass the
 * active tab as `value` and update it when the tabs emit `Selected`. The
 * consumer's view supplies the markup, and the tabs add the ARIA, the ids,
 * the roving focus and the panel transitions. A headless component.
 *
 * **Anatomy**
 *
 * | Part        | Element                                     |
 * | :---------- | :------------------------------------------ |
 * | `root`      | any element, around the list and the panels |
 * | `list`      | any element, around the tabs                |
 * | `tab`       | `<button>` or `<a>`, inside the list            |
 * | `indicator` | any element, inside the list                |
 * | `panel`     | any element, inside the root                |
 *
 * `root`, `list` and `indicator` take the consumer's builder.
 * `tab({ element, value })` and `panel({ element, value })` also take the
 * value of an entry in the `tabs` prop. `panel` returns `undefined` while
 * its panel is hidden, unless it is kept mounted, and `indicator` returns
 * `undefined` while no tab is active, so the consumer writes
 * `tabs.panel({ element: h.div, value: "a" })?.children(...)`. No part adds
 * markup.
 *
 * Draw the root around the list and the panels: it points each tab at its
 * panel. The indicator must sit inside the list, since it is placed against
 * it, and the list needs `position: relative` or another containing block for
 * an absolutely positioned indicator.
 *
 * **Data attributes**
 *
 * On every part:
 *
 * - `data-orientation`: `horizontal` or `vertical`
 * - `data-activation-direction`: where the active tab moved, relative to
 *   the one before it: `left`, `right`, `up`, `down`, or `none` before
 *   the first change
 *
 * On `tab`, each present with an empty value or absent:
 *
 * - `data-active`
 * - `data-disabled`
 *
 * On `panel`:
 *
 * - `data-index`: the index of its tab in `tabs`
 * - `data-hidden`: present while the panel is hidden
 * - `data-starting-style`: present for the first frame of a panel that
 *   becomes active
 * - `data-ending-style`: present while a panel that stopped being active
 *   plays its exit, until its animations and transitions finish
 *
 * On `indicator`, as custom properties in pixels, measured from the list's
 * padding box: `--active-tab-left`, `--active-tab-right`, `--active-tab-top`,
 * `--active-tab-bottom`, `--active-tab-width` and `--active-tab-height`.
 * The indicator is `hidden` until they are measured, including in server
 * HTML.
 *
 * **Keyboard**
 *
 * One tab is in the page's Tab order: the one focus last left, or, while
 * focus is outside the list, the active tab. A disabled active tab leaves
 * the previous one in place, and with none the first enabled tab is used.
 *
 * - Left and Right move focus between the tabs of a horizontal list, swapped
 *   in a right-to-left layout. Up and Down do it in a vertical list.
 * - Home and End move focus to the first and the last tab.
 * - The arrow keys wrap around, unless `loopFocus` is `false`.
 * - Space clicks the focused tab once, when the key goes down, with the
 *   key's modifiers, so a link tab still follows its `href`. Holding it
 *   down doesn't click again.
 * - Enter clicks a `<button>` or a link natively, and the tabs click an
 *   `<a>` that has no `href`, once while the key is held.
 * - With `activateOnFocus`, moving focus activates the tab as well, unless
 *   a mouse button other than the main one is pressing it.
 *
 * Disabled tabs take focus and are not skipped, so a screen reader can find
 * them, but they never activate.
 *
 * The tabs follow the nearest `DirectionProvider` above them or, without
 * one, the list's CSS `direction`.
 *
 * **Example** (Three tabs, one of them disabled)
 *
 * ```ts import.meta.vitest
 * import { UiSchema } from "@effect/ui"
 * import { Html, HtmlServer } from "@effect/ui/html"
 * import { Tabs } from "@effect/ui-kit"
 * import { Effect, Schema } from "effect"
 *
 * const SettingsMessage = UiSchema.TaggedEnum({ SelectedTab: { value: Schema.String } })
 *
 * const Settings = Html.component({
 *   name: "Settings",
 *   model: Schema.Struct({ tab: Schema.String }),
 *   message: SettingsMessage
 * }).make({
 *   init: () => ({ tab: "overview" }),
 *   update: {
 *     SelectedTab: ($, { value }) => $.evolve({ tab: value })
 *   },
 *   view: (h, model) =>
 *     Tabs(h, {
 *       props: {
 *         value: model.tab,
 *         tabs: [{ value: "overview" }, { value: "projects" }, { value: "account", disabled: true }]
 *       },
 *       onEmit: { Selected: ({ value }) => SettingsMessage.SelectedTab({ value }) },
 *       view: (tabs) =>
 *         tabs.root(h.div.class("tabs")).children(
 *           tabs.list(h.div.class("list")).children(
 *             tabs.tab({ element: h.button.class("tab"), value: "overview" }).children("Overview"),
 *             tabs.tab({ element: h.button.class("tab"), value: "projects" }).children("Projects"),
 *             tabs.tab({ element: h.button.class("tab"), value: "account" }).children("Account"),
 *             tabs.indicator(h.span.class("indicator"))
 *           ),
 *           tabs.panel({ element: h.div, value: "overview" })?.children("Workspace stats"),
 *           tabs.panel({ element: h.div, value: "projects" })?.children("Milestones"),
 *           tabs.panel({ element: h.div, value: "account" })?.children("Profile")
 *         )
 *     })
 * })
 *
 * // The active tab keeps the consumer's class and is selected; only its panel is drawn.
 * const { html } = await Effect.runPromise(HtmlServer.renderToHtml(Settings, {}))
 * if (!/<button class="tab"[^>]* role="tab"[^>]* aria-selected="true"/.test(html)) throw new Error("no selected tab")
 * if (html.match(/role="tabpanel"/g)?.length !== 1) throw new Error("more than the active panel is drawn")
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
/**
 * The direction the tabs are laid out in, which decides their arrow keys.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const TabsOrientation: Schema.Literals<readonly ["horizontal", "vertical"]>;
/**
 * The direction the tabs are laid out in.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type TabsOrientation = typeof TabsOrientation.Type;
/**
 * Where a newly active tab sits relative to the one active before it, by
 * their order in `tabs`: `left` or `right` in a horizontal list, following the
 * text direction, `up` or `down` in a vertical one, and `none` when either
 * value is `null` or not a tab.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const TabsActivationDirection: Schema.Literals<readonly ["left", "right", "up", "down", "none"]>;
/**
 * Where a newly active tab sits relative to the one before it.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type TabsActivationDirection = typeof TabsActivationDirection.Type;
declare const tabSchema: <S extends Schema.Codec<string, string>>(value: S) => Schema.Struct<{
    readonly value: S;
    readonly disabled: Schema.optional<Schema.Boolean>;
    readonly keepMounted: Schema.optional<Schema.Boolean>;
}>;
/**
 * One tab, in the order the list shows it.
 *
 * **Details**
 *
 * - `value`: names the tab and its panel.
 * - `disabled`: the tab keeps its focus and its place in the arrow keys'
 *   order, and never activates.
 * - `keepMounted`: keeps this tab's panel drawn, and `hidden`, while the
 *   tab isn't active. Overrides the `keepMounted` prop for this panel.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const TabsTab: Schema.Struct<{
    readonly value: Schema.String;
    readonly disabled: Schema.optional<Schema.Boolean>;
    readonly keepMounted: Schema.optional<Schema.Boolean>;
}>;
/**
 * One tab, in the order the list shows it.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type TabsTab<V extends string = string> = ReturnType<typeof tabSchema<Schema.Codec<V, string>>>["Type"];
declare const propsSchema: <S extends Schema.Codec<string, string>>(value: S) => Schema.Struct<{
    readonly value: Schema.NullOr<S>;
    readonly tabs: Schema.$Array<Schema.Struct<{
        readonly value: S;
        readonly disabled: Schema.optional<Schema.Boolean>;
        readonly keepMounted: Schema.optional<Schema.Boolean>;
    }>>;
    readonly orientation: Schema.optional<Schema.Literals<readonly ["horizontal", "vertical"]>>;
    readonly activateOnFocus: Schema.optional<Schema.Boolean>;
    readonly loopFocus: Schema.optional<Schema.Boolean>;
    readonly keepMounted: Schema.optional<Schema.Boolean>;
}>;
/**
 * Props for the tabs and the active one.
 *
 * **Details**
 *
 * - `value`: the active tab's value, or `null` for none. Required: the
 *   consumer owns it.
 * - `tabs`: every tab, in the order the list shows them. Each value is
 *   drawn once with `tab`, and may be drawn with `panel`.
 * - `orientation`: `"horizontal"` by default.
 * - `activateOnFocus`: activates a tab when it takes focus, such as from
 *   the arrow keys, and not only when it is clicked. While a mouse button
 *   other than the main one presses a tab, until `pointerup` or
 *   `pointercancel`, focus only focuses it.
 * - `loopFocus`: the arrow keys wrap from the last tab to the first and
 *   back. `true` by default.
 * - `keepMounted`: keeps every panel drawn, and `hidden`, while its tab isn't
 *   active, as `keepMounted` on a `TabsTab` does for one.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const TabsProps: Schema.Struct<{
    readonly value: Schema.NullOr<Schema.String>;
    readonly tabs: Schema.$Array<Schema.Struct<{
        readonly value: Schema.String;
        readonly disabled: Schema.optional<Schema.Boolean>;
        readonly keepMounted: Schema.optional<Schema.Boolean>;
    }>>;
    readonly orientation: Schema.optional<Schema.Literals<readonly ["horizontal", "vertical"]>>;
    readonly activateOnFocus: Schema.optional<Schema.Boolean>;
    readonly loopFocus: Schema.optional<Schema.Boolean>;
    readonly keepMounted: Schema.optional<Schema.Boolean>;
}>;
/**
 * The props of `Tabs`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type TabsProps<V extends string = string> = ReturnType<typeof propsSchema<Schema.Codec<V, string>>>["Type"];
declare const eventsSchema: <S extends Schema.Codec<string, string>>(value: S) => UiSchema.TaggedEnum<{
    readonly Selected: Schema.TaggedStruct<"Selected", {
        readonly value: S;
        readonly activationDirection: Schema.Literals<readonly ["left", "right", "up", "down", "none"]>;
    }>;
}>;
/**
 * `Selected` asks for the tab the user activated, by a click, Enter or Space,
 * or focus with `activateOnFocus`, and where it sits relative to the active
 * one. Store `value` and pass it back as the `value` prop. A disabled tab, or
 * the one already active, emits nothing.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const TabsEvents: UiSchema.TaggedEnum<{
    readonly Selected: Schema.TaggedStruct<"Selected", {
        readonly value: Schema.String;
        readonly activationDirection: Schema.Literals<readonly ["left", "right", "up", "down", "none"]>;
    }>;
}>;
/**
 * What `Tabs` emits.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type TabsEvents<V extends string = string> = ReturnType<typeof eventsSchema<Schema.Codec<V, string>>>["Type"];
type Keyed<Tag extends string> = View.PartTarget<Tag> & {
    readonly key: (key: string) => View.PartTarget<Tag>;
};
type TabOf<B extends View.PartTarget<"button" | "a">> = ReturnType<B["attr"]>;
/**
 * Creates tabs whose selected value, tabs, `tab` and `panel` parts and
 * `Selected` event use the supplied string-valued schema. `Selected` returns
 * a value from `tabs`, not an unchecked DOM string.
 *
 * The schema must encode to a string. Create the component once at module
 * level: each call creates a new component. The existing `Tabs` export
 * uses `Schema.String`.
 *
 * **Example** (Tabs typed by a literal union)
 *
 * ```ts import.meta.vitest
 * import { UiSchema } from "@effect/ui"
 * import { Html, HtmlServer } from "@effect/ui/html"
 * import { makeTabs } from "@effect/ui-kit"
 * import { Effect, Schema } from "effect"
 *
 * const Section = Schema.Literals(["general", "billing"])
 * const SectionTabs = makeTabs({ value: Section })
 * const tabs = Section.literals.map((value) => ({ value }))
 *
 * const Message = UiSchema.TaggedEnum({ Opened: { section: Section } })
 *
 * const Settings = Html.component({
 *   name: "Settings",
 *   model: Schema.Struct({ section: Section }),
 *   message: Message
 * }).make({
 *   init: () => ({ section: "general" as const }),
 *   update: {
 *     Opened: ($, { section }) => $.evolve({ section })
 *   },
 *   view: (h, model) =>
 *     SectionTabs(h, {
 *       props: { value: model.section, tabs },
 *       // `value` is "general" | "billing"
 *       onEmit: { Selected: ({ value }) => Message.Opened({ section: value }) },
 *       view: (parts) =>
 *         parts.root(h.div).children(
 *           parts.list(h.div).children(
 *             tabs.map(({ value }) => parts.tab({ element: h.button, value }).children(value))
 *           ),
 *           tabs.map(({ value }) => parts.panel({ element: h.div, value })?.children(value))
 *         )
 *     })
 * })
 *
 * const { html } = await Effect.runPromise(HtmlServer.renderToHtml(Settings, {}))
 * if (!html.includes('aria-selected="true"')) throw new Error("no tab is selected")
 * ```
 *
 * @stability experimental
 * @category components
 * @since 0.1.0
 */
export declare const makeTabs: <V extends string>(options: {
    readonly value: Schema.Codec<V, string>;
}) => Component.Headless<{
    readonly value: V | null;
    readonly tabs: readonly {
        readonly value: V;
        readonly disabled?: boolean | undefined;
        readonly keepMounted?: boolean | undefined;
    }[];
    readonly orientation?: "horizontal" | "vertical" | undefined;
    readonly activateOnFocus?: boolean | undefined;
    readonly loopFocus?: boolean | undefined;
    readonly keepMounted?: boolean | undefined;
}, {
    readonly _tag: "Selected";
    readonly value: V;
    readonly activationDirection: "down" | "left" | "none" | "right" | "up";
}, {
    value: V | null;
    orientation: "horizontal" | "vertical";
    activationDirection: "down" | "left" | "none" | "right" | "up";
    root: View.Part<string, [], never>;
    list: View.Part<string, [], never>;
    tab: (<B extends Keyed<"button" | "a">>({ element, value }: {
        readonly element: B;
        readonly value: V;
    }) => TabOf<B>) & Pick<(<B extends View.PartTarget<"a" | "button"> & {
        readonly key: (key: string) => View.PartTarget<"a" | "button">;
    }>(element: B, value: V) => ReturnType<B["attr"]>) & Pick<View.Part<"a" | "button", [value: V], never>, "~R">, "~R">;
    panel: (<B extends Keyed<string>>({ element, value }: {
        readonly element: B;
        readonly value: V;
    }) => ReturnType<B["attr"]> | undefined) & Pick<(<B extends View.PartTarget<string> & {
        readonly key: (key: string) => View.PartTarget<string>;
    }>(element: B, value: V) => ReturnType<B["attr"]>) & Pick<View.Part<string, [value: V], never>, "~R">, "~R">;
    indicator: <B extends View.PartTarget<string>>(element: B) => ReturnType<B["attr"]> | undefined;
}, Exclude<View.PartRequirements<V>, Command.FrameworkService>, never, never, never, never, never>;
/**
 * A headless tabs component. Call it with the consumer's `h`, the `props`, an
 * `onEmit` for `Selected`, and a `view` closure that draws `tabs.root(h.div)`
 * around `tabs.list(h.div)`, with `tabs.tab({ element: h.button, value })` for
 * each entry of `tabs` inside it, and the panels with
 * `tabs.panel({ element: h.div, value })`.
 *
 * **Details**
 *
 * The parts also return `value`, `orientation` and `activationDirection`, for
 * markup that depends on them.
 *
 * Each part's own attributes win over the ones the consumer set on the
 * builder before the part, including the ones a state leaves absent:
 *
 * - every part: `data-orientation` and `data-activation-direction`
 * - `list`: `role="tablist"`, and `aria-orientation`, written only for a
 *   vertical list
 * - `tab`: `role="tab"`, `id`, `aria-selected`, `aria-controls`, added only
 *   while the view draws its panel, `aria-disabled`, `tabindex`, `disabled`, which it
 *   never sets so a disabled tab keeps its focus, `type="button"` on a
 *   `<button>`, `data-active` and `data-disabled`
 * - `panel`: `role="tabpanel"`, `id`, `aria-labelledby`, `hidden`, `inert` on
 *   a panel that isn't active, `tabindex`, `data-index`, `data-hidden`,
 *   `data-starting-style` and `data-ending-style`
 * - `indicator`: `role="presentation"` and `hidden`
 *
 * `aria-controls` and `aria-labelledby` are lists of ids, so the part adds
 * its id to the consumer's instead of replacing them.
 *
 * A part writes them when it is applied, so an attribute the consumer
 * chains after the part is the consumer's to answer for.
 *
 * A tab handles `click`, `keydown`, `focus` and `blur`, and `pointerdown` with
 * `activateOnFocus`, on a layer of its own, so the consumer's handlers for them
 * still run. It cancels the keys it handles, and a click on a disabled tab,
 * so a disabled link doesn't follow its `href`. A click on an enabled link
 * is left alone and follows it.
 *
 * Drawing a `tab` or a `panel` for a value that isn't in `tabs`, or two tabs
 * with one value, fails the render.
 *
 * History restore saves nothing of the tabs' own state, which is focus,
 * transitions and the indicator's measurement. The active tab is the
 * consumer's `value`, which restores with the consumer.
 *
 * @stability experimental
 * @category components
 * @since 0.1.0
 */
export declare const Tabs: Component.Headless<{
    readonly value: string | null;
    readonly tabs: readonly {
        readonly value: string;
        readonly disabled?: boolean | undefined;
        readonly keepMounted?: boolean | undefined;
    }[];
    readonly orientation?: "horizontal" | "vertical" | undefined;
    readonly activateOnFocus?: boolean | undefined;
    readonly loopFocus?: boolean | undefined;
    readonly keepMounted?: boolean | undefined;
}, {
    readonly _tag: "Selected";
    readonly value: string;
    readonly activationDirection: "down" | "left" | "none" | "right" | "up";
}, {
    value: string | null;
    orientation: "horizontal" | "vertical";
    activationDirection: "down" | "left" | "none" | "right" | "up";
    root: View.Part<string, [], never>;
    list: View.Part<string, [], never>;
    tab: (<B extends Keyed<"button" | "a">>({ element, value }: {
        readonly element: B;
        readonly value: string;
    }) => ReturnType<B["attr"]>) & Pick<(<B extends View.PartTarget<"a" | "button"> & {
        readonly key: (key: string) => View.PartTarget<"a" | "button">;
    }>(element: B, value: string) => ReturnType<B["attr"]>) & Pick<View.Part<"a" | "button", [value: string], never>, "~R">, "~R">;
    panel: (<B extends Keyed<string>>({ element, value }: {
        readonly element: B;
        readonly value: string;
    }) => ReturnType<B["attr"]> | undefined) & Pick<(<B extends View.PartTarget<string> & {
        readonly key: (key: string) => View.PartTarget<string>;
    }>(element: B, value: string) => ReturnType<B["attr"]>) & Pick<View.Part<string, [value: string], never>, "~R">, "~R">;
    indicator: <B extends View.PartTarget<string>>(element: B) => ReturnType<B["attr"]> | undefined;
}, never, never, never, never, never, never>;
export {};
//# sourceMappingURL=Tabs.d.ts.map
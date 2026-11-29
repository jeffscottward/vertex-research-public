import type * as Component from "@effect/ui/Component";
import * as Html from "@effect/ui/html/Html";
import * as UiSchema from "@effect/ui/UiSchema";
import * as View from "@effect/ui/View";
import * as Schema from "effect/Schema";
import { type Keyed } from "./internal/attributes.ts";
/**
 * One item of a `Menu`: the value it reports, the text typeahead and
 * filtering match, whether it can be picked, and whether a checkbox or
 * radio item is checked.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const MenuItem: Schema.Struct<{
    readonly value: Schema.String;
    readonly label: Schema.String;
    readonly disabled: Schema.optional<Schema.Boolean>;
    readonly checked: Schema.optional<Schema.Boolean>;
}>;
/**
 * One item of a `Menu`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type MenuItem = typeof MenuItem.Type;
/**
 * How the menu was opened or closed: `"keyboard"` for a key or a click
 * from no pointer.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const MenuInteraction: Schema.Literals<readonly ["mouse", "touch", "pen", "keyboard"]>;
/**
 * How the menu was opened or closed.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type MenuInteraction = typeof MenuInteraction.Type;
/**
 * Why a `Menu` asks to open or close.
 *
 * **Details**
 *
 * - `"trigger-press"`: a press, or Enter or Space, on the trigger, or a
 *   right click or a long press on a context trigger
 * - `"trigger-hover"`: the pointer rested on a trigger with `openOnHover`,
 *   or left a menu that hovering opened
 * - `"trigger-focus"`: focus moved to a trigger of a `Menubar` while
 *   another of its menus was open
 * - `"list-navigation"`: ArrowDown or ArrowUp on the trigger, the arrow
 *   key that opens a submenu, or the one that closes it
 * - `"item-press"`: an item was picked
 * - `"outside-press"`: a press outside the trigger and the popup, other
 *   than on a scrollbar
 * - `"escape-key"`: Escape in the popup, or on the page while it's open
 * - `"focus-out"`: focus left the trigger and the popup, or Tab in the
 *   popup
 * - `"sibling-open"`: another item of the parent menu was highlighted while
 *   this submenu was open
 * - `"cancel-open"`: the press that opened it was released away from the
 *   trigger and the popup, or, for a right click, away from the popup more
 *   than 500ms later
 * - `"none"`: anything else
 *
 * A submenu that closes because its parent closed reports the parent's
 * reason.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const MenuChangeReason: Schema.Literals<readonly ["trigger-press", "trigger-hover", "trigger-focus", "list-navigation", "item-press", "outside-press", "escape-key", "focus-out", "sibling-open", "cancel-open", "none"]>;
/**
 * Why a `Menu` asks to open or close.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type MenuChangeReason = typeof MenuChangeReason.Type;
/**
 * Why the highlighted item changed: `"keyboard"` for arrow keys, Home, End
 * and typeahead, `"pointer"` for hovering, and `"none"` for opening,
 * closing and filtering.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const MenuHighlightReason: Schema.Literals<readonly ["keyboard", "pointer", "none"]>;
/**
 * Why the highlighted item changed.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type MenuHighlightReason = typeof MenuHighlightReason.Type;
/**
 * Why the filter's query changes: `"input-change"` for typing,
 * `"input-clear"` for emptying the input, `"clear-press"` for the `clear`
 * part, and `"none"` for the menu having closed.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const MenuQueryReason: Schema.Literals<readonly ["input-change", "input-clear", "clear-press", "none"]>;
/**
 * Why the filter's query changes.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type MenuQueryReason = typeof MenuQueryReason.Type;
/**
 * How a filtering menu matches an item's label against the query:
 * anywhere in it, at its start, or at its end. Each ignores case, accents
 * and punctuation.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const MenuFilterMode: Schema.Literals<readonly ["contains", "startsWith", "endsWith"]>;
/**
 * How a filtering menu matches an item's label against the query.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type MenuFilterMode = typeof MenuFilterMode.Type;
/**
 * The props of a `Menu`.
 *
 * **Details**
 *
 * - `open`: whether the popup shows. The menu only asks, with `RequestedOpen`
 *   and `RequestedClose`.
 * - `items`: every item, link, checkbox, radio and submenu trigger, in the
 *   order they're drawn. Navigation, typeahead and filtering read them, and
 *   the checkbox and radio items read `checked`. A disabled submenu trigger
 *   doesn't open its submenu.
 * - `disabled`: the trigger and the items ignore the user.
 * - `modal`: while open, the page doesn't scroll, a press outside only
 *   closes the menu, and content outside the popup and trigger is hidden
 *   from assistive technology. True when left out. A submenu and a
 *   menu opened by hovering are never modal.
 * - `loopFocus`: the arrow keys wrap from the last item to the first. True
 *   when left out.
 * - `orientation`: `"vertical"`, the default, moves with ArrowDown and
 *   ArrowUp, and `"horizontal"` with ArrowRight and ArrowLeft.
 * - `highlightItemOnHover`: the pointer highlights the item it's over. True
 *   when left out.
 * - `closeParentOnEsc`: in a submenu, Escape closes the whole menu and not
 *   only the submenu. False when left out.
 * - `openOnHover`: the pointer resting on the trigger for `delay`
 *   milliseconds opens the menu, and leaving the trigger and the popup
 *   closes it after `closeDelay`. False when left out, true in a submenu.
 * - `delay`, `closeDelay`: 100 and 0 when left out. A trigger's
 *   `MenuTriggerOptions` override these three for that trigger.
 * - `parentItem`: in a submenu, the value of the parent's item that opens
 *   it. A `Menu` with one, drawn inside another one's popup, is its
 *   submenu. Without one, a `Menu` drawn inside another is a menu of its
 *   own.
 * - `triggerId`: the `id` of the trigger the menu is open for, when it has
 *   several, or one drawn with `MenuTrigger`.
 * - `openMethod`, `openReason`: how a `MenuTrigger` opened it, which the
 *   menu can't see. A menu opened with `"trigger-hover"` closes when the
 *   pointer leaves.
 * - `id`: the popup's `id`, which a `MenuTrigger` points at. Generated
 *   when left out.
 * - `finalFocus`: on close, focus goes back to the trigger, or to a
 *   `finalFocus` part. False leaves it where it is. True when left out.
 * - `holdExit`: keeps the closing popup shown, for an exit animation the
 *   consumer ends by clearing it.
 * - `query`: the filter's text. Given, the menu filters its items by it,
 *   and focus stays in the `input` part. The menu only asks, with
 *   `RequestedQuery`.
 * - `filter`: how items match, `"contains"` when left out. `null` hides
 *   none: list and draw only the items that match.
 * - `locale`: the locale the filter compares text in.
 * - `autoHighlight`: filtering highlights the first matching item. True
 *   highlights it while the query isn't empty, `"always"` also when it is.
 *   False when left out.
 * - the `Positioning.PositionerFields`. `side` is `"bottom"` when left out,
 *   and `"inline-end"` with `align` `"start"` in a submenu. `topLayer:
 *   false` draws the menu in place, as the module describes.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const MenuProps: Schema.Struct<{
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
        readonly checked: Schema.optional<Schema.Boolean>;
    }>>;
    readonly disabled: Schema.optional<Schema.Boolean>;
    readonly modal: Schema.optional<Schema.Boolean>;
    readonly loopFocus: Schema.optional<Schema.Boolean>;
    readonly orientation: Schema.optional<Schema.Literals<readonly ["horizontal", "vertical"]>>;
    readonly highlightItemOnHover: Schema.optional<Schema.Boolean>;
    readonly closeParentOnEsc: Schema.optional<Schema.Boolean>;
    readonly openOnHover: Schema.optional<Schema.Boolean>;
    readonly delay: Schema.optional<Schema.Number>;
    readonly closeDelay: Schema.optional<Schema.Number>;
    readonly parentItem: Schema.optional<Schema.String>;
    readonly triggerId: Schema.optional<Schema.NullOr<Schema.String>>;
    readonly openMethod: Schema.optional<Schema.Literals<readonly ["mouse", "touch", "pen", "keyboard"]>>;
    readonly openReason: Schema.optional<Schema.Literals<readonly ["trigger-press", "trigger-hover", "trigger-focus", "list-navigation", "item-press", "outside-press", "escape-key", "focus-out", "sibling-open", "cancel-open", "none"]>>;
    readonly id: Schema.optional<Schema.String>;
    readonly finalFocus: Schema.optional<Schema.Boolean>;
    readonly holdExit: Schema.optional<Schema.Boolean>;
    readonly query: Schema.optional<Schema.String>;
    readonly filter: Schema.optional<Schema.NullOr<Schema.Literals<readonly ["contains", "startsWith", "endsWith"]>>>;
    readonly locale: Schema.optional<Schema.String>;
    readonly autoHighlight: Schema.optional<Schema.Union<readonly [Schema.Boolean, Schema.Literal<"always">]>>;
}>;
/**
 * The props of a `Menu`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type MenuProps = typeof MenuProps.Type;
/**
 * What a `Menu` emits.
 *
 * **Details**
 *
 * - `RequestedOpen`: asks for `open` to be true. `triggerId` is the `id` of the
 *   trigger pressed, for `triggerId`. A right click on a context trigger of an
 *   open menu sends it again, for the new point.
 * - `RequestedClose`: asks for `open` to be false.
 * - `Picked`: reports that an item was picked. `checked` is the new state of a
 *   checkbox item, and true for a radio item. It stands for the item's
 *   click, for every kind of item.
 * - `Highlighted`: reports that the highlighted item changed, to `value` or to
 *   none.
 * - `RequestedQuery`: asks for `query` to be `query`. The menu also
 *   emits it, with `reason: "none"`, to clear the query after the popup
 *   closes.
 * - `Settled`: reports that the popup's transitions ended, after it
 *   opened or closed.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const MenuEvents: UiSchema.TaggedEnum<{
    readonly Highlighted: Schema.TaggedStruct<"Highlighted", {
        readonly value: Schema.NullOr<Schema.String>;
        readonly reason: Schema.Literals<readonly ["keyboard", "pointer", "none"]>;
    }>;
    readonly Picked: Schema.TaggedStruct<"Picked", {
        readonly value: Schema.String;
        readonly checked: Schema.optional<Schema.Boolean>;
    }>;
    readonly RequestedClose: Schema.TaggedStruct<"RequestedClose", {
        readonly reason: Schema.Literals<readonly ["trigger-press", "trigger-hover", "trigger-focus", "list-navigation", "item-press", "outside-press", "escape-key", "focus-out", "sibling-open", "cancel-open", "none"]>;
    }>;
    readonly RequestedOpen: Schema.TaggedStruct<"RequestedOpen", {
        readonly reason: Schema.Literals<readonly ["trigger-press", "trigger-hover", "trigger-focus", "list-navigation", "item-press", "outside-press", "escape-key", "focus-out", "sibling-open", "cancel-open", "none"]>;
        readonly triggerId: Schema.NullOr<Schema.String>;
    }>;
    readonly RequestedQuery: Schema.TaggedStruct<"RequestedQuery", {
        readonly query: Schema.String;
        readonly reason: Schema.Literals<readonly ["input-change", "input-clear", "clear-press", "none"]>;
    }>;
    readonly Settled: Schema.TaggedStruct<"Settled", {
        readonly open: Schema.Boolean;
    }>;
}>;
/**
 * What a `Menu` emits.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type MenuEvents = typeof MenuEvents.Type;
/**
 * Where a menu's popup is in its transitions: `"starting"` for the first
 * frame after it opens, `"ending"` while it closes, `null` otherwise.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type MenuTransitionStatus = "starting" | "ending" | null;
declare const Instant: Schema.Literals<readonly ["click", "dismiss", "trigger-change", "group"]>;
/**
 * Why the popup's animations are instant: `"click"` for a menu opened or
 * closed from the keyboard, `"dismiss"` for Escape, `"trigger-change"`
 * once the popup has moved to another trigger, and `"group"` for a menu of
 * a `Menubar` that opened from another one, or closed for it.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type MenuInstant = typeof Instant.Type;
/**
 * The options of one `trigger` part besides its `element`, over the
 * menu's props of the same name: `disabled` turns this trigger off, and
 * `openOnHover`, `delay` and `closeDelay` set how the pointer opens and
 * closes the menu from it.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface MenuTriggerOptions {
    readonly disabled?: boolean | undefined;
    readonly openOnHover?: boolean | undefined;
    readonly delay?: number | undefined;
    readonly closeDelay?: number | undefined;
}
/**
 * A press or a hover on a `MenuTrigger`: the trigger's `id`, if it has one,
 * how the user pressed it, and the reason to pass to the menu as
 * `openReason`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface MenuTriggerPress {
    readonly triggerId: string | null;
    readonly method: MenuInteraction;
    readonly reason: "trigger-press" | "trigger-hover";
}
/**
 * A `<button>` builder: what `MenuTrigger` accepts as `element`, from the
 * caller's `h.button`, and what it returns.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type MenuTriggerElement<Msg, R = never> = Html.Element<Msg, R, Html.EventsOf<"button">, HTMLButtonElement, "button">;
/**
 * The props of a `MenuTrigger`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface MenuTriggerProps {
    /** Whether the menu is open for this trigger. */
    readonly open: boolean;
    /** The menu's `id`, which `aria-controls` points at while it is open. */
    readonly popupId: string;
    /** The trigger takes no press and no hover. */
    readonly disabled?: boolean | undefined;
    /** Point `aria-controls` at the `list` part when the menu uses a filter. */
    readonly filtered?: boolean | undefined;
    /** How long the pointer rests on the trigger before `onHover`, in milliseconds. */
    readonly delay?: number | undefined;
}
/**
 * A button that opens a menu drawn somewhere else, such as in another
 * component. Call it with the caller's `h`, whether the menu is open for
 * this trigger, the menu's `id` as `popupId`, and what a press sends as
 * `onPress`, then chain the label.
 *
 * **Details**
 *
 * It sets `aria-haspopup="menu"`, `aria-expanded`, `data-popup-open` and
 * `data-pressed` in `forward`, so they win over the caller's, and adds the
 * menu's `id` to the caller's `aria-controls` while the menu is open. With
 * `filtered: true`, it adds the `list` part's `id` instead. Give the menu
 * the same `id`, and the trigger's `id` as the menu's `triggerId`: it places
 * its popup against the trigger, a press on it isn't a press outside, and
 * focus goes back to it when the menu closes.
 *
 * A mouse press sends `onPress` on `mousedown`, as the menu's own trigger
 * does, a touch, Enter or Space on `click`, and ArrowDown or ArrowUp on
 * `keydown` while the menu is closed. Opened with `openMethod`
 * `"keyboard"`, the menu highlights its first enabled item. `onHover` is
 * sent once the pointer has rested on the trigger for `delay` milliseconds,
 * 100 when left out. Each is a message or a function of the press, which carries the
 * trigger's `id`, how the user pressed it and why. Pass the method and the
 * reason to the menu as `openMethod` and `openReason`: a menu opened with
 * `"trigger-hover"` closes when the pointer leaves it and the trigger.
 *
 * Given `onPress`, a `mousedown`, `click` or `keydown` handler of the
 * caller's own throws at render: pass the message as `onPress`. Given
 * `onHover`, it reserves the element's mount slot, so the caller can't set
 * another mount on it.
 *
 * @stability experimental
 * @category components
 * @since 0.1.0
 */
export declare const MenuTrigger: <Msg, R = never>(h: {
    readonly button: MenuTriggerElement<Msg>;
}, options: {
    /** The caller's `h.button`, to stack a part on it. `h.button` when left out. */
    readonly element?: MenuTriggerElement<Msg, R> | undefined;
    readonly props: MenuTriggerProps;
    /** What a press sends. */
    readonly onPress?: NoInfer<Msg> | ((press: MenuTriggerPress) => NoInfer<Msg>) | undefined;
    /** What resting the pointer on the trigger sends. */
    readonly onHover?: NoInfer<Msg> | ((press: MenuTriggerPress) => NoInfer<Msg>) | undefined;
}) => MenuTriggerElement<Msg, R>;
/**
 * Text matching as a filtering menu does it, for a `filter: null` menu that
 * filters its own items: `contains`, `startsWith` and `endsWith` of a text
 * and a query, ignoring case, accents and punctuation by default.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface MenuFilter {
    readonly contains: (text: string, query: string) => boolean;
    readonly startsWith: (text: string, query: string) => boolean;
    readonly endsWith: (text: string, query: string) => boolean;
}
/**
 * Makes a `MenuFilter` for `locale`, the runtime's when left out, and
 * `Intl.Collator` options over the defaults: search usage, base
 * sensitivity, punctuation ignored.
 *
 * @stability experimental
 * @category constructors
 * @since 0.1.0
 */
export declare const menuFilter: (options?: Intl.CollatorOptions & {
    readonly locale?: string | undefined;
}) => MenuFilter;
/**
 * A menu: a button that opens a list of actions, links, checkbox and radio
 * items, and submenus.
 *
 * **Details**
 *
 * The parts also return plain values for markup that depends on them:
 * `open`, `mounted` (the popup shows, through its exit transition),
 * `transitionStatus`, `nested` (it's a submenu), `side` and `align`
 * (where the popup ended up), `highlighted` (the value of the highlighted
 * item), `openMethod`, which is `null` once the popup closes,
 * `transitioning` and `activationDirection` for the viewport, and
 * `nothingMatches`, whether a filter matches no item.
 *
 * A trigger reports the `id` the consumer gave it in `RequestedOpen`: set it
 * on the builder before the part. One without gets a generated `id`. The
 * menu remembers the trigger that opened it, or follows `triggerId`: only
 * that one reports it open and anchors the popup. Pressing another one while
 * the menu is open asks it to open for that one.
 *
 * Each part's attributes win over the ones the consumer set on the builder
 * before the part, including the ones a state leaves absent. Besides the
 * ones under **Data attributes** in the module docs, they are:
 *
 * - `trigger`: `id`, the one on the builder or a generated one,
 *   `type="button"`, `aria-haspopup="menu"`, `aria-expanded`,
 *   `aria-controls` while open, pointing at the element with the menu
 *   role, and `disabled`
 * - `contextTrigger`: `tabindex="0"` unless the builder has one, so the
 *   keyboard can reach it
 * - `submenuTrigger`: `aria-haspopup="menu"`, `aria-expanded`, and
 *   `aria-controls` while open
 * - `backdrop`, `positioner`: `role="presentation"` and
 *   `popover="manual"`. A submenu's backdrop has it too, but never opens.
 * - `popup`: `id`, which the `id` prop sets, `tabindex="-1"`, and
 *   `role="menu"`, `aria-orientation` for a horizontal menu and
 *   `aria-labelledby` pointing at the trigger unless the builder has one,
 *   or `role="presentation"` when a `list` or an `input` is drawn
 *   inside it
 * - `list`: `id`, `tabindex="-1"`, and the popup's `role="menu"`,
 *   `aria-orientation` and `aria-labelledby`
 * - `item`, `linkItem`: `id`, `role="menuitem"`, `aria-disabled`,
 *   `tabindex`, `"0"` while it's highlighted or its submenu is open in a
 *   menu without a filter and `"-1"` otherwise, and `hidden` while the
 *   filter leaves it out
 * - `checkboxItem`, `radioItem`: as `item`, with
 *   `role="menuitemcheckbox"` or `"menuitemradio"` and `aria-checked`
 * - `radioGroup`: `role="group"`
 * - `group`: `role="group"`, `aria-labelledby` pointing at its
 *   `groupLabel`, and `hidden` while the filter leaves none of its items
 * - `groupLabel`: `id`
 * - `arrow`, the indicators: `aria-hidden="true"`, and `id` on the
 *   arrow
 * - `separator`: `role="separator"`, with `aria-orientation="vertical"`
 *   in a horizontal menu and `"horizontal"` otherwise
 * - `input`: `id`, `type="text"`, `role="searchbox"`,
 *   `inputmode="search"`, `aria-activedescendant`, `aria-controls`
 *   pointing at the list, `value`, `disabled`, and `autocomplete="off"`,
 *   `spellcheck`, `autocorrect` and `autocapitalize`
 * - `clear`: `type="button"`, `tabindex="-1"`, `aria-hidden="true"`,
 *   `disabled`
 * - `empty`: `role="status"`, `aria-live="polite"`, `aria-atomic="true"`
 *
 * The parts handle these events on a layer of their own, so the
 * consumer's handlers for them still run:
 *
 * - `trigger`: `mousedown`, `mouseup`, `click` and `keydown`, and
 *   `mouseenter` and `mouseleave` when hovering opens it. A trigger with
 *   the `disabled` option handles none.
 * - `contextTrigger`: `contextmenu`, `keydown`, and touches through its
 *   mount
 * - `submenuTrigger`: `mousedown`, `click` and `keydown`, and
 *   `mouseenter` and `mouseleave` when hovering opens it
 * - `backdrop`: `contextmenu`, in a menu opened from a `contextTrigger`
 * - `popup`: `keydown` and `keyup`
 * - the items: `mouseenter`, `mouseleave`, `mousedown`, `mouseup`,
 *   `click`, `keydown` and `keyup`
 * - `input`: `input`, `keydown`, `mousedown`, `focus` and `blur`
 * - `clear`: `mousedown` and `click`
 *
 * The triggers, the popup and the items cancel the keys they handle, but
 * Enter on a `linkItem` follows its `href`. `contextTrigger` and the
 * backdrop cancel `contextmenu`, so the browser's menu doesn't show, and
 * `clear` cancels `mousedown`, so focus stays in the input. The
 * positioner's mount places the popup, moves focus, and listens for presses
 * and focus outside it.
 *
 * It emits `RequestedOpen`, `RequestedClose`, `Picked`, `Highlighted`,
 * `RequestedQuery` and `Settled`.
 *
 * History restore saves nothing of it: after Back, forward or a reload it
 * starts from `init`.
 *
 * @stability experimental
 * @category components
 * @since 0.1.0
 */
export declare const Menu: Component.Headless<{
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
        readonly checked?: boolean | undefined;
    }[];
    readonly disabled?: boolean | undefined;
    readonly modal?: boolean | undefined;
    readonly loopFocus?: boolean | undefined;
    readonly orientation?: "horizontal" | "vertical" | undefined;
    readonly highlightItemOnHover?: boolean | undefined;
    readonly closeParentOnEsc?: boolean | undefined;
    readonly openOnHover?: boolean | undefined;
    readonly delay?: number | undefined;
    readonly closeDelay?: number | undefined;
    readonly parentItem?: string | undefined;
    readonly triggerId?: string | null | undefined;
    readonly openMethod?: "keyboard" | "mouse" | "pen" | "touch" | undefined;
    readonly openReason?: "cancel-open" | "escape-key" | "focus-out" | "item-press" | "list-navigation" | "none" | "outside-press" | "sibling-open" | "trigger-focus" | "trigger-hover" | "trigger-press" | undefined;
    readonly id?: string | undefined;
    readonly finalFocus?: boolean | undefined;
    readonly holdExit?: boolean | undefined;
    readonly query?: string | undefined;
    readonly filter?: "contains" | "endsWith" | "startsWith" | null | undefined;
    readonly locale?: string | undefined;
    readonly autoHighlight?: "always" | boolean | undefined;
}, {
    readonly _tag: "Highlighted";
    readonly value: string | null;
    readonly reason: "keyboard" | "none" | "pointer";
} | {
    readonly _tag: "Picked";
    readonly value: string;
    readonly checked?: boolean | undefined;
} | {
    readonly _tag: "RequestedClose";
    readonly reason: "cancel-open" | "escape-key" | "focus-out" | "item-press" | "list-navigation" | "none" | "outside-press" | "sibling-open" | "trigger-focus" | "trigger-hover" | "trigger-press";
} | {
    readonly _tag: "RequestedOpen";
    readonly reason: "cancel-open" | "escape-key" | "focus-out" | "item-press" | "list-navigation" | "none" | "outside-press" | "sibling-open" | "trigger-focus" | "trigger-hover" | "trigger-press";
    readonly triggerId: string | null;
} | {
    readonly _tag: "RequestedQuery";
    readonly query: string;
    readonly reason: "clear-press" | "input-change" | "input-clear" | "none";
} | {
    readonly _tag: "Settled";
    readonly open: boolean;
}, {
    open: boolean;
    mounted: boolean;
    transitionStatus: MenuTransitionStatus;
    nested: boolean;
    side: "bottom" | "inline-end" | "inline-start" | "left" | "right" | "top";
    align: "center" | "end" | "start";
    highlighted: string | null;
    openMethod: "keyboard" | "mouse" | "pen" | "touch" | null;
    transitioning: boolean;
    activationDirection: string | null;
    nothingMatches: boolean;
    trigger: (<B extends View.PartTarget<"button">>(options: MenuTriggerOptions & {
        readonly element: B;
    }) => ReturnType<B["attr"]>) & Pick<View.Part<"button", [key: string, triggerId: string | null, options: MenuTriggerOptions], never>, "~R">;
    contextTrigger: (<B extends View.PartTarget<"div">>(element: B) => ReturnType<B["attr"]>) & Pick<View.Part<"div", [key: string, triggerId: string | null], never>, "~R">;
    submenuTrigger: (<B extends View.PartTarget<"div">>(element: B) => ReturnType<B["attr"]>) & Pick<View.Part<"div", [], never>, "~R">;
    backdrop: View.Part<"div", [], never>;
    positioner: View.Part<"div", [], never>;
    popup: View.Part<"div", [], never>;
    list: View.Part<"div", [], never>;
    arrow: View.Part<"div", [], never>;
    viewport: View.Part<"div", [], never>;
    item: (<B extends Keyed<"div">>({ closeOnClick, element, value }: {
        readonly element: B;
        readonly value: string;
        readonly closeOnClick?: boolean | undefined;
    }) => ReturnType<B["attr"]>) & Pick<(<B extends View.PartTarget<"div"> & {
        readonly key: (key: string) => View.PartTarget<"div">;
    }>(element: B, value: string, closeOnClick?: boolean | undefined) => ReturnType<B["attr"]>) & Pick<View.Part<"div", [value: string, closeOnClick?: boolean], never>, "~R">, "~R">;
    linkItem: (<B extends Keyed<"a">>({ closeOnClick, element, value }: {
        readonly element: B;
        readonly value: string;
        readonly closeOnClick?: boolean | undefined;
    }) => ReturnType<B["attr"]>) & Pick<(<B extends View.PartTarget<"a"> & {
        readonly key: (key: string) => View.PartTarget<"a">;
    }>(element: B, value: string, closeOnClick?: boolean | undefined) => ReturnType<B["attr"]>) & Pick<View.Part<"a", [value: string, closeOnClick?: boolean], never>, "~R">, "~R">;
    checkboxItem: (<B extends Keyed<"div">>({ closeOnClick, element, value }: {
        readonly element: B;
        readonly value: string;
        readonly closeOnClick?: boolean | undefined;
    }) => ReturnType<B["attr"]>) & Pick<(<B extends View.PartTarget<"div"> & {
        readonly key: (key: string) => View.PartTarget<"div">;
    }>(element: B, value: string, closeOnClick?: boolean | undefined) => ReturnType<B["attr"]>) & Pick<View.Part<"div", [value: string, closeOnClick?: boolean], never>, "~R">, "~R">;
    checkboxItemIndicator: (<B extends View.PartTarget<"span">>({ element, keepMounted, value }: {
        readonly element: B;
        readonly value: string;
        readonly keepMounted?: boolean | undefined;
    }) => ReturnType<B["attr"]> | undefined) & Pick<View.Part<"span", [item: {
        readonly value: string;
        readonly label: string;
        readonly disabled?: boolean | undefined;
        readonly checked?: boolean | undefined;
    }], never>, "~R">;
    radioGroup: View.Part<"div", [], never>;
    radioItem: (<B extends Keyed<"div">>({ closeOnClick, element, value }: {
        readonly element: B;
        readonly value: string;
        readonly closeOnClick?: boolean | undefined;
    }) => ReturnType<B["attr"]>) & Pick<(<B extends View.PartTarget<"div"> & {
        readonly key: (key: string) => View.PartTarget<"div">;
    }>(element: B, value: string, closeOnClick?: boolean | undefined) => ReturnType<B["attr"]>) & Pick<View.Part<"div", [value: string, closeOnClick?: boolean], never>, "~R">, "~R">;
    radioItemIndicator: (<B extends View.PartTarget<"span">>({ element, keepMounted, value }: {
        readonly element: B;
        readonly value: string;
        readonly keepMounted?: boolean | undefined;
    }) => ReturnType<B["attr"]> | undefined) & Pick<View.Part<"span", [item: {
        readonly value: string;
        readonly label: string;
        readonly disabled?: boolean | undefined;
        readonly checked?: boolean | undefined;
    }], never>, "~R">;
    group: (<B extends View.PartTarget<"div">>({ element, group }: {
        readonly element: B;
        readonly group: string;
    }) => ReturnType<B["attr"]>) & Pick<View.Part<"div", [group: string], never>, "~R">;
    groupLabel: (<B extends View.PartTarget<"div">>({ element, group }: {
        readonly element: B;
        readonly group: string;
    }) => ReturnType<B["attr"]>) & Pick<View.Part<"div", [group: string], never>, "~R">;
    separator: View.Part<"div", [], never>;
    input: View.Part<"input", [], never>;
    clear: (<B extends View.PartTarget<"button">>(element: B) => ReturnType<B["attr"]> | undefined) & Pick<View.Part<"button", [], never>, "~R">;
    empty: (<B extends View.PartTarget<"div">>(element: B) => ReturnType<B["attr"]> | undefined) & Pick<View.Part<"div", [], never>, "~R">;
    finalFocus: View.Part<string, [], never>;
}, never, {
    readonly _tag: "RequestedCloseByChild";
    readonly reason: "cancel-open" | "escape-key" | "focus-out" | "item-press" | "list-navigation" | "none" | "outside-press" | "sibling-open" | "trigger-focus" | "trigger-hover" | "trigger-press";
}, Component.Shared<"Menu">, {
    readonly open: boolean;
    readonly active: string | null;
    readonly reason: "cancel-open" | "escape-key" | "focus-out" | "item-press" | "list-navigation" | "none" | "outside-press" | "sibling-open" | "trigger-focus" | "trigger-hover" | "trigger-press" | null;
    readonly rtl: boolean;
    readonly orientation: "horizontal" | "vertical";
    readonly disabled: boolean;
    readonly topLayer: boolean;
    readonly disabledItems: readonly string[];
}, {
    readonly item: string;
    readonly open: boolean;
}, never>;
export {};
//# sourceMappingURL=Menu.d.ts.map
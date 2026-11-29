import * as Schema from "effect/Schema";
/**
 * The props of a `Menubar`.
 *
 * **Details**
 *
 * - `orientation`: `"horizontal"`, the default, moves between the
 *   triggers with ArrowRight and ArrowLeft, and `"vertical"` with
 *   ArrowDown and ArrowUp.
 * - `modal`: while a menu is open, the page doesn't scroll and a press
 *   outside the menubar and the menu only closes the menu. True when left
 *   out. A menu drawn in place, with `topLayer: false` on the `Menu`, is
 *   never modal.
 * - `disabled`: every menu in the menubar ignores the user.
 * - `loopFocus`: the arrow keys wrap from the last trigger to the first.
 *   True when left out.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const MenubarProps: Schema.Struct<{
    readonly orientation: Schema.optional<Schema.Literals<readonly ["horizontal", "vertical"]>>;
    readonly modal: Schema.optional<Schema.Boolean>;
    readonly disabled: Schema.optional<Schema.Boolean>;
    readonly loopFocus: Schema.optional<Schema.Boolean>;
}>;
/**
 * The props of a `Menubar`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type MenubarProps = typeof MenubarProps.Type;
/**
 * A headless menubar. Call it with the consumer's `h`, the `props`, and a
 * `view` closure that draws the root with `menubar.root(h.div)` and a
 * `Menu` inside it for each menu.
 *
 * **Details**
 *
 * The parts also return `orientation`, `modal`, `disabled` and
 * `hasSubmenuOpen`, whether one of its menus is open, for markup that
 * depends on them.
 *
 * The root writes `role="menubar"`, `aria-orientation` and its data
 * attributes over what the consumer set on the builder before the part,
 * and `tabindex="0"` until it has found its triggers, unless it's disabled.
 * A trigger in the menubar writes `role="menuitem"` and `tabindex` over
 * the consumer's, besides what a `Menu` trigger writes.
 *
 * The menubar shares its state with the menus in its `view` closure,
 * which is how a `Menu` inside reads it. It emits nothing: each menu
 * reports its own `RequestedOpen` and `RequestedClose`.
 *
 * History restore saves nothing of it: after Back, forward or a reload it
 * starts from `init`.
 *
 * @stability experimental
 * @category components
 * @since 0.1.0
 */
export declare const Menubar: import("@effect/ui/Component").Headless<{
    readonly orientation?: "horizontal" | "vertical" | undefined;
    readonly modal?: boolean | undefined;
    readonly disabled?: boolean | undefined;
    readonly loopFocus?: boolean | undefined;
}, never, {
    orientation: "horizontal" | "vertical";
    modal: boolean;
    disabled: boolean;
    hasSubmenuOpen: boolean;
    root: import("@effect/ui/View").Part<"div", [], never>;
}, never, {
    readonly _tag: "FocusedTrigger";
    readonly trigger: string;
} | {
    readonly _tag: "Navigated";
    readonly from: string | null;
    readonly key: string;
    readonly open: boolean;
}, import("@effect/ui/Component").Shared<"Menubar">, {
    readonly orientation: "horizontal" | "vertical";
    readonly modal: boolean;
    readonly disabled: boolean;
    readonly rtl: boolean;
    readonly hasSubmenuOpen: boolean;
    readonly current: string | null;
    readonly tabStop: string | null;
    readonly opening: string | null;
}, {
    readonly open: boolean;
    readonly trigger: string | null;
}, import("@effect/ui/Component").SharedKey<"Menubar", {
    readonly orientation: "horizontal" | "vertical";
    readonly modal: boolean;
    readonly disabled: boolean;
    readonly rtl: boolean;
    readonly hasSubmenuOpen: boolean;
    readonly current: string | null;
    readonly tabStop: string | null;
    readonly opening: string | null;
}, {
    readonly _tag: "FocusedTrigger";
    readonly trigger: string;
} | {
    readonly _tag: "Navigated";
    readonly from: string | null;
    readonly key: string;
    readonly open: boolean;
}, {
    readonly open: boolean;
    readonly trigger: string | null;
}>>;
//# sourceMappingURL=Menubar.d.ts.map
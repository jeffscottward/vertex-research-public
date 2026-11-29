import * as UiSchema from "@effect/ui/UiSchema";
import * as View from "@effect/ui/View";
import * as Schema from "effect/Schema";
/**
 * The direction a swipe dismisses a drawer in, which is also the edge it
 * sits on: `"down"` for a bottom sheet, `"left"` for a drawer on the left.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const DrawerSwipeDirection: Schema.Literals<readonly ["up", "down", "left", "right"]>;
/**
 * The direction a swipe dismisses a drawer in.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type DrawerSwipeDirection = typeof DrawerSwipeDirection.Type;
/**
 * How much of a drawer shows at a snap point: a number up to `1` is a
 * fraction of the viewport's height, a larger number is pixels, and a string
 * is a length in `px` or `rem`, such as `"320px"` or `"20rem"`.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const DrawerSnapPoint: Schema.Union<readonly [Schema.Number, Schema.String]>;
/**
 * How much of a drawer shows at a snap point.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type DrawerSnapPoint = typeof DrawerSnapPoint.Type;
/**
 * A `Dialog`'s props, and how the drawer is swiped.
 *
 * **Details**
 *
 * - `open`, `modal`, `disablePointerDismissal`, `triggerId`, `keepMounted`,
 *   `forceRenderBackdrop`, `initialFocus`, `finalFocus`, `id`, `openMethod`,
 *   `holdExit` and `topLayer`: as for a `Dialog`. With `topLayer: false` and
 *   `modal: false`, the drawer slides in from an edge of the element its
 *   viewport fills, such as a card with `position: relative` and
 *   `overflow: hidden`, and a fractional snap point is a fraction of that
 *   viewport's height.
 * - `swipeDirection`: the direction a swipe dismisses the drawer in,
 *   `"down"` by default.
 * - `snapPoints`: the heights the drawer can rest at, from the lowest to the
 *   tallest. Only a drawer that swipes `"up"` or `"down"` uses them.
 * - `snapPoint`: the snap point the drawer rests at, controlled like `open`.
 *   Store what `Snapped` reports. Left out or `null`, it is the first one.
 * - `snapToSequentialPoints`: disables velocity-based snap skipping so drag
 *   distance determines the next snap point (a long drag can still cross
 *   multiple points).
 * - `virtualKeyboard`: the viewport follows the software keyboard, as the
 *   module describes. It needs the `viewport` part.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const DrawerProps: Schema.Struct<{
    readonly open: Schema.Boolean;
    readonly modal: Schema.optional<Schema.Union<readonly [Schema.Boolean, Schema.Literal<"trap-focus">]>>;
    readonly disablePointerDismissal: Schema.optional<Schema.Boolean>;
    readonly triggerId: Schema.optional<Schema.NullOr<Schema.String>>;
    readonly keepMounted: Schema.optional<Schema.Boolean>;
    readonly forceRenderBackdrop: Schema.optional<Schema.Boolean>;
    readonly nested: Schema.optional<Schema.Boolean>;
    readonly initialFocus: Schema.optional<Schema.Boolean>;
    readonly finalFocus: Schema.optional<Schema.Boolean>;
    readonly id: Schema.optional<Schema.String>;
    readonly openMethod: Schema.optional<Schema.NullOr<Schema.Literals<readonly ["mouse", "touch", "pen", "keyboard"]>>>;
    readonly holdExit: Schema.optional<Schema.Boolean>;
    readonly topLayer: Schema.optional<Schema.Boolean>;
    readonly swipeDirection: Schema.optional<Schema.Literals<readonly ["up", "down", "left", "right"]>>;
    readonly snapPoints: Schema.optional<Schema.$Array<Schema.Union<readonly [Schema.Number, Schema.String]>>>;
    readonly snapPoint: Schema.optional<Schema.NullOr<Schema.Union<readonly [Schema.Number, Schema.String]>>>;
    readonly snapToSequentialPoints: Schema.optional<Schema.Boolean>;
    readonly virtualKeyboard: Schema.optional<Schema.Boolean>;
}>;
/**
 * The props of a `Drawer`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type DrawerProps = typeof DrawerProps.Type;
/**
 * Why a drawer asks to close: a `Dialog`'s reasons, and `swipe`.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const DrawerDismissReason: Schema.Literals<readonly ["trigger-press", "outside-press", "escape-key", "close-press", "focus-out", "close-watcher", "swipe"]>;
/**
 * Why a drawer asks to close.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type DrawerDismissReason = typeof DrawerDismissReason.Type;
/**
 * Why a drawer asks to open: a press on a trigger, or a swipe on a swipe
 * area.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const DrawerOpenReason: Schema.Literals<readonly ["trigger-press", "swipe"]>;
/**
 * Why a drawer asks to open.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type DrawerOpenReason = typeof DrawerOpenReason.Type;
/**
 * `RequestedOpen` asks for the drawer to open, with the trigger's `id` and
 * the reason. A swipe on a swipe area has no trigger, so its `triggerId` is
 * `null`. `RequestedClose` asks for it to close, with the reason.
 * `Settled` reports that the transitions of an open or a close finished, as
 * a `Dialog`'s does. `Snapped` asks for the drawer to rest at another snap
 * point after a swipe or a press on `snapTrigger`. The consumer decides
 * whether to change `open` and `snapPoint`.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const DrawerEvents: UiSchema.TaggedEnum<{
    readonly RequestedClose: Schema.TaggedStruct<"RequestedClose", {
        readonly reason: Schema.Literals<readonly ["trigger-press", "outside-press", "escape-key", "close-press", "focus-out", "close-watcher", "swipe"]>;
    }>;
    readonly RequestedOpen: Schema.TaggedStruct<"RequestedOpen", {
        readonly triggerId: Schema.NullOr<Schema.String>;
        readonly reason: Schema.Literals<readonly ["trigger-press", "swipe"]>;
    }>;
    readonly Settled: Schema.TaggedStruct<"Settled", {
        readonly open: Schema.Boolean;
    }>;
    readonly Snapped: Schema.TaggedStruct<"Snapped", {
        readonly snapPoint: Schema.Union<readonly [Schema.Number, Schema.String]>;
    }>;
}>;
/**
 * What a `Drawer` emits.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type DrawerEvents = typeof DrawerEvents.Type;
/**
 * The props of a `DrawerProvider`: none.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const DrawerProviderProps: Schema.Struct<{}>;
/**
 * The props of a `DrawerProvider`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type DrawerProviderProps = typeof DrawerProviderProps.Type;
/**
 * Scales the page behind the drawers below it, as a native sheet does.
 * Headless: call it with the consumer's `h` and a `view` closure that draws
 * the page with `drawerProvider.indent`.
 *
 * **Details**
 *
 * - `indent`: a `<div>` around the page. It gets `data-active` while a
 *   drawer below the provider is open, `data-inactive` otherwise, and a
 *   resting `--drawer-swipe-progress: 0`, or the backdrop's while an open
 *   drawer rests at a lower snap point. While a drawer is swiped, its
 *   `--drawer-swipe-progress` and `--drawer-height`, the height of the
 *   frontmost drawer, follow the finger. Give the element its `id` on the
 *   builder passed in, if it needs one.
 * - `indentBackground`: a `<div>` behind the indent, with the same
 *   `data-active` and `data-inactive`.
 * - `active`: whether a drawer below the provider is open.
 *
 * A drawer reports to the nearest provider above it. One without a provider
 * works as before.
 *
 * History restore saves nothing of it: after Back, forward or a reload it
 * starts from `init`.
 *
 * @stability experimental
 * @category components
 * @since 0.1.0
 */
export declare const DrawerProvider: import("@effect/ui/Component").Headless<{}, never, {
    active: boolean;
    indent: (<B extends View.PartTarget<"div">>(element: B) => ReturnType<B["attr"]>) & Pick<View.Part<"div", [id: string], never>, "~R">;
    indentBackground: View.Part<"div", [], never>;
}, never, never, import("@effect/ui/Component").Shared<"DrawerProvider">, {
    indent: string | null;
}, boolean, never>;
/**
 * A headless drawer: a `Dialog` that slides in from an edge of the screen
 * and is swiped away. Call it as a `Dialog`, with the consumer's `h`, a `key`
 * when it needs one, `props`, `onEmit` and a `view` closure that draws it
 * from its parts.
 *
 * **Details**
 *
 * The parts stack on the `Dialog`'s: `drawer.popup`, `drawer.backdrop` and
 * `drawer.viewport` add the drawer's attributes and mounts to the
 * `Dialog`'s, and `drawer.content`, `drawer.swipeArea`, `drawer.snapTrigger`
 * and `drawer.snapStatus` are its own. The popup carries the swipe's mount,
 * so it can't take one of the consumer's.
 *
 * The drawer owns its `Dialog` and emits what it emits, so a `Scene` of the
 * consumer gives `childEmit(Drawer, event)` every event. A `Scene` of the
 * `Drawer` stands in for the `Dialog` with `childEmit(Dialog, event)`.
 *
 * History restore saves nothing of it: after Back, forward or a reload it
 * starts from `init`.
 *
 * @stability experimental
 * @category components
 * @since 0.1.0
 */
export declare const Drawer: import("@effect/ui/Component").Headless<{
    readonly open: boolean;
    readonly modal?: "trap-focus" | boolean | undefined;
    readonly disablePointerDismissal?: boolean | undefined;
    readonly triggerId?: string | null | undefined;
    readonly keepMounted?: boolean | undefined;
    readonly forceRenderBackdrop?: boolean | undefined;
    readonly nested?: boolean | undefined;
    readonly initialFocus?: boolean | undefined;
    readonly finalFocus?: boolean | undefined;
    readonly id?: string | undefined;
    readonly openMethod?: "keyboard" | "mouse" | "pen" | "touch" | null | undefined;
    readonly holdExit?: boolean | undefined;
    readonly topLayer?: boolean | undefined;
    readonly swipeDirection?: "down" | "left" | "right" | "up" | undefined;
    readonly snapPoints?: readonly (string | number)[] | undefined;
    readonly snapPoint?: string | number | null | undefined;
    readonly snapToSequentialPoints?: boolean | undefined;
    readonly virtualKeyboard?: boolean | undefined;
}, {
    readonly _tag: "RequestedClose";
    readonly reason: "close-press" | "close-watcher" | "escape-key" | "focus-out" | "outside-press" | "swipe" | "trigger-press";
} | {
    readonly _tag: "RequestedOpen";
    readonly triggerId: string | null;
    readonly reason: "swipe" | "trigger-press";
} | {
    readonly _tag: "Settled";
    readonly open: boolean;
} | {
    readonly _tag: "Snapped";
    readonly snapPoint: string | number;
}, {
    open: boolean;
    mounted: boolean;
    transitionStatus: import("./Dialog.ts").DialogTransitionStatus;
    nested: boolean;
    nestedDialogs: number;
    openMethod: "keyboard" | "mouse" | "pen" | "touch" | null;
    closeMethod: "keyboard" | "mouse" | "pen" | "touch" | null;
    triggerId: string | null;
    trigger: (<B extends View.PartTarget<"button">>(element: B) => ReturnType<B["attr"]>) & Pick<View.Part<"button", [triggerId: string | null, key: string, disabled: boolean], never>, "~R">;
    portal: (<B extends View.PartTarget<"dialog">>(element: B) => ReturnType<B["attr"]> | undefined) & Pick<View.Part<"dialog", [], never>, "~R">;
    title: (<B extends View.PartTarget<"h1" | "h2" | "h3" | "h4" | "h5" | "h6">>(element: B) => ReturnType<B["attr"]>) & Pick<View.Part<"h1" | "h2" | "h3" | "h4" | "h5" | "h6", [id: string], never>, "~R">;
    description: (<B extends View.PartTarget<"p">>(element: B) => ReturnType<B["attr"]>) & Pick<View.Part<"p", [id: string], never>, "~R">;
    close: View.Part<"button", [], never>;
    initialFocus: View.Part<string, [], never>;
    finalFocus: View.Part<string, [], never>;
    swiping: boolean;
    swipeDirection: "down" | "left" | "right" | "up";
    expanded: boolean;
    nestedDrawers: number;
    nestedDrawerSwiping: boolean;
    popup: <B extends View.PartTarget<"div">>(element: B) => ReturnType<ReturnType<B["attr"]>["attr"]>;
    backdrop: <B extends View.PartTarget<"div">>(element: B) => ReturnType<(ReturnType<B["attr"]> & ({} | null))["attr"]> | undefined;
    viewport: <B extends View.PartTarget<"div">>(element: B) => ReturnType<ReturnType<B["attr"]>["attr"]>;
    content: View.Part<"div", [], never>;
    swipeArea: (<B extends View.PartTarget<"div">>(options: {
        /** The area's element. */
        readonly element: B;
        /** The direction a swipe on the area opens the drawer in. The opposite of the drawer's by default. */
        readonly swipeDirection?: DrawerSwipeDirection | undefined;
        /** Whether a swipe on the area does nothing. */
        readonly disabled?: boolean | undefined;
    }) => ReturnType<B["attr"]>) & Pick<View.Part<"div", [key: string, direction: "down" | "left" | "right" | "up", disabled: boolean], never>, "~R">;
    snapTrigger: View.Part<"button", [], never>;
    snapStatus: View.Part<"div", [], never>;
}, never, never, import("@effect/ui/Component").Shared<"Dialog"> | import("@effect/ui/Component").Shared<"Drawer">, {
    open: boolean;
}, {
    readonly count: number;
    readonly swiping: boolean;
    readonly height: number;
}, never>;
//# sourceMappingURL=Drawer.d.ts.map
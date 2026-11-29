import * as View from "@effect/ui/View";
import * as Schema from "effect/Schema";
/**
 * Props for the direction the links run in.
 *
 * **Details**
 *
 * - `orientation`: `"horizontal"` by default, where Right and Left move
 *   focus between the links. `"vertical"` uses Down and Up.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const NavigationLinksProps: Schema.Struct<{
    readonly orientation: Schema.optional<Schema.Literals<readonly ["horizontal", "vertical"]>>;
}>;
/**
 * The props of a `NavigationLinks`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type NavigationLinksProps = typeof NavigationLinksProps.Type;
/**
 * A headless list of navigation links. Call it with the consumer's `h` and a `view`
 * closure that draws the root with `navigationLinks.root(h.nav)`, the list
 * with `navigationLinks.list(h.ul)` inside it, and a
 * `navigationLinks.item(h.li)` around each link.
 *
 * **Details**
 *
 * `link({ element, active })` returns `element`, and `active` is `false`
 * when left out. `root(nav)`, `list(ul)` and `item(li)` each return the
 * builder they were given. The consumer chains classes, attributes, handlers
 * and children on the result. No part sets a handler, so every event is the
 * consumer's to handle. The list's arrow keys are a mount on a layer of its
 * own, so the consumer's `onMount` on the list stays.
 *
 * The link's own attributes win over the ones the consumer set on the
 * builder before the part: `aria-current`, which is `page` on the active
 * link, `data-active`, and `data-navigation-item`, which the list
 * tells its links by. That includes the ones a state leaves absent, so an
 * `aria-current` on the consumer's builder is removed from a link that isn't
 * active. A part writes them when it is applied, so an attribute the consumer
 * chains after `navigationLinks.link(...)` is the consumer's to answer for.
 * `href`, `tabindex`, `aria-label` and every other attribute stay the
 * consumer's.
 *
 * It emits nothing: following a link is the browser's and the router's.
 *
 * @stability experimental
 * @category components
 * @since 0.1.0
 */
export declare const NavigationLinks: import("@effect/ui/Component").Headless<{
    readonly orientation?: "horizontal" | "vertical" | undefined;
}, never, {
    root: View.Part<"nav", [], never>;
    list: View.Part<"ul", [], never>;
    item: View.Part<"li", [], never>;
    link: (<B extends View.PartTarget<"a">>({ active, element }: {
        readonly element: B;
        readonly active?: boolean | undefined;
    }) => ReturnType<B["attr"]>) & Pick<View.Part<"a", [active: boolean], never>, "~R">;
}, never, never, never, never, never, never>;
//# sourceMappingURL=NavigationLinks.d.ts.map
/**
 * Locates elements by ARIA role and accessible name, computed from tags and
 * attributes, so a test finds elements the way assistive technology does.
 *
 * The same lookups run over a scene's view value, a `TestHost` tree and a
 * real DOM tree. `role`, `label` and `placeholder` return a `Locator`, so
 * they combine with `Locator.inside` on the first two. On the DOM, `click`,
 * `type`, `keydown` and `submit` act as the user would, through real DOM
 * events, and refuse an inert element.
 *
 * Hidden elements (`hidden`, `aria-hidden="true"`, `<input type="hidden">`)
 * and their descendants are excluded from role queries, as are inert
 * elements. `hidden: true` includes both, but does not make inert elements
 * interactive.
 *
 * Inertness comes from `inert` on an element or ancestor, or being outside
 * the topmost modal. The last open modal in document order is treated as
 * topmost. DOM modal detection uses `:modal`, including open shadow roots;
 * some test environments never match it. DOM inertness follows shadow hosts
 * and slots, but queries do not search inside shadow roots.
 *
 * On a structural tree a match is typed `Locator.Node`, since it can be any
 * node of the tree. On `TestHost`, `root.all(HtmlLocator.role(...))` keeps the
 * host's node type. On the DOM a match is an `HTMLElement`.
 *
 * **Example** (Finding a button by its name)
 *
 * ```ts import.meta.vitest
 * import { HtmlLocator } from "@effect/ui/html/testing"
 *
 * const tree = {
 *   tag: "form",
 *   children: [
 *     { tag: "label", attrs: { for: "new" }, children: [{ text: "New todo" }] },
 *     { tag: "input", attrs: { id: "new" } },
 *     { tag: "button", attrs: { type: "submit" }, children: [{ text: "Add" }] }
 *   ]
 * }
 *
 * console.log(HtmlLocator.getByRole(tree, "button", { name: "Add" }) === tree.children[2]) // true
 * console.log(HtmlLocator.nameOf(tree, HtmlLocator.getByRole(tree, "textbox"))) // "New todo"
 * ```
 *
 * @stability experimental
 * @since 0.1.0
 */
import * as Locator from "../../testing/Locator.ts";
/**
 * What a role query matches besides the role.
 *
 * **Details**
 *
 * `name` matches the accessible name exactly (after collapsing whitespace),
 * or tests it with a RegExp. `checked` matches a checkbox or radio button's
 * live state, `expanded` matches an explicit `aria-expanded` attribute
 * (`"true"` or `"false"`), and `level` a heading's. `hidden: true` includes
 * hidden and inert elements for inspection; simulated user actions still
 * refuse inert targets.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface RoleOptions {
    readonly name?: string | RegExp | undefined;
    readonly checked?: boolean | undefined;
    readonly expanded?: boolean | undefined;
    readonly level?: number | undefined;
    readonly hidden?: boolean | undefined;
}
/**
 * Every element under `root`, `root` included, with role `role` and matching
 * `options`, in document order.
 *
 * @stability experimental
 * @category queries
 * @since 0.1.0
 */
export declare const queryAllByRole: {
    /**
     * Every element under `root`, `root` included, with role `role` and matching
     * `options`, in document order.
     *
     * @stability experimental
     * @category queries
     * @since 0.1.0
     */
    (root: globalThis.Node, role: string, options?: RoleOptions): ReadonlyArray<HTMLElement>;
    /**
     * Every element under `root`, `root` included, with role `role` and matching
     * `options`, in document order.
     *
     * @stability experimental
     * @category queries
     * @since 0.1.0
     */
    (root: Locator.Node, role: string, options?: RoleOptions): ReadonlyArray<Locator.Node>;
};
/**
 * The one element under `root` with role `role` and matching `options`.
 * Throws when there's none or several, listing the roles and names there are.
 *
 * @stability experimental
 * @category queries
 * @since 0.1.0
 */
export declare const getByRole: {
    /**
     * The one element under `root` with role `role` and matching `options`.
     * Throws when there's none or several, listing the roles and names there are.
     *
     * @stability experimental
     * @category queries
     * @since 0.1.0
     */
    (root: globalThis.Node, role: string, options?: RoleOptions): HTMLElement;
    /**
     * The one element under `root` with role `role` and matching `options`.
     * Throws when there's none or several, listing the roles and names there are.
     *
     * @stability experimental
     * @category queries
     * @since 0.1.0
     */
    (root: Locator.Node, role: string, options?: RoleOptions): Locator.Node;
};
/**
 * The role of `node`: its `role` attribute, else the implicit role of its tag
 * and attributes, else `undefined`. `root` is the tree it's in, which decides
 * the role of `header` and `footer`.
 *
 * @stability experimental
 * @category getters
 * @since 0.1.0
 */
export declare const roleOf: {
    /**
     * The role of `node`: its `role` attribute, else the implicit role of its tag
     * and attributes, else `undefined`. `root` is the tree it's in, which decides
     * the role of `header` and `footer`.
     *
     * @stability experimental
     * @category getters
     * @since 0.1.0
     */
    (root: globalThis.Node, node: globalThis.Node): string | undefined;
    /**
     * The role of `node`: its `role` attribute, else the implicit role of its tag
     * and attributes, else `undefined`. `root` is the tree it's in, which decides
     * the role of `header` and `footer`.
     *
     * @stability experimental
     * @category getters
     * @since 0.1.0
     */
    (root: Locator.Node, node: Locator.Node): string | undefined;
};
/**
 * The accessible name of `node`, computed within `root`: from
 * `aria-labelledby`, `aria-label`, its labels, `alt`, a `legend` or `caption`,
 * its content for roles named by their content, then `title` and
 * `placeholder`.
 *
 * @stability experimental
 * @category getters
 * @since 0.1.0
 */
export declare const nameOf: {
    /**
     * The accessible name of `node`, computed within `root`: from
     * `aria-labelledby`, `aria-label`, its labels, `alt`, a `legend` or `caption`,
     * its content for roles named by their content, then `title` and
     * `placeholder`.
     *
     * @stability experimental
     * @category getters
     * @since 0.1.0
     */
    (root: globalThis.Node, node: globalThis.Node): string;
    /**
     * The accessible name of `node`, computed within `root`: from
     * `aria-labelledby`, `aria-label`, its labels, `alt`, a `legend` or `caption`,
     * its content for roles named by their content, then `title` and
     * `placeholder`.
     *
     * @stability experimental
     * @category getters
     * @since 0.1.0
     */
    (root: Locator.Node, node: Locator.Node): string;
};
/**
 * A `Locator` for elements with role `role` and matching `options`, to
 * combine with `Locator.inside` and the other locators.
 *
 * @stability experimental
 * @category locators
 * @since 0.1.0
 */
export declare const role: (role: string, options?: RoleOptions) => Locator.Locator;
/**
 * The form fields labelled `text`: by a `<label>` around them or naming
 * their `id` in `for`, by `aria-labelledby`, or by `aria-label`. The label's
 * text is trimmed and must equal `text`, or contain it with
 * `{ exact: false }`.
 *
 * **Example** (A field by its label)
 *
 * ```ts import.meta.vitest
 * import { HtmlLocator } from "@effect/ui/html/testing"
 * import { Locator } from "@effect/ui/testing"
 *
 * const tree = {
 *   tag: "form",
 *   children: [
 *     { tag: "label", attrs: { for: "zip" }, children: [{ text: "Zip code" }] },
 *     { tag: "input", attrs: { id: "zip" } }
 *   ]
 * }
 *
 * console.log(Locator.get(tree, HtmlLocator.label("Zip code")) === tree.children[1]) // true
 * ```
 *
 * @stability experimental
 * @category locators
 * @since 0.1.0
 */
export declare const label: (text: string, options?: {
    readonly exact?: boolean | undefined;
}) => Locator.Locator;
/**
 * The elements whose `placeholder` is `text`.
 *
 * @stability experimental
 * @category locators
 * @since 0.1.0
 */
export declare const placeholder: (text: string) => Locator.Locator;
/**
 * Whether a dialog is closed, open, or open as a modal. It reads a story's
 * view or a `TestHost` tree, where `.modal(true)` sets `open` to `"modal"`,
 * or a DOM dialog, which is a modal when it matches `:modal`. A DOM without
 * `:modal`, such as some test environments, reports a modal as `"open"`.
 *
 * **Example** (Checking a confirm dialog)
 *
 * ```ts
 * import { HtmlLocator } from "@effect/ui/html/testing"
 *
 * declare const story: { get: (locator: unknown) => unknown }
 * const dialog = story.get(HtmlLocator.role("dialog", { name: "Delete note?" }))
 * console.log(HtmlLocator.dialogState(dialog)) // "modal"
 * ```
 *
 * @stability experimental
 * @category getters
 * @since 0.1.0
 */
export declare const dialogState: (node: unknown) => "closed" | "open" | "modal";
/**
 * Reads a form field's current value: its `value` property, else its
 * `value` attribute. It reads a scene's view, a `TestHost` tree or a DOM
 * element, and returns `undefined` for an element with neither.
 *
 * **When to use**
 *
 * Use to check what a field shows. `.value(text)` sets a property, so the
 * attributes of a story's node don't hold it.
 *
 * **Example** (Checking a search field)
 *
 * ```ts
 * import { HtmlLocator } from "@effect/ui/html/testing"
 *
 * declare const story: { get: (locator: unknown) => unknown }
 * const field = story.get(HtmlLocator.role("searchbox", { name: "Search" }))
 * console.log(HtmlLocator.value(field)) // "effect"
 * ```
 *
 * @see {@link checked} for a checkbox or radio button
 * @stability experimental
 * @category getters
 * @since 0.1.0
 */
export declare const value: (node: unknown) => string | undefined;
/**
 * Reads whether a checkbox or radio button is checked: `aria-checked` when
 * the element sets it, else an input's `checked` property, else its
 * `checked` attribute. It reads a scene's view, a `TestHost` tree or a DOM
 * element, and returns `undefined` for an element that can't be checked.
 *
 * **When to use**
 *
 * Use to check a box's live state. `.checked(on)` sets a property, so the
 * attributes of a story's node don't hold it. It's the state the `checked`
 * option of `role` matches.
 *
 * **Example** (Checking a done box)
 *
 * ```ts
 * import { HtmlLocator } from "@effect/ui/html/testing"
 *
 * declare const story: { get: (locator: unknown) => unknown }
 * const done = story.get(HtmlLocator.role("checkbox", { name: "Done" }))
 * console.log(HtmlLocator.checked(done)) // true
 * ```
 *
 * @see {@link value} for a field's text
 * @stability experimental
 * @category getters
 * @since 0.1.0
 */
export declare const checked: (node: unknown) => boolean | undefined;
/**
 * Whether a popover is showing. It reads a scene's view or a `TestHost`
 * tree, where `.popover(mode, open)` sets `popoverOpen`, or a DOM element,
 * through `:popover-open`.
 *
 * **Example** (Checking a menu)
 *
 * ```ts
 * import { HtmlLocator } from "@effect/ui/html/testing"
 *
 * declare const story: { get: (locator: unknown) => unknown }
 * const menu = story.get(HtmlLocator.role("menu", { hidden: true }))
 * console.log(HtmlLocator.popoverState(menu)) // "closed"
 * ```
 *
 * @stability experimental
 * @category getters
 * @since 0.1.0
 */
export declare const popoverState: (node: unknown) => "closed" | "open";
/**
 * Clicks `element` as the user would: a button submits its form, and a
 * checkbox or radio button changes and fires `input` and `change`.
 * Throws on an inert element.
 *
 * @stability experimental
 * @category actions
 * @since 0.1.0
 */
export declare const click: (element: globalThis.Element) => void;
/**
 * Types into a text field as the user would: replaces its value with `value`
 * and fires `input`, then `change`. Throws on an inert element.
 *
 * @stability experimental
 * @category actions
 * @since 0.1.0
 */
export declare const type: (element: globalThis.Element, value: string) => void;
/**
 * Presses `key` on `element`: fires `keydown`, then `keyup`. Throws on an
 * inert element.
 *
 * @stability experimental
 * @category actions
 * @since 0.1.0
 */
export declare const keydown: (element: globalThis.Element, key: string, modifiers?: {
    readonly shift?: boolean | undefined;
    readonly ctrl?: boolean | undefined;
    readonly alt?: boolean | undefined;
    readonly meta?: boolean | undefined;
}) => void;
/**
 * Submits `form`, or the form `element` belongs to, as pressing Enter in it
 * would. Throws on an inert element.
 *
 * @stability experimental
 * @category actions
 * @since 0.1.0
 */
export declare const submit: (element: globalThis.Element) => void;
//# sourceMappingURL=HtmlLocator.d.ts.map
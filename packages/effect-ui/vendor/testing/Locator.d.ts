/**
 * Locators over a minimal structural tree, so one locator works on a story's
 * view value and on `TestHost`'s rendered tree alike.
 *
 * A node is anything with some of `tag`, `attrs`, `text` and `children`:
 * an element has a `tag`, a text node has `text`. Locators match elements.
 * `text` matches the innermost elements whose text contains the string,
 * `attr` and `testId` match by attribute, and `inside` narrows a locator to
 * the subtree of another.
 *
 * **Example** (Finding a row's button)
 *
 * ```ts import.meta.vitest
 * import { Locator } from "@effect/ui/testing"
 *
 * const row = (id: string) => ({
 *   tag: "li",
 *   attrs: { "data-testid": id },
 *   children: [{ tag: "button", children: [{ text: "Save" }] }]
 * })
 * const tree = { tag: "ul", children: [row("row-1"), row("row-2")] }
 *
 * const button = Locator.get(tree, Locator.inside(Locator.testId("row-2"), Locator.text("Save")))
 * console.log(button === tree.children[1].children[0]) // true
 * ```
 *
 * @stability experimental
 * @since 0.1.0
 */
/**
 * The structural tree every locator runs over.
 *
 * **Details**
 *
 * `props` holds the typed values set with `.prop`, such as a field's
 * `value` and `checked`, which aren't attributes. A scene's view value and a
 * `TestHost` tree both have them, and a vocabulary's readers, such as
 * `HtmlLocator.value`, read them.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface Node {
    readonly tag?: string | undefined;
    readonly attrs?: Readonly<Record<string, string | undefined>> | undefined;
    readonly props?: Readonly<Record<string, unknown>> | undefined;
    readonly text?: string | undefined;
    readonly children?: ReadonlyArray<Node> | undefined;
}
/**
 * Finds elements under a root, in document order.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface Locator {
    readonly description: string;
    readonly all: <N extends Node>(root: N) => ReadonlyArray<N>;
}
/**
 * The text of a node and everything under it.
 *
 * @stability experimental
 * @category getters
 * @since 0.1.0
 */
export declare const textOf: (node: Node) => string;
/**
 * Every element under `root`, `root` included, in document order.
 *
 * @stability experimental
 * @category getters
 * @since 0.1.0
 */
export declare const elements: <N extends Node>(root: N) => ReadonlyArray<N>;
/**
 * The innermost elements whose text contains `text`, or equals it with
 * `{ exact: true }`.
 *
 * @stability experimental
 * @category locators
 * @since 0.1.0
 */
export declare const text: (text: string, options?: {
    readonly exact?: boolean | undefined;
}) => Locator;
/**
 * Elements with the attribute `name`, equal to `value` when one is given.
 *
 * @stability experimental
 * @category locators
 * @since 0.1.0
 */
export declare const attr: (name: string, value?: string) => Locator;
/**
 * Elements with `data-testid` equal to `id`.
 *
 * @stability experimental
 * @category locators
 * @since 0.1.0
 */
export declare const testId: (id: string) => Locator;
/**
 * Elements with the tag `tag`.
 *
 * @stability experimental
 * @category locators
 * @since 0.1.0
 */
export declare const tag: (tag: string) => Locator;
/**
 * What `locator` finds inside the elements `container` finds.
 *
 * @stability experimental
 * @category locators
 * @since 0.1.0
 */
export declare const inside: (container: Locator, locator: Locator) => Locator;
/**
 * Every match, in document order.
 *
 * @stability experimental
 * @category queries
 * @since 0.1.0
 */
export declare const all: <N extends Node>(root: N, locator: Locator) => ReadonlyArray<N>;
/**
 * The one match, or `undefined`. Throws when there are several.
 *
 * @stability experimental
 * @category queries
 * @since 0.1.0
 */
export declare const query: <N extends Node>(root: N, locator: Locator) => N | undefined;
/**
 * The one match. Throws when there's none or several.
 *
 * @stability experimental
 * @category queries
 * @since 0.1.0
 */
export declare const get: <N extends Node>(root: N, locator: Locator) => N;
/**
 * A node that can receive events, as `TestHost`'s nodes can.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface Firable extends Node {
    readonly fire: (event: string, payload: unknown) => void;
}
/**
 * Sends `event` with `payload` to `node`. The innermost element with a
 * handler for it, `node` or an ancestor, gets it.
 *
 * **Details**
 *
 * Payloads are plain data shaped by the vocabulary, such as `{ value }` for
 * `input`. A scene's view value has no host, so scene tests use the
 * `fire` and `click` steps of `Scene.Steps` instead.
 *
 * @stability experimental
 * @category events
 * @since 0.1.0
 */
export declare const fire: (node: Firable, event: string, payload?: unknown) => void;
//# sourceMappingURL=Locator.d.ts.map
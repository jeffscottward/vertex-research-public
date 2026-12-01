/**
 * A host-neutral head entry: a title, a title template or a reduce.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type Entry = Title | TitleTemplate | Reduce;
/**
 * The title: the document's, a window's or a screen's, as the host gives it
 * a meaning. The Router's navigation announcement reads it.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface Title {
    readonly _tag: "Title";
    readonly text: string;
}
/**
 * Wraps the title set by a descendant.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface TitleTemplate {
    readonly _tag: "TitleTemplate";
    readonly apply: (title: string) => string;
}
/**
 * Maps the folded head of its node: its own entries merged with its
 * children's values.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface Reduce {
    readonly _tag: "Reduce";
    readonly apply: <H extends Head>(below: H) => Omit<H, "title"> & Head;
}
/**
 * Sets the title.
 *
 * @stability experimental
 * @category constructors
 * @since 0.1.0
 */
export declare const title: (text: string) => Title;
/**
 * Wraps the title a descendant sets, such as `(title) => \`\${title} · App\``.
 *
 * **Details**
 *
 * It never applies to a title set by its own instance. Templates chain
 * outward: the nearest ancestor's applies first. When an instance has
 * several, the last one counts.
 *
 * @stability experimental
 * @category constructors
 * @since 0.1.0
 */
export declare const titleTemplate: (apply: (title: string) => string) => TitleTemplate;
/**
 * Maps the folded head of the instance and everything its view placed.
 * Only the title of `f`'s result is used: every other field of the full
 * value is kept, so under the HTML vocabulary the meta, links and
 * `<html>` and `<body>` attributes stay as they were.
 *
 * **Details**
 *
 * A node's reduce entries run after its own entries and its children's
 * values are merged, in written order wherever they sit among the other
 * entries, each given the previous one's result. A reduce that throws fails
 * its instance, as a throwing `head` does. A merge called directly reports
 * it to the node's `onError` and gives the next reduce the value the
 * thrower was given. Use `HtmlHead.reduce` to read or set the HTML fields.
 *
 * **Example** (Marking a preview)
 *
 * ```ts import.meta.vitest
 * import { Head } from "@effect/ui"
 *
 * const preview = Head.reduce((below) => ({ title: `[preview] ${below.title}` }))
 *
 * const head = Head.merge({
 *   entries: [Head.titleTemplate((title) => `${title} · App`), preview],
 *   children: [{ entries: [Head.title("Ada")], children: [] }]
 * })
 *
 * head.title // => "[preview] Ada · App"
 * ```
 *
 * @stability experimental
 * @category constructors
 * @since 0.1.0
 */
export declare const reduce: (f: (below: Head) => Head) => Reduce;
/**
 * The folded head of a host-neutral tree.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface Head {
    readonly title: string | undefined;
}
/**
 * A tree of head entries: each node's own entries and its children, in
 * document order. The runtime builds one node per instance.
 *
 * **Details**
 *
 * `path` names the node in a `Conflict`, and orders it among its siblings.
 * Siblings with entries in their subtree need distinct paths: a merge throws
 * when two have none or share one, whatever their order. `onError` is called
 * when one of the node's own title templates or `reduce` entries throws: the
 * merge then skips that entry. Without `onError` the error is rethrown.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface Tree<E = Entry> {
    readonly path?: string | undefined;
    readonly entries: ReadonlyArray<E>;
    readonly children: ReadonlyArray<Tree<E>>;
    readonly onError?: ((error: unknown) => void) | undefined;
}
declare const Conflict_base: new <A extends Record<string, any> = {}>(args: import("effect/Types").VoidIfEmpty<{ readonly [P in keyof A as P extends "_tag" ? never : P]: A[P]; }>) => Readonly<A> & {
    readonly _tag: "HeadConflict";
} & import("effect/Pipeable").Pipeable;
/**
 * Siblings set the same single slot, such as the title, to different values,
 * and no ancestor's `reduce` set it. The slot is left unset. `paths`
 * holds every path that set it, sorted.
 *
 * @stability experimental
 * @category problems
 * @since 0.1.0
 */
export declare class Conflict extends Conflict_base<{
    readonly message: string;
    readonly slot: string;
    readonly paths: ReadonlyArray<string>;
}> {
}
/**
 * Options of a merge: where it reports a `Conflict`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface MergeOptions {
    readonly onConflict?: ((conflict: Conflict) => void) | undefined;
}
/**
 * Makes the `Conflict` for a slot that the components at `paths` set to
 * different values.
 *
 * @stability experimental
 * @category constructors
 * @since 0.1.0
 */
export declare const conflict: (slot: string, paths: ReadonlyArray<string>) => Conflict;
/**
 * The template rule: the title a node passes up. That's the title its
 * children passed up, through the node's own template, or else the node's own
 * title.
 *
 * **Details**
 *
 * `entries` may hold any vocabulary's entries: only `Title` and
 * `TitleTemplate` are read, and the last of each counts. A template that
 * throws is reported to `onError` and skipped, or rethrown without it.
 *
 * @stability experimental
 * @category utils
 * @since 0.1.0
 */
export declare const resolveTitle: (node: {
    readonly entries: ReadonlyArray<{
        readonly _tag: string;
    }>;
    readonly onError?: ((error: unknown) => void) | undefined;
}, below: string | undefined) => string | undefined;
/**
 * Folds a host-neutral tree into its title, applying each node's `reduce`
 * entries bottom up.
 *
 * **Details**
 *
 * Entries of other vocabularies are ignored, `HtmlHead.reduce` included.
 * Siblings that pass different titles up leave the title unset, and are
 * reported to `onConflict` unless a `reduce` above them sets it.
 *
 * @stability experimental
 * @category combinators
 * @since 0.1.0
 */
export declare const merge: <E extends {
    readonly _tag: string;
} = Entry>(tree: Tree<E>, options?: MergeOptions) => Head;
export {};
//# sourceMappingURL=Head.d.ts.map
/**
 * The HTML vocabulary's head: meta and link tags, JSON-LD blocks, and the
 * `lang`, `dir`, `class` and `data-*` attributes of `<html>` and
 * `<body>`, on top of the host-neutral `Head.title` and
 * `Head.titleTemplate`.
 *
 * A component on `Html` returns these entries from its `head` option, next to
 * `Head`'s. Importing this module registers `merge` as `Html`'s fold and
 * installs the document head sync, so the runtime folds the placed tree into
 * one `HtmlHead`, which the browser host diffs against the document and the
 * server prints. An app that never imports `HtmlHead` folds and syncs only
 * the title and doesn't carry this module.
 *
 * **Merge rules**
 *
 * - A node's value is its own entries followed by its children's values, so
 *   a descendant overrides its ancestors. Children are taken in the order of
 *   their paths, never in document order. The node's `reduce` entries
 *   then map the value, in written order.
 * - The title, `lang`, `dir` and `<link rel="canonical">` each have one entry.
 *   A meta tag is identified by its `key`, else its `name` or `property`; a
 *   link by its `key`, else `rel` plus `href`; a JSON-LD block by its `key`,
 *   else its canonical form. `data-*` attributes have one entry per name.
 * - Siblings that set one of these to the same value pass it up once. When
 *   they set different values it's left unset, and reported as a
 *   `Head.Conflict` unless a `reduce` above them sets it.
 * - `class` tokens are unioned in the order they were first contributed.
 * - Titles follow `Head`'s template rule.
 *
 * **Example** (A layout template and a page)
 *
 * ```ts import.meta.vitest
 * import { Head } from "@effect/ui"
 * import { HtmlHead } from "@effect/ui/html"
 *
 * const head = HtmlHead.merge({
 *   entries: [Head.titleTemplate((title) => `${title} · App`), HtmlHead.lang("en")],
 *   children: [{
 *     entries: [Head.title("Ada"), HtmlHead.meta({ name: "description", content: "Ada's page" })],
 *     children: []
 *   }]
 * })
 *
 * head.title // => "Ada · App"
 * head.html.lang // => "en"
 * head.meta.map((meta) => meta.content) // => ["Ada's page"]
 * ```
 *
 * @stability experimental
 * @since 0.1.0
 */
import * as Head from "../Head.ts";
import type * as View from "../View.ts";
/**
 * One entry of the HTML vocabulary's head: `Head`'s entries, or one of the
 * HTML ones.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type Entry = Head.Entry | Reduce | Meta | Link | Lang | Dir | JsonLd | HtmlClass | BodyClass | HtmlData | BodyData;
/**
 * A `<meta>` tag, named by `name` or by `property`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface Meta {
    readonly _tag: "Meta";
    readonly name: string | undefined;
    readonly property: string | undefined;
    readonly content: string;
    readonly key: string | undefined;
}
/**
 * The attributes a `<link>` tag may have.
 *
 * **Details**
 *
 * Links have no `nonce` and no event attributes.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface LinkAttributes {
    readonly rel: string;
    readonly href: string;
    readonly hreflang?: string | undefined;
    readonly type?: string | undefined;
    readonly media?: string | undefined;
    readonly as?: string | undefined;
    readonly sizes?: string | undefined;
    readonly crossorigin?: string | undefined;
    readonly imagesrcset?: string | undefined;
    readonly imagesizes?: string | undefined;
}
/**
 * A `<link>` tag.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface Link {
    readonly _tag: "Link";
    readonly attributes: LinkAttributes;
    readonly key: string | undefined;
}
/**
 * The `lang` attribute of `<html>`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface Lang {
    readonly _tag: "Lang";
    readonly code: string;
}
/**
 * The `dir` attribute of `<html>`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface Dir {
    readonly _tag: "Dir";
    readonly dir: "ltr" | "rtl";
}
/**
 * A JSON-LD block, rendered as `<script type="application/ld+json">`.
 *
 * **Details**
 *
 * `json` is the canonical form: keys sorted recursively, undefined properties
 * dropped, and `<` escaped as `\u003c`, so it's safe inside a script tag and
 * two equal values always print the same.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface JsonLd {
    readonly _tag: "JsonLd";
    readonly value: object;
    readonly json: string;
    readonly key: string | undefined;
}
/**
 * Class tokens for `<html>`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface HtmlClass {
    readonly _tag: "HtmlClass";
    readonly tokens: ReadonlyArray<string>;
}
/**
 * Class tokens for `<body>`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface BodyClass {
    readonly _tag: "BodyClass";
    readonly tokens: ReadonlyArray<string>;
}
/**
 * A `data-*` attribute of `<html>`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface HtmlData {
    readonly _tag: "HtmlData";
    readonly name: `data-${string}`;
    readonly value: string;
}
/**
 * A `data-*` attribute of `<body>`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface BodyData {
    readonly _tag: "BodyData";
    readonly name: `data-${string}`;
    readonly value: string;
}
/**
 * A `data-*` attribute name. `data-eui` is the framework's marker, so it's
 * excluded.
 *
 * @stability experimental
 * @category utility types
 * @since 0.1.0
 */
export type DataName<N extends string> = N extends "data-eui" ? never : N extends `data-${string}` ? N : never;
/**
 * What a JSON-LD block accepts: an object whose properties aren't functions,
 * dates, bigints or symbols. Deeper levels are checked when the entry is
 * built.
 *
 * @stability experimental
 * @category utility types
 * @since 0.1.0
 */
export type JsonLdValue<A extends object> = A & {
    readonly [K in keyof A]: A[K] extends Function | Date | bigint | symbol ? never : A[K];
};
/**
 * The marker attribute on every head tag the framework writes.
 *
 * @stability experimental
 * @category constants
 * @since 0.1.0
 */
export declare const marker = "data-eui";
/**
 * Adds a `<meta>` tag, named by `name` or by `property`.
 *
 * **Details**
 *
 * Its identity is `key`, else the `name` or `property`. `http-equiv` meta tags
 * and `<meta charset>` belong to the shell and aren't entries.
 *
 * @stability experimental
 * @category constructors
 * @since 0.1.0
 */
export declare const meta: (options: {
    readonly name: string;
    readonly content: string;
    readonly key?: string | undefined;
} | {
    readonly property: string;
    readonly content: string;
    readonly key?: string | undefined;
}) => Meta;
/**
 * Adds a `<link>` tag.
 *
 * **Details**
 *
 * `rel="canonical"` has one entry. Other links are identified by `key`,
 * else by `rel` plus `href`.
 *
 * @stability experimental
 * @category constructors
 * @since 0.1.0
 */
export declare const link: (options: LinkAttributes & {
    readonly key?: string | undefined;
}) => Link;
/**
 * Sets the `lang` attribute of `<html>`.
 *
 * @stability experimental
 * @category constructors
 * @since 0.1.0
 */
export declare const lang: (code: string) => Lang;
/**
 * Sets the `dir` attribute of `<html>`.
 *
 * @stability experimental
 * @category constructors
 * @since 0.1.0
 */
export declare const dir: (dir: "ltr" | "rtl") => Dir;
/**
 * Adds a JSON-LD block.
 *
 * **Details**
 *
 * The value is an object, never a top-level array: use `@graph` for several
 * nodes. It's identified by `key`, else by its canonical form, and the host
 * rewrites a block only when its canonical form changes.
 *
 * The type rejects functions, dates, bigints and symbols one level deep. When
 * the entry is built, deeper levels are checked too: an object whose prototype
 * isn't `Object.prototype` or `null` (a `Date`, `Map`, `Option` or class
 * instance), or an array holding `NaN`, `Infinity` or `undefined`, throws an
 * error naming its JSON path. In a `head` option that fails the instance.
 * The check runs in every build, not only in development: `effect` has no
 * development switch, and it shares the walk the canonical serialisation
 * makes anyway.
 *
 * **Example** (Describing a person)
 *
 * ```ts import.meta.vitest
 * import { HtmlHead } from "@effect/ui/html"
 *
 * const entry = HtmlHead.jsonLd({ "@context": "https://schema.org", "@type": "Person", name: "Ada <Lovelace>" })
 *
 * entry.json // => '{"@context":"https://schema.org","@type":"Person","name":"Ada \\u003cLovelace>"}'
 * ```
 *
 * @stability experimental
 * @category constructors
 * @since 0.1.0
 */
export declare const jsonLd: <const A extends object>(value: JsonLdValue<A>, options?: {
    readonly key?: string | undefined;
}) => JsonLd;
/**
 * Adds class tokens to `<html>`. Strings are split on ASCII whitespace.
 *
 * **Details**
 *
 * A token becomes the framework's once any entry contributes it, and the
 * browser host removes it once no entry does, even if it was in the shell.
 * Tokens no entry ever contributed are never touched.
 *
 * @stability experimental
 * @category constructors
 * @since 0.1.0
 */
export declare const htmlClass: (tokens: string | ReadonlyArray<string>) => HtmlClass;
/**
 * Adds class tokens to `<body>`. Strings are split on ASCII whitespace.
 *
 * @stability experimental
 * @category constructors
 * @since 0.1.0
 */
export declare const bodyClass: (tokens: string | ReadonlyArray<string>) => BodyClass;
/**
 * Sets a `data-*` attribute of `<html>`. `""` means present and empty.
 *
 * **Details**
 *
 * When the last entry for a name goes away, the browser host removes the
 * attribute, or restores the value the shell had.
 *
 * @stability experimental
 * @category constructors
 * @since 0.1.0
 */
export declare const htmlData: <const N extends string>(name: N & DataName<N>, value: string) => HtmlData;
/**
 * Sets a `data-*` attribute of `<body>`. `""` means present and empty.
 *
 * @stability experimental
 * @category constructors
 * @since 0.1.0
 */
export declare const bodyData: <const N extends string>(name: N & DataName<N>, value: string) => BodyData;
/**
 * The canonical JSON of a value: keys sorted recursively, undefined
 * properties dropped and `<` escaped as `\u003c`.
 *
 * @stability experimental
 * @category utils
 * @since 0.1.0
 */
export declare const canonicalJson: (value: object) => string;
/**
 * The folded head of a tree, ready for a host.
 *
 * **Details**
 *
 * `title` has the templates applied. `meta`, `links` and `jsonLd` hold one
 * entry per identity, in the order each identity was first contributed: a
 * node's own entries as written, then its children's, ordered by path.
 * `html` and `body` hold the attributes set on those elements; `class`
 * lists tokens in the same order.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface HtmlHead extends Head.Head {
    readonly title: string | undefined;
    readonly meta: ReadonlyArray<Meta>;
    readonly links: ReadonlyArray<Link>;
    readonly jsonLd: ReadonlyArray<JsonLd>;
    readonly html: {
        readonly lang: string | undefined;
        readonly dir: "ltr" | "rtl" | undefined;
        readonly class: ReadonlyArray<string>;
        readonly data: Readonly<Record<string, string>>;
    };
    readonly body: {
        readonly class: ReadonlyArray<string>;
        readonly data: Readonly<Record<string, string>>;
    };
}
/**
 * Maps the folded head of its node, its own entries merged with its
 * children's values, with every HTML field in view.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface Reduce {
    readonly _tag: "HtmlHeadReduce";
    readonly apply: (below: HtmlHead) => HtmlHead;
}
/**
 * Maps the folded head of the instance and everything its view placed, such
 * as deriving `og:title` from the title that won.
 *
 * **Details**
 *
 * It runs with the node's other reduce entries, `Head.reduce`'s included,
 * in written order, after its own entries and its children's values are
 * merged. `Head.merge` ignores it.
 *
 * **Example** (Deriving og:title)
 *
 * ```ts import.meta.vitest
 * import { Head } from "@effect/ui"
 * import { HtmlHead } from "@effect/ui/html"
 *
 * const ogTitle = HtmlHead.reduce((below) => ({
 *   ...below,
 *   meta: [...below.meta, HtmlHead.meta({ property: "og:title", content: below.title ?? "App" })]
 * }))
 *
 * const head = HtmlHead.merge({
 *   entries: [Head.titleTemplate((title) => `${title} · App`), ogTitle],
 *   children: [{ entries: [Head.title("Ada")], children: [] }]
 * })
 *
 * head.meta.map((meta) => meta.content) // => ["Ada · App"]
 * ```
 *
 * @stability experimental
 * @category constructors
 * @since 0.1.0
 */
export declare const reduce: (apply: (below: HtmlHead) => HtmlHead) => Reduce;
/**
 * The head with no entries.
 *
 * @stability experimental
 * @category constants
 * @since 0.1.0
 */
export declare const empty: HtmlHead;
/**
 * The identity of a meta, link or JSON-LD entry: two entries with the same
 * identity are the same entry. In one node's entries the later one wins.
 *
 * @stability experimental
 * @category utils
 * @since 0.1.0
 */
export declare const identity: (entry: Meta | Link | JsonLd) => string;
/**
 * The attributes of a meta or link tag, in a stable order, without the
 * marker.
 *
 * @stability experimental
 * @category utils
 * @since 0.1.0
 */
export declare const attributes: (entry: Meta | Link) => ReadonlyArray<readonly [string, string]>;
/**
 * Folds a tree's entries into one `HtmlHead`, applying each node's `reduce`
 * entries bottom up. The `Html` vocabulary installs it as its merge.
 *
 * **Details**
 *
 * A node's value is its own entries, then its children's values ordered by
 * path, so a descendant's entry wins over its ancestor's per identity. The
 * title passes through the `titleTemplate` of each ancestor of the node that
 * set it, nearest first, as `Head.resolveTitle` says. A node's
 * `HtmlHead.reduce` and `Head.reduce` entries then map its value, in
 * written order. A template or a reduce that throws is reported to its
 * node's `onError` and skipped.
 *
 * When siblings set the title, `lang`, `dir`, a `data-*` attribute or a
 * meta, link or JSON-LD entry of one identity to different values, it's left
 * unset. A `reduce` above them that sets it settles it, under its own node's
 * path. Otherwise `onConflict` gets a `Head.Conflict` with every path that
 * set it, sorted.
 *
 * @stability experimental
 * @category combinators
 * @since 0.1.0
 */
export declare const merge: (tree: Head.Tree<Entry>, options?: Head.MergeOptions) => HtmlHead;
/**
 * How the `Html` vocabulary folds its head: `merge`, with the title read from
 * the folded `HtmlHead`.
 *
 * @stability experimental
 * @category vocabulary
 * @since 0.1.0
 */
export declare const head: View.HeadFold<Entry, HtmlHead>;
//# sourceMappingURL=HtmlHead.d.ts.map
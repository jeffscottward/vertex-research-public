import * as Option from "effect/Option";
import type * as Markdown from "./Markdown.ts";
declare const ParseError_base: new <A extends Record<string, any> = {}>(args: import("effect/Types").VoidIfEmpty<{ readonly [P in keyof A as P extends "_tag" ? never : P]: A[P]; }>) => import("effect/Cause").YieldableError & {
    readonly _tag: "ParseError";
} & Readonly<A>;
/**
 * Markdown source that is outside the vocabulary or fails the options'
 * schemas. `line` is the 1-based line of the problem, and `message` names
 * the construct and the line.
 *
 * @stability experimental
 * @category errors
 * @since 0.1.0
 */
export declare class ParseError extends ParseError_base<{
    readonly message: string;
    readonly line: number;
}> {
}
/**
 * The frontmatter schema: a struct over string fields.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type FrontmatterDefinition = Markdown.IslandDefinition;
/**
 * Options for `parseMarkdown`, `parseMarkdownWithFrontmatter` and the Vite
 * plugin.
 *
 * **Details**
 *
 * With `islands`, a directive whose name isn't listed, an attribute its
 * schema doesn't declare, or a value its schema rejects fails the parse.
 * Without it, any island parses.
 *
 * With `frontmatter`, a leading `---` block of flat `key: value` lines is
 * checked against the schema and left out of the document. Without it, a
 * frontmatter block fails the parse.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface Options {
    readonly islands?: Markdown.IslandDefinitions | undefined;
    readonly frontmatter?: FrontmatterDefinition | undefined;
}
/**
 * A parsed document and its frontmatter fields, when the source has a
 * frontmatter block and `frontmatter` is set.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface Parsed {
    readonly document: Markdown.Document;
    readonly frontmatter: Option.Option<Readonly<Record<string, string>>>;
}
/**
 * Parses Markdown source into a document and its frontmatter fields.
 * Throws a `ParseError` on anything outside the vocabulary.
 *
 * **Details**
 *
 * The fields are the strings the block declares, already checked against
 * `options.frontmatter`, so decoding them with that schema succeeds.
 *
 * @stability experimental
 * @category parsing
 * @since 0.1.0
 */
export declare const parseMarkdownWithFrontmatter: (input: string, options?: Options) => Parsed;
/**
 * Parses Markdown source into a document. Throws a `ParseError` on anything
 * outside the vocabulary, and on frontmatter or islands that fail
 * `options`. A frontmatter block is checked and dropped; use
 * `parseMarkdownWithFrontmatter` to read it.
 *
 * **Example** (Parsing a post)
 *
 * ```ts import.meta.vitest
 * import { MarkdownParser } from "@effect/ui/html"
 *
 * const document = MarkdownParser.parseMarkdown("# Hello\n\nSome *prose*.")
 *
 * document.blocks.map((block) => block._tag) // => ["Heading", "Paragraph"]
 * ```
 *
 * @stability experimental
 * @category parsing
 * @since 0.1.0
 */
export declare const parseMarkdown: (source: string, options?: Options) => Markdown.Document;
export {};
//# sourceMappingURL=MarkdownParser.d.ts.map
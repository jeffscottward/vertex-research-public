import * as MarkdownParser from "./MarkdownParser.ts";
/**
 * The subset of a Vite plugin that `markdown` returns. It is assignable to
 * Vite's `Plugin` without importing `vite`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface Plugin {
    readonly name: string;
    readonly transform: (source: string, id: string) => TransformResult | undefined;
}
/**
 * The module code a `.md` file compiles to.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface TransformResult {
    readonly code: string;
    readonly map: null;
}
/**
 * Creates the Vite plugin. It transforms module ids ending in `.md` and
 * leaves every other module untouched. Options are checked once, here.
 *
 * @stability experimental
 * @category constructors
 * @since 0.1.0
 */
export declare const markdown: (options?: MarkdownParser.Options) => Plugin;
//# sourceMappingURL=MarkdownVite.d.ts.map
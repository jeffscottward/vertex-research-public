import type * as Http from "node:http";
/**
 * The options of `plugin`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface Options {
    /** The server entry, as a Vite module id such as `"/src/entry.server.ts"`. */
    readonly entry: string;
    /** The origin prerendered pages are requested at. Defaults to `"http://localhost"`. */
    readonly origin?: string | undefined;
    /**
     * Directory to write the production web handler (`index.js` / `index.mjs`
     * and its declaration file) to. When omitted, the server build isn't kept.
     * Must not overlap the client `outDir`.
     */
    readonly serverOutDir?: string | undefined;
}
/**
 * The subset of a Vite plugin that `plugin` returns. It is assignable to
 * Vite's `Plugin` without importing `vite`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface Plugin {
    readonly name: string;
    readonly sharedDuringBuild: true;
    config(config: {
        readonly root?: string | undefined;
    }, env: {
        readonly isPreview?: boolean | undefined;
    }): Promise<object>;
    resolveId(source: string): string | undefined;
    load(this: LoadContext, id: string): Promise<string | undefined>;
    configureServer(server: DevServer): () => void;
    buildApp(builder: Builder): Promise<void>;
    buildEnd(this: {
        readonly environment: object;
    }): Promise<void>;
}
interface LoadContext {
    addWatchFile(file: string): void;
}
interface DevServer {
    readonly config: {
        readonly base: string;
        readonly root: string;
        readonly logger: {
            error(message: string): void;
        };
    };
    readonly middlewares: {
        use(handler: (request: IncomingMessage, response: Http.ServerResponse, next: (error?: unknown) => void) => void): unknown;
    };
    readonly environments: {
        readonly client: object;
        readonly ssr: object;
    };
    transformIndexHtml(url: string, html: string): Promise<string>;
}
interface OutputOption {
    readonly dir?: string | undefined;
}
interface Environment {
    readonly config: {
        readonly env: {
            readonly [key: string]: unknown;
        };
        readonly root: string;
        readonly cacheDir: string;
        readonly build: {
            readonly outDir: string;
            readonly watch?: unknown;
            readonly rolldownOptions?: {
                readonly output?: OutputOption | ReadonlyArray<OutputOption> | undefined;
            } | undefined;
        };
    };
}
interface Builder {
    readonly environments: {
        readonly [name: string]: Environment;
    };
    build(environment: Environment): Promise<unknown>;
}
interface IncomingMessage extends Http.IncomingMessage {
    readonly originalUrl?: string | undefined;
}
/**
 * Creates the Vite plugin.
 *
 * @stability experimental
 * @category constructors
 * @since 0.1.0
 */
export declare const plugin: (options: Options) => Plugin;
export {};
//# sourceMappingURL=HtmlServerVite.d.ts.map
import * as Layer from "effect/Layer";
import type * as Route from "../Route.ts";
import * as Router from "../Router.ts";
/**
 * The options of `layer`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface Options {
    readonly routes: Route.AnyUnion;
    /**
     * The routes' base path, set when the Layer is built and restored when
     * its Scope closes. Pass a string such as Vite's `import.meta.env.BASE_URL`,
     * or a function that selects the first URL path segment as the base,
     * as with an i18n prefix like `/en`.
     */
    readonly base?: string | ((segment: string) => boolean) | undefined;
    /** Scroll to the top, a `#hash` or the saved position after a navigation. Defaults to `true`. */
    readonly scroll?: boolean | undefined;
    /** Announce each navigation in a live region. Defaults to `true`. */
    readonly announce?: boolean | undefined;
    /** Move focus after each navigation. Defaults to `true`. */
    readonly focus?: boolean | undefined;
    /**
     * Request a browser warning before the page unloads while a `Router.blocked` block is held.
     * Defaults to `true`. Turn it off in shells such as Electron, where a
     * cancelled `beforeunload` refuses to close the window without asking.
     */
    readonly warnOnUnload?: boolean | undefined;
    /** The window to run in. Defaults to the global `window`. */
    readonly window?: Window | undefined;
}
/**
 * The browser Router, with routes in the URL's path.
 *
 * **Details**
 *
 * There's one per document: building a second fails as a defect, and the
 * claim is released when the Layer's Scope closes.
 *
 * Reports link intent to `Router.prefetch` declarations through `intent`
 * after 50 ms of hover or focus on the Effect `Clock`, or immediately on
 * touch. Only links a click would follow count.
 *
 * Replaces that stay on the page, such as a `Router.patchSearch` per
 * keystroke, are written to `window.history` at most once per 200 ms on the
 * Effect `Clock`, to stay under the browsers' rate limits. The route changes
 * at once; the address bar gets the latest URL at the end of the interval, or
 * before a navigation, a link click, a form submission or `pagehide`.
 *
 * @stability experimental
 * @category layers
 * @since 0.1.0
 */
export declare const layer: (options: Options) => Layer.Layer<Router.Services>;
/**
 * The browser Router for static hosting, with routes in the URL's fragment,
 * as `/#/people/1`.
 *
 * **Details**
 *
 * Parsing and printing work as with `layer`, with the base `"#"`. As the
 * fragment holds the route, there are no in-page `#hash` links. To hydrate a
 * prerendered shell, set `routes.setBase("#")` before rendering on the server
 * with `Router.static` at `"#/"`. Hydration adopts that shell, then delivers
 * the browser route without reporting an initial `RouteMismatch`. Client-only
 * hash roots are still checked.
 *
 * @stability experimental
 * @category layers
 * @since 0.1.0
 */
export declare const layerHash: (options: Omit<Options, "base">) => Layer.Layer<Router.Services>;
//# sourceMappingURL=BrowserRouter.d.ts.map
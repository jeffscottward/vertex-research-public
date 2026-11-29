import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";
import type * as Component from "../../Component.ts";
import * as MessageLog from "../../MessageLog.ts";
import * as Renderer from "../../Renderer.ts";
import * as TestHost from "../../testing/TestHost.ts";
import type * as View from "../../View.ts";
import * as BrowserHost from "../BrowserHost.ts";
import * as Html from "../Html.ts";
import * as HtmlHead from "../HtmlHead.ts";
/**
 * What `ssr` hands back once hydration has adopted.
 *
 * **Details**
 *
 * `html`, `model` and `head` are the server's. `state` is the server's
 * state as the client read it, after `HtmlServer.serializeState` and
 * `JSON.parse`. `document` is the hydrated page and `container` the app's
 * element in it. When hydration uses an iframe, both belong to its realm, so
 * `container instanceof HTMLElement` is `false`: use
 * `document.defaultView.HTMLElement`. `root` is the client tree, registered
 * with `TestHost` so `TestHost.settle` waits for it; `root.fetches()` lists
 * the client's fetches. `adopted` lists the paths whose Model the client
 * adopted. `log` is the client's log up to adoption and `serverLog` the
 * server's, both unbounded unless `logSize` says otherwise. `commands` lists
 * all `init` Commands run by adopted instances, by position. `misses` lists
 * query entries the server's cache had in flight when the budget was spent,
 * or never started with a budget of 0. The client fetches those.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface Ssr<out Model, in Msg, out Events = never, in Props = never> {
    readonly html: string;
    readonly state: Renderer.State;
    readonly model: Model | undefined;
    readonly head: HtmlHead.HtmlHead;
    readonly document: Document;
    readonly container: globalThis.Element;
    readonly root: TestHost.Root<Model, Msg, Events, Props>;
    readonly adopted: ReadonlyArray<string>;
    readonly log: ReadonlyArray<MessageLog.Entry>;
    readonly serverLog: ReadonlyArray<MessageLog.Entry>;
    readonly commands: ReadonlyArray<{
        readonly path: string;
        readonly name: string;
        readonly index: number;
    }>;
    readonly misses: ReadonlyArray<{
        readonly query: string;
        readonly logKey: string;
    }>;
}
declare const SsrError_base: new <A extends Record<string, any> = {}>(args: import("effect/Types").VoidIfEmpty<{ readonly [P in keyof A as P extends "_tag" ? never : P]: A[P]; }>) => import("effect/Cause").YieldableError & {
    readonly _tag: "SsrError";
} & Readonly<A>;
/**
 * Hydration didn't adopt what the server rendered, or a check around it
 * failed. `problems` lists each one, by path, head identity or query.
 *
 * @stability experimental
 * @category errors
 * @since 0.1.0
 */
export declare class SsrError extends SsrError_base<{
    readonly problems: ReadonlyArray<string>;
}> {
    get message(): string;
}
/**
 * Renders a component tree on the server, hydrates the HTML in a fresh
 * document with the same props, waits for `root.adopted`, and checks that
 * hydration adopted what the server rendered.
 *
 * **Details**
 *
 * `ssr` runs on `TestHost`'s scheduler and the test clock, so it works
 * under `it.effect`. Both sides run with the caller's services, so provide
 * the ones the tree needs, such as `Router.memory`, around it.
 *
 * `props` may be an Effect, such as `Router.props(AppRoute)`. Each side runs
 * it once, before `init`, as a real server and browser would.
 *
 * The server phase drives itself: it steps the clock to each wake of the
 * tree's own sleepers, a fetch or a Layer build, until the render is idle or
 * `budget` (default 500 ms) is spent. Once the server's Scope has closed the
 * clock is set to exactly the start plus `budget`, and the client mounts
 * there. While an instance waits for its Layer before adopting, the client steps
 * the clock the same way, for up to `budget` more, and then fails naming the
 * waiting paths. A Layer that sleeps on a clock other than the one it is
 * given is not seen: either phase then spends its whole budget before it
 * gives up.
 *
 * The head check compares the server's folded head with the client's fold
 * of the server's state, made once every instance has adopted: each
 * instance's head as it evaluated at its adoption, before any `onMount`
 * work or later update. An instance that waited for its Layer adopts with
 * the placement it had, its props, slots and headless closure, even when its
 * parent rendered a new one while it waited, and its subtree counts as it
 * was then. The latest placement reaches it right after.
 *
 * `frames` projects the container after each client commit, starting from
 * the server's markup, for `root.frames()`. It defaults to the container's
 * text.
 *
 * `budget` and `static` are passed to the server render, and `query` to
 * the client mount only: the server's cache is per request. With `static`
 * there is no fetch-free window, so its check is skipped; an entry is then
 * stale at hydration, and refetched, unless its query's `staleTime` is
 * `"Infinity"`.
 *
 * **Gotchas**
 *
 * Any problem fails `ssr`, including `Command.ServerCommandIssued` on the
 * server. To test one, render with `Renderer.prerender` instead.
 *
 * In browser tests, pages with a popover or modal dialog open in the server
 * render hydrate in an off-screen iframe, removed when the Scope closes.
 * Other pages hydrate without a window. On those pages, opening a popover
 * or modal dialog first on the client throws `InvalidStateError`, including
 * after hydration or in an instance that waited for its Layer.
 *
 * @stability experimental
 * @category constructors
 * @since 0.1.0
 */
export declare const ssr: <Name extends string, Props, Model, Msg, Events, R, V extends View.Elements, RP = never>(component: Component.Members<Name, Props, Model, Msg, Events, R, V, any> & BrowserHost.HtmlRoot<V>, props: Props | Effect.Effect<Props, never, RP>, options?: {
    readonly budget?: Duration.Input | undefined;
    readonly static?: boolean | undefined;
    readonly query?: Renderer.QueryOptions | undefined;
    readonly logSize?: number | undefined;
    readonly frames?: ((container: globalThis.Element) => string) | undefined;
}) => Effect.Effect<Ssr<Model, Msg, Events, Props>, SsrError, Exclude<R | RP, Html.Host> | TestHost.TestHost | Scope.Scope>;
export {};
//# sourceMappingURL=Ssr.d.ts.map
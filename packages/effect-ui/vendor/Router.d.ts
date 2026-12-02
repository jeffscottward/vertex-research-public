import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import type * as Types from "effect/Types";
import * as Command from "./Command.ts";
import type * as Component from "./Component.ts";
import type * as Route from "./Route.ts";
import * as Subscription from "./Subscription.ts";
/**
 * Where the Router is: the route, its printed URL (path and search, under the
 * base) and its `#hash`, and the navigation that got there.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface Location {
    readonly route: {
        readonly _tag: string;
    };
    readonly url: string;
    readonly hash: string;
    readonly action: Action;
    /** Counts navigations: 0 for the initial location. */
    readonly seq: number;
    /**
     * The history entry's index: one more than the previous entry's after a
     * push, the same after a replace.
     */
    readonly index: number;
}
/**
 * How a location was reached: the first load, a push, a replace, or a move
 * through history (`pop`), such as the back button.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type Action = "initial" | "push" | "replace" | "pop";
/**
 * Schema for {@link Outcome}.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const Outcome: Schema.Literals<readonly ["navigated", "blocked"]>;
/**
 * What a navigation Command returns: `"blocked"` when a block was held,
 * else `"navigated"`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type Outcome = typeof Outcome.Type;
/**
 * Schema for {@link PatchOutcome}.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const PatchOutcome: Schema.Literals<readonly ["navigated", "blocked", "stale"]>;
/**
 * What `patchSearch` returns: `"stale"` when the Router's path no longer
 * matches the held route, `"blocked"` from `Router.static` only, else
 * `"navigated"`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type PatchOutcome = typeof PatchOutcome.Type;
/**
 * The patch `patchSearch` takes for a route value: any of its search fields,
 * where `undefined` removes the param, or resets it to its default.
 *
 * @stability experimental
 * @category utility types
 * @since 0.1.0
 */
export type SearchPatch<R> = [R] extends [{
    readonly search: infer Q;
}] ? {
    readonly [K in keyof Q]?: Q[K] | undefined;
} : never;
/**
 * The `Router` service.
 *
 * **Details**
 *
 * `changes` starts with the current location, then emits each route change.
 * A change to the `#hash` alone within the same route isn't a route change.
 * `navigate` takes an href: one the routes parse is pushed (or replaced), and
 * anything else is a full page load. An href to the current route, with the
 * same tag and printed route, isn't a navigation: the URL keeps its
 * undeclared params, only a new `#hash` is written and no sequence is bumped.
 * `changes` emits the current location again, so the root hears that a link
 * to its own page was followed. `push` and `replace` of the current route
 * emit nothing, unless a push writes a new entry for the `#hash`. Back and
 * forward to another entry of the same route emit the current location
 * again too, with that entry's `index`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface Router {
    readonly routes: Route.AnyUnion;
    readonly location: () => Location;
    readonly changes: Stream.Stream<Location>;
    readonly navigate: (href: string, options?: {
        readonly replace?: boolean | undefined;
    }) => Effect.Effect<Outcome>;
    readonly push: (route: {
        readonly _tag: string;
    }) => Effect.Effect<Outcome>;
    readonly replace: (route: {
        readonly _tag: string;
    }) => Effect.Effect<Outcome>;
    /**
     * Applies `patch` to the current route's search, if the Router's path still
     * matches `route`'s: see `Router.patchSearch`. `history` defaults to
     * `"replace"`.
     */
    readonly patchSearch: (route: {
        readonly _tag: string;
    }, patch: Readonly<Record<string, unknown>>, options?: {
        readonly history?: "push" | "replace" | undefined;
        readonly scroll?: boolean | undefined;
    } | undefined) => Effect.Effect<PatchOutcome>;
    readonly back: Effect.Effect<Outcome>;
    readonly forward: Effect.Effect<Outcome>;
    readonly load: (href: string) => Effect.Effect<Outcome>;
    /** Holds a block under `key` until the Scope closes. */
    readonly block: (key: string) => Effect.Effect<void, never, Scope.Scope>;
    /** Whether any block is held. */
    readonly blocked: () => boolean;
    /**
     * The user showed intent to follow a link to `href`: each mounted
     * `Router.prefetch` declaration covering its route runs, unless it ran for
     * that route less than 30 seconds ago. An href the routes don't parse, or
     * one for the current route, does nothing. `BrowserRouter` calls it on
     * hover, focus and touch, and a test calls it directly.
     */
    readonly intent: (href: string) => Effect.Effect<void>;
}
/**
 * The `Router` service.
 *
 * @stability experimental
 * @category services
 * @since 0.1.0
 */
export declare const Router: Context.Service<Router, Router>;
/**
 * A route union, with its route values' type.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type Routes = Route.AnyUnion & {
    readonly Type: {
        readonly _tag: string;
    };
};
declare const Push_base: Command.Service<Push, "@effect/ui/Router/Push", {
    readonly route: {
        readonly _tag: string;
    };
}, Schema.Literals<readonly ["navigated", "blocked"]>, false, Schema.Never, never>;
/**
 * The Command behind `push`. Use `push`, which types the route value; the
 * class is what a Layer fake or a story's `resolve` step names.
 *
 * @stability experimental
 * @category commands
 * @since 0.1.0
 */
export declare class Push extends Push_base {
    static readonly layer: Layer.Layer<Push, never, Router>;
}
declare const Replace_base: Command.Service<Replace, "@effect/ui/Router/Replace", {
    readonly route: {
        readonly _tag: string;
    };
}, Schema.Literals<readonly ["navigated", "blocked"]>, false, Schema.Never, never>;
/**
 * The Command behind `replace`. Use `replace`, which types the route value;
 * the class is what a Layer fake or a story's `resolve` step names.
 *
 * @stability experimental
 * @category commands
 * @since 0.1.0
 */
export declare class Replace extends Replace_base {
    static readonly layer: Layer.Layer<Replace, never, Router>;
}
/**
 * Pushes a history entry for a route value of the given union.
 *
 * **Details**
 *
 * The route must be a complete value of `routes`, such as one built with
 * `routes.make`; pass the union given to the Router Layer or one of its
 * subsets. A route equal to the current one does nothing: unlike a link to
 * it, it sends no message. It returns `"blocked"` without navigating while a
 * `Router.blocked` Subscription holds a block. Map the outcome to a message
 * with `Command.map`, or end it with no message with `Command.asNoop`, which
 * also hides a `"blocked"` outcome. The component requires `Push`.
 *
 * @stability experimental
 * @category commands
 * @since 0.1.0
 */
export declare const push: <U extends Routes>(_routes: U, route: U["Type"]) => Command.Issued<Outcome, Push, Outcome, "Effect">;
/**
 * Replaces the current history entry with a route value of the given union.
 *
 * **Details**
 *
 * Typed like `push`, and like it does nothing for the current route. A
 * replace that stays on the page, with the same tag and pathname, settles
 * quietly: it isn't announced and leaves focus and scroll alone. A search
 * that a page writes as the user types is better written with `patchSearch`.
 * The component requires `Replace`.
 *
 * @stability experimental
 * @category commands
 * @since 0.1.0
 */
export declare const replace: <U extends Routes>(_routes: U, route: U["Type"]) => Command.Issued<Outcome, Replace, Outcome, "Effect">;
declare const PatchSearch_base: Command.Service<PatchSearch, "@effect/ui/Router/PatchSearch", {
    readonly route: {
        readonly _tag: string;
    };
    readonly patch: Readonly<Record<string, unknown>>;
    readonly history: "push" | "replace";
    readonly scroll: boolean;
}, Schema.Literals<readonly ["navigated", "blocked", "stale"]>, false, Schema.Never, never>;
/**
 * The Command behind `patchSearch`. Use `patchSearch`, which types the patch;
 * the class is what a Layer fake or a story's `resolve` step names.
 *
 * @stability experimental
 * @category commands
 * @since 0.1.0
 */
export declare class PatchSearch extends PatchSearch_base {
    static readonly layer: Layer.Layer<PatchSearch, never, Router>;
}
/**
 * Writes some of the current route's search params, keeping the rest.
 *
 * **When to use**
 *
 * Use to keep view state such as a search box's text, a filter or a page
 * number in the URL, with no copy in the Model.
 *
 * **Details**
 *
 * `route` is the route the page holds, and `patch` is typed by its search
 * fields: `undefined` removes a param, or resets it to its default. When the
 * Command runs, the patch applies to the Router's current search; the held
 * route only names the path, so two patches issued in one round trip both
 * land. If the Router's path no longer matches the held route, the Command
 * does nothing and returns `"stale"`.
 *
 * It replaces the history entry by default; `{ history: "push" }` pushes
 * one. Params the route doesn't declare, such as `utm_source`, are kept,
 * printed after the declared ones in their original order, and so is the
 * `#hash`. A patch that changes nothing doesn't navigate.
 *
 * The navigation is quiet: `Settled.quiet` is `true`, so the browser Router
 * announces nothing and leaves focus alone. It leaves scroll alone too,
 * unless `{ scroll: true }` asks it to scroll to the top. A push still runs
 * the `Router.prefetch` declarations. `Router.blocked` doesn't block it.
 * The component requires `PatchSearch`.
 *
 * **Gotchas**
 *
 * Key the page by `printPath`, not `print`: a page keyed by its search
 * remounts on every patch and loses its Model. If a block held when the patch
 * ran is gone when it settles, `PatchSearchLostBlock` is reported.
 *
 * **Example** (A search box bound to the URL)
 *
 * ```ts
 * import { Command, Route, Router } from "@effect/ui"
 * import { Schema } from "effect"
 *
 * const AppRoute = Route.union({
 *   Search: Route.make("/search", { search: { q: Schema.optional(Schema.String) } }),
 *   NotFound: Route.make("/*")
 * })
 * const SearchRoute = AppRoute.subset(["Search"])
 *
 * const typed = (route: typeof SearchRoute.Type, text: string) =>
 *   Router.patchSearch(AppRoute, route, { q: text || undefined }).pipe(Command.asNoop)
 * ```
 *
 * @see {@link replace} to navigate to a whole route value instead
 * @stability experimental
 * @category commands
 * @since 0.1.0
 */
export declare const patchSearch: <U extends Routes, R extends U["Type"]>(_routes: U, route: R, patch: NoInfer<SearchPatch<R>>, options?: {
    readonly history?: "push" | "replace" | undefined;
    readonly scroll?: boolean | undefined;
} | undefined) => Command.Issued<PatchOutcome, PatchSearch, PatchOutcome, "Effect">;
declare const Back_base: Command.Service<Back, "@effect/ui/Router/Back", {}, Schema.Literals<readonly ["navigated", "blocked"]>, false, Schema.Never, never>;
/**
 * Goes back one history entry.
 *
 * @stability experimental
 * @category commands
 * @since 0.1.0
 */
export declare class Back extends Back_base {
    static readonly layer: Layer.Layer<Back, never, Router>;
}
declare const Forward_base: Command.Service<Forward, "@effect/ui/Router/Forward", {}, Schema.Literals<readonly ["navigated", "blocked"]>, false, Schema.Never, never>;
/**
 * Goes forward one history entry.
 *
 * @stability experimental
 * @category commands
 * @since 0.1.0
 */
export declare class Forward extends Forward_base {
    static readonly layer: Layer.Layer<Forward, never, Router>;
}
declare const Load_base: Command.Service<Load, "@effect/ui/Router/Load", {
    readonly href: string;
}, Schema.Literals<readonly ["navigated", "blocked"]>, false, Schema.Never, never>;
/**
 * Loads an href with a full page load, such as an external URL.
 *
 * @stability experimental
 * @category commands
 * @since 0.1.0
 */
export declare class Load extends Load_base {
    static readonly layer: Layer.Layer<Load, never, Router>;
}
/**
 * Blocks navigation under a key while the Subscription runs, such as while a
 * form has unsaved changes.
 *
 * **Details**
 *
 * While any block is held, `Push`, `Replace`, `Back`, `Forward` and `Load`
 * return `"blocked"` and links aren't followed. Back and forward in the
 * browser can't be blocked, only reverted: the Router moves back to the
 * entry it was on, announces nothing and leaves focus alone.
 *
 * Writes within the page aren't blocked: `PatchSearch`, and back and forward
 * between entries of the same page that differ in their search only. So a
 * search box on a page with unsaved changes still types, and the user can
 * go back after `?page=2`. The block is
 * held while `subscriptions` returns it, so the Model says when, and it's
 * released when the instance unmounts. It sends no messages.
 *
 * In the browser, `BrowserRouter` also asks the browser to warn before the
 * page unloads, unless its `warnOnUnload` option is `false`. This covers
 * reloads, closing the tab and links the routes don't parse. The warning
 * saves nothing. The browser chooses its text and requires prior user
 * interaction to show it. The warning may not appear, especially on mobile
 * when a tab is discarded in the background. Save drafts as the user types
 * or on `visibilitychange` rather than relying on the warning.
 *
 * The Subscription is named `@effect/ui/Router/blocked` and `key` is its
 * dep, so `Router.blocked("form")` has the Subscription key
 * `@effect/ui/Router/blocked:"form"`.
 *
 * **Example** (Blocking navigation while a form is dirty)
 *
 * ```ts
 * import { Router } from "@effect/ui"
 *
 * const subscriptions = ({ model }: { readonly model: { readonly dirty: boolean } }) =>
 *   model.dirty ? [Router.blocked("form")] : []
 * ```
 *
 * @stability experimental
 * @category subscriptions
 * @since 0.1.0
 */
export declare const blocked: (key: string) => Subscription.Subscription<never, Router>;
/**
 * Everything a Router Layer provides.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type Services = Router | Push | Replace | PatchSearch | Back | Forward | Load;
/**
 * Reads the Router's current route as a value of the given union.
 *
 * **When to use**
 *
 * Use to initialize a routed root's props from its Router rather than stating
 * the initial URL again at the mount site.
 *
 * **Gotchas**
 *
 * Dies if the given union cannot parse the current location. Pass the union
 * used by the Router Layer, or a subset that includes the current route.
 *
 * @stability experimental
 * @category accessors
 * @since 0.1.0
 */
export declare const currentRoute: <U extends Routes>(routes: U) => Effect.Effect<U["Type"], never, Router>;
/**
 * The props of a root whose only prop is the route: `{ route }`, read from
 * the Router when the root mounts.
 *
 * **When to use**
 *
 * Use as a routed root's props in `BrowserHost.mount`, `TestHost.mount` or
 * `HtmlServer.renderToHtml`, which run it once before `init`. The mount
 * then requires the `Router`. A root with other props maps
 * `Router.currentRoute` to them instead.
 *
 * `init` still receives a plain route, so a Story or a test can start the
 * root on any page by passing `{ route }` with no Router.
 *
 * **Gotchas**
 *
 * Dies if the given union cannot parse the current location, as
 * `currentRoute` does.
 *
 * **Example** (Mounting a routed root)
 *
 * ```ts
 * import { Effect, Schema } from "effect"
 * import { Component, Route, Router } from "@effect/ui"
 * import { TestHost } from "@effect/ui/testing"
 *
 * const AppRoute = Route.union({
 *   Home: Route.make("/"),
 *   NotFound: Route.make("/*")
 * })
 *
 * const App = Component.define({
 *   name: "App",
 *   props: Schema.Struct({ route: AppRoute }),
 *   model: AppRoute,
 *   message: Schema.Never
 * }).make({
 *   init: ($) => $.props.route,
 *   update: ($) => $.model,
 *   view: (h, route) => h.el("p", route._tag)
 * })
 *
 * // Requires the Router: the initial route comes from its URL.
 * const mount = TestHost.mount(App, Router.props(AppRoute)).pipe(
 *   Effect.provide(Router.memory({ routes: AppRoute, url: "/" }))
 * )
 * ```
 *
 * @stability experimental
 * @category accessors
 * @since 0.1.0
 */
export declare const props: <U extends Routes>(routes: U) => Effect.Effect<{
    readonly route: U["Type"];
}, never, Router>;
/**
 * The Subscription that feeds route changes into a root's `update`.
 *
 * **Details**
 *
 * Pass the route held in the Model. The first location is suppressed when its
 * tag and printed URL match that route. Otherwise it is delivered, and a
 * `RouteMismatch` is reported if the Router has not navigated (sequence 0).
 * Hydrated hash roots skip that report, and so do roots hydrated from a
 * `static: true` render whose route differs from the Router's in its search
 * only, as a page prerendered at `/search` and opened at `/search?q=x`, or
 * where both are the catch-all `"/*"` route, as a 404 prerendered at `/404`
 * and served at `/some/old-link`.
 * Later locations are always delivered, and the held route is delivered
 * again when a link to it is followed.
 * `f` also gets the location, whose `index` is the history entry's, as a
 * screen stack needs.
 * The key stays stable as the held route changes. A subset only sees its own
 * routes. On the server the root is checked once without running its Streams,
 * regardless of the navigation sequence.
 *
 * A navigation Command such as `Router.push` runs in the flush its `update`
 * caused, and this Subscription delivers the new route from inside it. The
 * root and its pages render the new route in that flush, so a field whose
 * value is read from the search keeps what the user typed and where the caret
 * is. A navigation issued from `init` while the root mounts runs after it has
 * mounted.
 *
 * Use this helper rather than `Router.changes` directly: the browser Router
 * times scroll, announcements and focus from the flush in which the root
 * received the change.
 *
 * @stability experimental
 * @category subscriptions
 * @since 0.1.0
 */
export declare const subscription: <U extends Routes, Msg>(routes: U, held: U["Type"], f: (route: U["Type"], location: Location) => Msg) => Subscription.Subscription<Msg, Router>;
declare const PageTypeId: "~@effect/ui/Router/Page";
/**
 * A page a `Router.prefetch` handler names: a component and its props.
 * `R` is the services of the component's own queries.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface Page<out R = never> {
    readonly [PageTypeId]: {
        readonly _R: Types.Covariant<R>;
    };
    readonly component: Component.Any;
    readonly props: unknown;
}
/**
 * The reads a component's own queries name: what `Router.page` adds to the
 * declarer's requirements.
 *
 * @stability experimental
 * @category utility types
 * @since 0.1.0
 */
export type PageRequirements<C> = C extends unknown ? Component.QueryServices<Component.Queries<C>> : never;
type PageInput<C> = true extends (C extends unknown ? IsErased<Component.Model<C>> : never) ? ErasedPage : unknown;
type IsErased<M> = [M] extends [never] ? true : 0 extends (1 & M) ? true : false;
interface ErasedPage {
    readonly "Router.page needs the component's Model to find its queries. Pass the component, not a Mountable": unique symbol;
}
/**
 * Names a page for a `Router.prefetch` handler: a component and its props.
 *
 * **Details**
 *
 * The props argument is left out when the component takes none, as with
 * a component call's `props`. The page's own queries join the declaring component's
 * requirements, so a query the page provides itself is a compile error at
 * `mount`: provide it at the declarer, or return `[]` for that route.
 *
 * **Gotchas**
 *
 * Accepts a component built with `Component.define`, with or without
 * `Component.provide`. Rejects features and `Component.Mountable` values,
 * whose erased Model hides their queries.
 *
 * @stability experimental
 * @category subscriptions
 * @since 0.1.0
 */
export declare const page: <C extends Component.Any>(component: C & PageInput<C>, ...props: {} extends Component.Props<C> ? [props?: Component.Props<C>] : [props: Component.Props<C>]) => Page<PageRequirements<C>>;
/**
 * The map `Router.prefetch` takes: a handler per route tag, given the route
 * value as `match` gives it, returning the route's pages.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type PrefetchMap<U extends Routes> = {
    readonly [K in U["Type"]["_tag"]]: (route: Extract<U["Type"], {
        readonly _tag: K;
    }>) => ReadonlyArray<Page<any>>;
};
/**
 * The queries every page of a `Router.prefetch` map names.
 *
 * @stability experimental
 * @category utility types
 * @since 0.1.0
 */
export type PrefetchRequirements<M> = {
    readonly [K in keyof M]: M[K] extends (route: any) => ReadonlyArray<infer P> ? PageRequirement<P> : never;
}[keyof M];
type PageRequirement<P> = P extends Page<infer R> ? R : never;
/**
 * Declares the queries of each route's pages, so they are fetched before the
 * pages mount: on link intent and on navigation.
 *
 * **Details**
 *
 * Return it from a component's `subscriptions`. The map is exhaustive over
 * the routes it is given: pass `AppRoute.subset(...)` to declare a section's
 * routes only, and return `[]` for a route with nothing to fetch. For each
 * page the runtime runs `init` with the page's props, discarding its
 * Commands, prefetches what its queries would watch first, and walks its
 * initial view into its component children. A query that waits on loaded
 * data is skipped, and so is a feature child.
 *
 * The declaration runs in the declaring instance's context, so the queries must
 * be provided at the declarer or above it. A query below the page that the
 * declarer can't see is skipped, and reported as `PrefetchQueryNotProvided`
 * unless a `Component.provide` sits between the page and the component that
 * needs it. A throw from `init`, a query or `view` during the walk stops
 * that page's walk and is reported as `PrefetchThrew`.
 *
 * It runs on `intent(href)`, which `BrowserRouter` calls on hover, focus
 * and touch, at most once per route every 30 seconds per declarer. A push, a
 * link click and a replace that changes the pathname run it as well, before
 * the route changes, and never wait for it. Back, forward, a reload and the
 * first mount run nothing. Once a push settles, each declared page with no
 * mounted instance is reported as `PrefetchPageNotMounted`, and each entry
 * an instance created since the push never watched as
 * `PrefetchEntryNotWatched`.
 *
 * With `staleTime: 0`, the page renders prefetched data immediately but
 * refetches on mount. With `staleTime` between 0 and 30 seconds, the intent
 * guard can suppress a second hover that would refresh stale data, leaving
 * the page to render stale data and refetch on mount.
 *
 * One `Router.prefetch` per instance: a second one throws. Nothing runs on
 * the server.
 *
 * **Example** (Prefetching a detail page)
 *
 * ```ts
 * import { Schema } from "effect"
 * import { Query } from "@effect/ui"
 * import { Component, Route, Router } from "@effect/ui"
 *
 * const AppRoute = Route.union({
 *   Home: Route.make("/"),
 *   Person: Route.make("/people/:id", { params: { id: Schema.Number } })
 * })
 *
 * class GetPerson extends Query.Service<GetPerson>()("GetPerson", {
 *   args: { id: Schema.Number },
 *   success: Schema.String,
 *   error: Schema.Never,
 *   staleTime: "1 minute"
 * }) {}
 *
 * const Person = Component.define({
 *   name: "Person",
 *   props: Schema.Struct({ id: Schema.Number }),
 *   model: Schema.Struct({}),
 *   message: Schema.Never,
 *   queries: { person: { query: GetPerson, args: ({ props }) => ({ id: props.id }) } }
 * }).make({
 *   init: () => ({}),
 *   update: ($) => $.model,
 *   view: (h) => h.el("p", "Person")
 * })
 *
 * const subscriptions = () => [
 *   Router.prefetch(AppRoute, {
 *     Home: () => [],
 *     Person: ({ params }) => [Router.page(Person, { id: params.id })]
 *   })
 * ]
 * ```
 *
 * @stability experimental
 * @category subscriptions
 * @since 0.1.0
 */
export declare const prefetch: <U extends Routes, const M extends PrefetchMap<U>>(routes: U, map: M) => Subscription.Subscription<never, Router | PrefetchRequirements<M>>;
declare const PrefetchThrew_base: new <A extends Record<string, any> = {}>(args: Types.VoidIfEmpty<{ readonly [P in keyof A as P extends "_tag" ? never : P]: A[P]; }>) => Readonly<A> & {
    readonly _tag: "PrefetchThrew";
} & import("effect/Pipeable").Pipeable;
/**
 * A component or view threw while a `Router.prefetch` declaration walked a
 * page. That page's walk stopped. The declarer is unaffected.
 *
 * @stability experimental
 * @category problems
 * @since 0.1.0
 */
export declare class PrefetchThrew extends PrefetchThrew_base<{
    readonly message: string;
    /** The declaring instance's path. */
    readonly path: string;
    /** The page's component name. */
    readonly page: string;
    /** What `init`, a query or `view` threw. */
    readonly error: unknown;
}> {
}
declare const PrefetchQueryNotProvided_base: new <A extends Record<string, any> = {}>(args: Types.VoidIfEmpty<{ readonly [P in keyof A as P extends "_tag" ? never : P]: A[P]; }>) => Readonly<A> & {
    readonly _tag: "PrefetchQueryNotProvided";
} & import("effect/Pipeable").Pipeable;
/**
 * A query in a `Router.prefetch` walk is missing from the declarer's context,
 * with no `Component.provide` between the page and the component that needs
 * it. That read was skipped.
 *
 * @stability experimental
 * @category problems
 * @since 0.1.0
 */
export declare class PrefetchQueryNotProvided extends PrefetchQueryNotProvided_base<{
    readonly message: string;
    /** The declaring instance's path. */
    readonly path: string;
    /** The page's component name. */
    readonly page: string;
    /** The query's name. */
    readonly query: string;
}> {
}
declare const PrefetchPageNotMounted_base: new <A extends Record<string, any> = {}>(args: Types.VoidIfEmpty<{ readonly [P in keyof A as P extends "_tag" ? never : P]: A[P]; }>) => Readonly<A> & {
    readonly _tag: "PrefetchPageNotMounted";
} & import("effect/Pipeable").Pipeable;
/**
 * After a push settled, a page its `Router.prefetch` declaration named has
 * no mounted instance.
 *
 * @stability experimental
 * @category problems
 * @since 0.1.0
 */
export declare class PrefetchPageNotMounted extends PrefetchPageNotMounted_base<{
    readonly message: string;
    /** The declaring instance's path. */
    readonly path: string;
    /** The page's component name. */
    readonly page: string;
}> {
}
declare const PrefetchEntryNotWatched_base: new <A extends Record<string, any> = {}>(args: Types.VoidIfEmpty<{ readonly [P in keyof A as P extends "_tag" ? never : P]: A[P]; }>) => Readonly<A> & {
    readonly _tag: "PrefetchEntryNotWatched";
} & import("effect/Pipeable").Pipeable;
/**
 * After a push settled, the page instances created since the push never
 * watched an entry the `Router.prefetch` declaration fetched for them.
 *
 * @stability experimental
 * @category problems
 * @since 0.1.0
 */
export declare class PrefetchEntryNotWatched extends PrefetchEntryNotWatched_base<{
    readonly message: string;
    /** The declaring instance's path. */
    readonly path: string;
    /** The page's component name. */
    readonly page: string;
    /** The query's name. */
    readonly query: string;
    /** The entry's log key. */
    readonly logKey: string;
}> {
}
/**
 * A history a Router runs on: `Router.memory` keeps one in memory, and the
 * browser Router wraps `window.history`.
 *
 * **Details**
 *
 * `go` moves through the entries and, synchronously or later, reports the
 * entry it landed on to the listener given to `listen`, as the browser's
 * `popstate` does. Pass `true` as the callback's third argument when the
 * host already animated the traversal to suppress a second view transition.
 * `state` is opaque to the history; the Router stores the entry's index and
 * its history-restore snapshot in it.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface History {
    readonly current: () => {
        readonly url: string;
        readonly state: unknown;
    };
    readonly push: (url: string, state: unknown) => void;
    readonly replace: (url: string, state: unknown) => void;
    readonly go: (delta: number) => void;
    readonly load: (href: string) => void;
    readonly listen: (popped: (url: string, state: unknown, animated?: boolean) => void) => () => void;
}
/**
 * A navigation the Router has finished: the first flush, from the one in
 * which the root received it, in which no provided Layer build begun since is
 * still pending.
 * The browser Router scrolls, announces and moves focus then.
 *
 * **Details**
 *
 * Every navigation settles. A quiet one stays on the page, and the host
 * neither announces it nor moves focus. These are quiet:
 *
 * - a `patchSearch`, replace or push;
 * - a replace to the same page: the same tag and pathname;
 * - back and forward between entries of the same page.
 *
 * A push to the same page, such as a `?page=2` link or a GET form, is loud.
 * A quiet navigation that supersedes a loud one before it settles is
 * settled loud, with it.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface Settled {
    readonly location: Location;
    /** The pathname before the navigation. */
    readonly from: string;
    /** The history entry's index. */
    readonly index: number;
    /** The root's container. */
    readonly container: unknown;
    /** The title of the head folded in the flush, which the navigation announcement reads. */
    readonly title: string | undefined;
    /** Whether the navigation stayed on the page, so it isn't announced and focus stays. */
    readonly quiet: boolean;
    /**
     * Whether the host scrolls: always for a loud navigation and for back and
     * forward, and for a quiet push or replace only when `patchSearch` was given
     * `{ scroll: true }`.
     */
    readonly scroll: boolean;
}
/**
 * The options of `make`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface Options {
    readonly routes: Route.AnyUnion;
    readonly history: History;
    /** Called once per navigation, when it settles. */
    readonly onSettled?: ((settled: Settled) => void) | undefined;
    /**
     * Called for a change to the `#hash` alone within the same route, with the
     * index of the history entry it moved to. `onLeave` was called for the entry
     * it left, so a pop can restore that entry's scroll position. An href to the
     * current `#hash` also calls it, with the current index and no `onLeave`.
     */
    readonly onHash?: ((hash: string, action: "push" | "pop", index: number) => void) | undefined;
    /** Called before the Router leaves the history entry at `index`. */
    readonly onLeave?: ((index: number) => void) | undefined;
    /** Called with `true` when the first block is held and `false` when the last is released. */
    readonly onBlocked?: ((blocked: boolean) => void) | undefined;
    /**
     * Saves each entry's state when the Router leaves it and restores it on
     * back and forward. Defaults to `true`. Turn it off for a host that keeps
     * the pages of earlier entries mounted, such as a native screen stack,
     * where nothing would read the saves.
     */
    readonly restore?: boolean | undefined;
    /**
     * Throttles the replaces that stay on the page, such as a `patchSearch` per
     * keystroke, to stay under the browser's rate limit on history calls. The
     * first is written at once, and then the latest one at the end of each
     * `interval`. The Router's location changes at once either way.
     * `flushOn` is given the function that writes a pending replace now, as on
     * `pagehide`, and returns its cleanup.
     */
    readonly throttle?: {
        readonly interval: Duration.Input;
        readonly flushOn?: ((flush: () => void) => () => void) | undefined;
    } | undefined;
}
declare const RouteMismatch_base: new <A extends Record<string, any> = {}>(args: Types.VoidIfEmpty<{ readonly [P in keyof A as P extends "_tag" ? never : P]: A[P]; }>) => Readonly<A> & {
    readonly _tag: "RouteMismatch";
} & import("effect/Pipeable").Pipeable;
/**
 * Reports that an initial held route differs from the Router location.
 *
 * @stability experimental
 * @category problems
 * @since 0.1.0
 */
export declare class RouteMismatch extends RouteMismatch_base<{
    readonly message: string;
    readonly have: string;
    readonly router: string;
}> {
}
declare const PatchSearchLostBlock_base: new <A extends Record<string, any> = {}>(args: Types.VoidIfEmpty<{ readonly [P in keyof A as P extends "_tag" ? never : P]: A[P]; }>) => Readonly<A> & {
    readonly _tag: "PatchSearchLostBlock";
} & import("effect/Pipeable").Pipeable;
/**
 * Reports that a block held when `patchSearch` ran was gone when the
 * navigation settled, as when a page keyed by its search remounts on the
 * patch and loses its Model. It can also fire when the Model releases the
 * block in response to the new route.
 *
 * @stability experimental
 * @category problems
 * @since 0.1.0
 */
export declare class PatchSearchLostBlock extends PatchSearchLostBlock_base<{
    readonly message: string;
    /** The keys of the blocks that were released. */
    readonly keys: ReadonlyArray<string>;
}> {
}
declare const HistoryWriteFailed_base: new <A extends Record<string, any> = {}>(args: Types.VoidIfEmpty<{ readonly [P in keyof A as P extends "_tag" ? never : P]: A[P]; }>) => Readonly<A> & {
    readonly _tag: "HistoryWriteFailed";
} & import("effect/Pipeable").Pipeable;
/**
 * Reports that the history threw on a replace, as a browser does past its
 * rate limit on history calls. The Router's location changed anyway, so the
 * address bar shows an older URL until the next write.
 *
 * @stability experimental
 * @category problems
 * @since 0.1.0
 */
export declare class HistoryWriteFailed extends HistoryWriteFailed_base<{
    readonly message: string;
    /** The URL the Router tried to write. */
    readonly url: string;
    /** What the history threw. */
    readonly error: unknown;
}> {
}
declare const SnapshotWriteFailed_base: new <A extends Record<string, any> = {}>(args: Types.VoidIfEmpty<{ readonly [P in keyof A as P extends "_tag" ? never : P]: A[P]; }>) => Readonly<A> & {
    readonly _tag: "SnapshotWriteFailed";
} & import("effect/Pipeable").Pipeable;
/**
 * Writing the instances' saved state (each Model, plus its query results) into
 * `history.state` threw, as a browser does when the state is too large. The
 * history entry was written with its index only, so the saved state survives
 * in memory and not across a reload.
 *
 * @stability experimental
 * @category problems
 * @since 0.1.0
 */
export declare class SnapshotWriteFailed extends SnapshotWriteFailed_base<{
    readonly message: string;
    /** What the history threw. */
    readonly error: unknown;
}> {
}
/**
 * Builds a Router Layer on a `History`, for hosts that bring their own.
 *
 * **Details**
 *
 * The Router resolves every href through `routes`: redirects and a trailing
 * slash are replaced with the canonical URL, and an href the routes don't
 * parse is a full page load. It implements blocking, history restore and the
 * settle timing; a host adds scroll, announcements and focus in `onSettled`.
 *
 * History restore: unless `restore` is `false`, before leaving an entry,
 * the Router saves the encoded state of every mounted instance by path: its
 * Model and query results. It can't save only the page's
 * subtree, because which instances the navigation unmounts is only known
 * after it. On back and forward, an instance created for the entry adopts its
 * saved state, so only the re-keyed subtree is restored, and an instance that
 * stayed mounted keeps its own. As with hydration, `init` is replayed and
 * every one of its Commands runs. A component's `restore` option in
 * `Component.define` keeps it out of the snapshot, or saves another Model in
 * place of its own. An owner of shared state whose `shares` has `collects`
 * also saves the message its readers' reports last sent, and a restored owner
 * compares their reports with it.
 *
 * A restored query result seeds the cache when its entry is cold, as after a
 * reload: the entry is stored stale, so the first frame shows the data with
 * `waiting: true` and one refetch runs. If the refetch fails, the data stays
 * as the Failure's previous Success. A warm entry is used as it is. A result
 * taken under an optimistic patch is never a seed: it is dropped from the
 * restored state and starts from loading.
 *
 * Saved state is decoded with the component's current Schemas, as one value.
 * State that doesn't decode, such as state an older build wrote before its
 * Model or state format changed, is dropped whole: the instance runs `init`
 * as if nothing was saved, its saved Model is lost too, and its queries
 * fetch afresh.
 *
 * The snapshot is kept in memory per entry. When a push leaves an entry, it's
 * also written into that entry's `state`, so it survives a reload. When that
 * write throws, the entry is written with its index only and
 * `SnapshotWriteFailed` is reported. When back or forward leaves an entry,
 * the host has already moved to the other entry, so the snapshot stays in
 * memory only. After a reload, each root's first mount restores its part of
 * the snapshot written when a push last left the entry, or starts fresh. Once
 * that mount settles, the rest of its part is dropped, so a later remount
 * starts from `init`. An instance that hydrates server-rendered HTML starts
 * from the server's state instead.
 *
 * The snapshot holds server-rendered state only of components the client has
 * built, since only a built component's `restore` option is known. One built
 * but still waiting for its Layer or for its state to decode has the server's
 * state saved through its `restore` option. One not built yet, such as a
 * component below a waiting one, or a keep-alive child the server kept but the
 * client hasn't drawn, has none of its server state saved, even after
 * hydration has settled: after Back or forward it starts from `init`.
 *
 * A state whose Schema encodes asynchronously, as `Schema.File` does, joins
 * the snapshot in memory once it is encoded, after the push has written the
 * entry. Back and forward restore it, and after a reload it starts fresh,
 * with a warning logged the first time. A state that doesn't encode is left
 * out, with a warning logged once per component. An instance whose state holds
 * a `Schema.Redacted` anywhere is left out of the snapshot too, with no
 * warning. A state whose Schema decodes asynchronously shows nothing until it
 * is decoded, then starts from it.
 *
 * With `throttle`, a replace that stays on the page is written at once, and
 * then at most once per interval, with the latest URL. A pending one is
 * written before a push, a change to the hash, back, forward, a full page
 * load, the host's `flushOn` and the Layer's Scope closing. It is dropped
 * when the host moves to another entry by itself, as with the back button,
 * since that entry is no longer current. A replace the history throws on is
 * reported as `HistoryWriteFailed`, whether it was written at once or later.
 *
 * Every navigation the Router makes closes the cache's fetch-free window
 * after hydration, if adoption hasn't closed it yet.
 *
 * @stability experimental
 * @category constructors
 * @since 0.1.0
 */
export declare const make: (options: Options) => Layer.Layer<Services>;
/**
 * A history kept in memory, starting at `url`.
 *
 * **Details**
 *
 * `go` reports the entry it lands on synchronously, and does nothing past
 * either end. `load` records the href in `loaded` instead of leaving the page.
 *
 * @stability experimental
 * @category constructors
 * @since 0.1.0
 */
export declare const memoryHistory: (url?: string) => History & {
    readonly entries: () => ReadonlyArray<string>;
    readonly index: () => number;
    readonly loaded: () => ReadonlyArray<string>;
};
/**
 * A Router on an in-memory history, for tests and `TestHost`.
 *
 * **Details**
 *
 * It needs no DOM. Pass your own `memoryHistory` as `history` to inspect the
 * entries, or to move through them as the back button would. A full page
 * load is recorded by the history instead of leaving the page.
 *
 * @stability experimental
 * @category layers
 * @since 0.1.0
 */
export declare const memory: (options: {
    readonly routes: Route.AnyUnion;
    readonly url?: string | undefined;
    readonly history?: History | undefined;
}) => Layer.Layer<Services>;
declare const static_: (options: {
    readonly routes: Route.AnyUnion;
    readonly url: string;
}) => Layer.Layer<Services>;
export { 
/**
 * A Router fixed at one URL, for server rendering.
 *
 * **Details**
 *
 * Navigation Commands return `"blocked"` and change nothing. The server
 * resolves the URL itself first, to answer a `notFound` route with a 404
 * and a redirect with a 301. `HtmlServerHttp.layerHttp` does both. For a prerendered hash-routing shell, first call
 * `routes.setBase("#")` and render at `"#/"`, so links and keys agree with
 * `BrowserRouter.layerHash` during hydration.
 *
 * @stability experimental
 * @category layers
 * @since 0.1.0
 */
static_ as static };
//# sourceMappingURL=Router.d.ts.map
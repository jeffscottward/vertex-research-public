import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Reactivity from "effect/reactivity/Reactivity";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import type * as Types from "effect/Types";
import type { Given } from "./internal/given.ts";
/**
 * Identifies a query: a class made by `Service`.
 *
 * @stability experimental
 * @category type IDs
 * @since 0.1.0
 */
export declare const TypeId: TypeId;
/**
 * Identifies a query: a class made by `Service`.
 *
 * @stability experimental
 * @category type IDs
 * @since 0.1.0
 */
export type TypeId = "~@effect/ui/Query";
/**
 * How often a watched entry refetches: a duration, or a function of the last
 * settled result and the arguments that returns one, or `undefined` to stop.
 *
 * **Details**
 *
 * The function form is called once per settle with the result the fetcher
 * produced, a Success or a Failure. A duration under one second has to be
 * spelt as a Duration string such as `"500 millis"`: a bare number under 1000
 * is rejected, since `refetchInterval: 5` is a 5 ms poll written by mistake.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type RefetchInterval<Args, A, E> = Duration.Input | ((result: AsyncResult.Success<A, E> | AsyncResult.Failure<A, E>, args: Args) => Duration.Input | undefined);
/**
 * What every query has in common: its name, and the types of its arguments,
 * its result and its error.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface Query<in out Args, in out A, in out E> {
    readonly [TypeId]: Query.Variance<Args, A, E>;
}
/**
 * Helper types for `Query`.
 *
 * @stability experimental
 * @since 0.1.0
 */
export declare namespace Query {
    /**
     * Phantom variance for a query's arguments, result and error.
     *
     * @category models
     * @since 0.1.0
     */
    interface Variance<in out Args, in out A, in out E> {
        readonly _Args: Types.Invariant<Args>;
        readonly _A: Types.Invariant<A>;
        readonly _E: Types.Invariant<E>;
    }
    /**
     * Any query.
     *
     * @category models
     * @since 0.1.0
     */
    type Any = Query<any, any, any> | Query<any, any, never>;
    /**
     * The arguments of a query.
     *
     * @category utility types
     * @since 0.1.0
     */
    type Args<R> = R extends Query<infer Args, infer _A, infer _E> ? Args : never;
    /**
     * The result of a query.
     *
     * @category utility types
     * @since 0.1.0
     */
    type Success<R> = R extends Query<infer _Args, infer A, infer _E> ? A : never;
    /**
     * The error of a query.
     *
     * @category utility types
     * @since 0.1.0
     */
    type Error<R> = R extends Query<infer _Args, infer _A, infer E> ? E : never;
}
/**
 * A query class, as returned by `Service`.
 *
 * **Details**
 *
 * A `Context.Service` holding the query's fetcher. Attach one with `toLayer`;
 * static methods look up the cache and require the query when they may fetch.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface Service<in out Self, in out Name extends string, in out Args extends Schema.Top, in out Success extends Schema.Top, in out Error extends Schema.Top> extends Context.ServiceClass<Self, Name, (args: Args["Type"]) => Effect.Effect<Success["Type"], Error["Type"]>>, Query<Args["Type"], Success["Type"], Error["Type"]> {
    /**
     * Preserves a supplied Schema; wraps a fields record in `Schema.Struct`.
     * Defaults to an empty struct.
     */
    readonly args: Args;
    readonly success: Success;
    /** Defaults to `Schema.Never`. */
    readonly error: Error;
    /**
     * Builds a Layer providing the fetcher from a function or an Effect. Fetches
     * are interrupted when the Layer's Scope closes, waiting for cleanup before
     * releasing captured resources.
     */
    toLayer<LE = never, LR = never>(build: ((args: Args["Type"]) => Effect.Effect<Success["Type"], Error["Type"]>) | Effect.Effect<(args: Args["Type"]) => Effect.Effect<Success["Type"], Error["Type"]>, LE, LR>): Layer.Layer<Self, LE, Exclude<LR, Scope.Scope>>;
    /**
     * Returns the stored value when it's fresh, and fetches otherwise, joining
     * a fetch already in flight. The result of the fetch is stored.
     *
     * **Gotchas**
     *
     * A call waiting on a fetch that reverts is interrupted. A fetch reverts
     * when the fetcher interrupts itself, and when the Scope of the caller's
     * build closes while no other build watches or waits for the entry. The
     * call never fails with an error the fetcher didn't raise, and never
     * returns a stale value in its place.
     *
     * It returns the server value, never a patched one. Under a run's live
     * patch it returns a fresh entry's value, and otherwise calls the fetcher
     * for its callers alone, storing nothing. Inside a run, on an entry the
     * run invalidates, it always calls the fetcher in the caller's fiber, and
     * stores nothing.
     */
    get(args: Args["Type"]): Effect.Effect<Success["Type"], Error["Type"], Self | Cache>;
    /**
     * Starts a fetch that outlives the caller, unless the entry is fresh, and
     * returns nothing.
     */
    prefetch(args: Args["Type"]): Effect.Effect<void, never, Self | Cache>;
    /**
     * Marks one entry, or every entry of the query when called without
     * arguments, stale. A watched entry refetches at once, a fetch in flight is
     * restarted, and any other entry refetches the next time it's asked for.
     */
    invalidate(args?: Args["Type"]): Effect.Effect<void, never, Cache>;
    /**
     * Watches an entry: loads it if it's cold or stale and nothing else watches
     * it, then emits every change. The Stream starts with the current state
     * when the entry is settled, skips a state equal to the last one, and dies
     * with a fetcher's defect.
     */
    changes(args: Args["Type"]): Stream.Stream<AsyncResult.AsyncResult<Success["Type"], Error["Type"]>, never, Self | Cache>;
    /**
     * Reads an entry's state without fetching. It doesn't create the entry or
     * keep it alive.
     */
    peek(args: Args["Type"]): Effect.Effect<AsyncResult.AsyncResult<Success["Type"], Error["Type"]>, never, Cache>;
    /** One entry, as an invalidation target. */
    entry(args: Args["Type"]): EntryTarget<Query<Args["Type"], Success["Type"], Error["Type"]>>;
    /**
     * An optimistic patch of one entry, applied over its server value while the
     * run that declares it is queued or running. It implies invalidation of
     * the entry.
     */
    patch(args: Args["Type"], f: (value: Success["Type"]) => Success["Type"]): Patch<Query<Args["Type"], Success["Type"], Error["Type"]>>;
    /**
     * An optimistic patch of every entry of the query that holds a Success when
     * the run is issued. It implies invalidation of the whole query.
     */
    patchAll(f: (value: Success["Type"], args: Args["Type"]) => Success["Type"]): Patch<Query<Args["Type"], Success["Type"], Error["Type"]>>;
    /** A write of a run's result into one entry, for a Command's `writes`. */
    set(args: Args["Type"], value: Success["Type"]): Write<Query<Args["Type"], Success["Type"], Error["Type"]>>;
}
/**
 * Helper types for `Service`.
 *
 * @stability experimental
 * @since 0.1.0
 */
export declare namespace Service {
    /**
     * The arguments Schema of an `args` option: the Schema itself, or the
     * struct a fields record makes.
     *
     * @category utility types
     * @since 0.1.0
     */
    type ArgsSchema<Args extends Schema.Top | Schema.Struct.Fields> = Args extends Schema.Top ? Args : Args extends Schema.Struct.Fields ? Schema.Struct<Args> : never;
    /**
     * A Schema whose JSON encoding needs no services, which is what an entry's
     * arguments, result and error have to be.
     *
     * @category models
     * @since 0.1.0
     */
    type NoServices = Schema.Top & {
        readonly DecodingServices: never;
        readonly EncodingServices: never;
    };
}
/**
 * Defines a query service class. Attach its fetcher with `toLayer`.
 *
 * **When to use**
 *
 * Use when data is loaded by its arguments and shared: every caller of the
 * same query with the same arguments sees one entry and one fetch.
 *
 * **Details**
 *
 * - `args` is a fields record or any Schema, none when omitted. The cache
 *   derives an entry's key from the encoded arguments.
 * - `success` is required. `error` defaults to `Schema.Never`.
 * - `staleTime` is required. Zero means always stale and `"Infinity"` means
 *   never stale by age. A stale entry is still served at once; it refetches
 *   when its first watcher arrives, on `get` or `prefetch`, on a host edge,
 *   on its interval, or when it's invalidated.
 * - `idleTimeToLive` is how long an entry nothing watches stays in the cache.
 *   It overrides the cache's default of 5 minutes.
 * - `refetchInterval` polls an entry while it's watched.
 * - `tags` lists the invalidation tags the query belongs to.
 * - `persist` saves the query's Successes and restores them after a reload,
 *   stale, when the app provides `QueryPersistence.layerKvs`. Without that
 *   Layer it does nothing.
 * - `reactivityKeys` maps arguments to `Reactivity.KeysInput` so each live
 *   entry invalidates on matching publications when `Reactivity.Reactivity`
 *   is in context. Pick either `reactivityKeys` or Command `invalidates` per
 *   query.
 *
 * `toLayer` takes a fetcher function or an Effect that builds one once per
 * Layer build. Retries go inside the fetcher (`Effect.retry`); the cache never
 * retries.
 *
 * **Gotchas**
 *
 * - The definition throws on a negative `staleTime` or `idleTimeToLive`, and
 *   on a constant `refetchInterval` that is zero, negative or a bare number
 *   under 1000.
 * - Calling a query throws when its arguments don't encode, or encode to
 *   something JSON can't carry.
 * - `{ id }` and `{ id, page: 1 }` are two entries, even when a default makes
 *   them one request.
 * - An optional field of the `args` struct that is `undefined` is the same
 *   as a missing one: `{ id, page: undefined }` and `{ id }` are one entry.
 *   The property is dropped before the `args` Schema checks or encodes the
 *   arguments.
 * - Only the fields of the `args` struct itself are covered. What a field
 *   holds reaches the Schema as it was passed: a nested struct, a union, a
 *   class, a record, a tuple, an `Option` or a collection. So do arguments
 *   that are not a struct, such as a `Schema.Class` or a union.
 * - Everywhere else the Schema's encoding decides. The default JSON encoding
 *   of a type that allows both `undefined` and `null` encodes both as
 *   `null`. So for a nested `page: Schema.optional(Schema.NullOr(Schema.Number))`,
 *   `{ filter: { page: undefined } }` and `{ filter: { page: null } }` are
 *   one entry, and the later call gets the data of the earlier one.
 *   `{ filter: {} }` is another entry. The same goes for a required key, a
 *   record's value and a tuple's element of such a type.
 * - Other Schemas differ. `Schema.Any` passes values through, so an
 *   `undefined` property is the same as a missing one. An encoding that
 *   distinguishes `undefined` from `null` gives them separate entries; use
 *   one when the fetcher treats them differently.
 * - The property's type decides whether `undefined` is allowed, so a
 *   `Schema.optionalKey(Schema.Number)` property rejects it. A type made with
 *   `Schema.declare` is not asked: under `Schema.optionalKey` its `undefined`
 *   is left to the Schema. An `undefined` that the Schema's own encoding
 *   produces is left to the Schema too.
 * - Only a property the arguments hold as their own plain data is dropped.
 *   One they inherit, or one behind a getter, is left to the Schema.
 * - The arguments are never changed. When a property is dropped, the Schema
 *   gets a copy without it.
 * - The fetcher gets the arguments of the call that created the entry, so it
 *   can see either form.
 *
 * **Example** (A query that captures a service)
 *
 * ```ts import.meta.vitest
 * import { Context, Effect, Layer, Schema } from "effect"
 * import { Query } from "@effect/ui"
 *
 * class UsersApi extends Context.Service<UsersApi, {
 *   readonly name: (id: string) => Effect.Effect<string>
 * }>()("UsersApi") {}
 *
 * class GetUserName extends Query.Service<GetUserName>()("users/GetUserName", {
 *   args: { id: Schema.String },
 *   success: Schema.String,
 *   error: Schema.Never,
 *   staleTime: "1 minute"
 * }) {
 *   static readonly layer = this.toLayer(Effect.gen(function*() {
 *     const api = yield* UsersApi
 *     return ({ id }) => api.name(id)
 *   }))
 * }
 *
 * const layer = GetUserName.layer.pipe(
 *   Layer.provide(Layer.succeed(UsersApi, { name: (id) => Effect.succeed(`user-${id}`) })),
 *   Layer.merge(Query.layer())
 * )
 *
 * await Effect.runPromise(GetUserName.get({ id: "1" }).pipe(Effect.provide(layer))) // => "user-1"
 * ```
 *
 * @stability experimental
 * @category constructors
 * @since 0.1.0
 */
export declare const Service: <Self>() => <const Name extends string, const Args extends Service.NoServices | {
    readonly [x: string]: Service.NoServices;
} = {}, Success extends Service.NoServices = never, Error extends Service.NoServices = Schema.Never>(name: Name, options: NoInfer<Given<"args", Args, {}> & Given<"error", Error, Schema.Never>> & {
    readonly args?: Args | undefined;
    readonly success: Success;
    readonly error?: Error | undefined;
    readonly staleTime: Duration.Input;
    readonly idleTimeToLive?: Duration.Input | undefined;
    readonly refetchInterval?: RefetchInterval<Service.ArgsSchema<Args>["Type"], Success["Type"], Error["Type"]> | undefined;
    readonly tags?: ReadonlyArray<Tag> | undefined;
    readonly persist?: boolean | undefined;
    readonly reactivityKeys?: ((args: Service.ArgsSchema<Args>["Type"]) => Reactivity.KeysInput) | undefined;
}) => Service<Self, Name, Service.ArgsSchema<Args>, Success, Error>;
/**
 * Identifies an infinite query: a class made by `InfiniteService`.
 *
 * @stability experimental
 * @category type IDs
 * @since 0.1.0
 */
export declare const InfiniteTypeId: InfiniteTypeId;
/**
 * Identifies an infinite query: a class made by `InfiniteService`.
 *
 * @stability experimental
 * @category type IDs
 * @since 0.1.0
 */
export type InfiniteTypeId = "~@effect/ui/Query/Infinite";
/**
 * An infinite query: a query whose entry holds every page loaded so far, as an
 * array. Its result is the page array, so `peek`, `changes` and `get`
 * return the pages, and a patch maps them one page at a time.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface InfiniteQuery<in out Args, in out Page, in out Item, in out E> extends Query<Args, ReadonlyArray<Page>, E> {
    readonly [InfiniteTypeId]: InfiniteQuery.Variance<Page, Item>;
}
/**
 * Helper types for `InfiniteQuery`.
 *
 * @stability experimental
 * @since 0.1.0
 */
export declare namespace InfiniteQuery {
    /**
     * Phantom variance for an infinite query's page and item.
     *
     * @category models
     * @since 0.1.0
     */
    interface Variance<in out Page, in out Item> {
        readonly _Page: Types.Invariant<Page>;
        readonly _Item: Types.Invariant<Item>;
    }
    /**
     * Any infinite query.
     *
     * @category models
     * @since 0.1.0
     */
    type Any = InfiniteQuery<any, any, any, any> | InfiniteQuery<any, any, any, never>;
    /**
     * The page of an infinite query.
     *
     * @category utility types
     * @since 0.1.0
     */
    type Page<R> = R extends InfiniteQuery<infer _Args, infer Page, infer _Item, infer _E> ? Page : never;
    /**
     * The item of an infinite query: what its `items` returns for a page.
     *
     * @category utility types
     * @since 0.1.0
     */
    type Item<R> = R extends InfiniteQuery<infer _Args, infer _Page, infer Item, infer _E> ? Item : never;
}
/**
 * Whether a list holds more pages to load, as a view sees it.
 *
 * **Details**
 *
 * - `End`: the definition's `next` returned `None` for the last page.
 * - `Available`: there is a next page, and nothing is loading it.
 * - `Loading`: a load more is running or waiting its turn, such as behind a
 *   refetch of the held pages or a live patch.
 * - `Failed`: the last load more failed with `error`. The held pages stay.
 *   The next load more, or the next refetch from page 1, clears it, and so
 *   does the last watcher leaving.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type More<E> = {
    readonly _tag: "End";
} | {
    readonly _tag: "Available";
} | {
    readonly _tag: "Loading";
} | {
    readonly _tag: "Failed";
    readonly error: E;
};
/**
 * What an infinite query's `loadMore` resolves with: every page held once the
 * load ended, and whether there is a next one.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface LoadedMore<Page> {
    readonly pages: ReadonlyArray<Page>;
    readonly hasMore: boolean;
}
/**
 * An infinite query class, as returned by `InfiniteService`.
 *
 * **Details**
 *
 * It's a `Context.Service` whose value is the query's fetcher, which takes
 * the arguments and the cursor of the page to load, `None` for the first.
 * The fetcher returns one page; `get` returns the page array. It has the
 * statics of a query, except `set`, and adds `loadMore`, `reset` and `items`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface InfiniteService<in out Self, in out Name extends string, in out Args extends Schema.Top, in out Page extends Schema.Top, in out Item, in out Cursor extends Schema.Top, in out Error extends Schema.Top> extends Context.ServiceClass<Self, Name, (args: Args["Type"], cursor: Option.Option<Cursor["Type"]>) => Effect.Effect<Page["Type"], Error["Type"]>>, InfiniteQuery<Args["Type"], Page["Type"], Item, Error["Type"]> {
    readonly args: Args;
    /**
     * Wraps the supplied page Schema in `Schema.Array`; access the page Schema
     * via `success.value`.
     */
    readonly success: Schema.$Array<Page>;
    /** Defaults to `Schema.Never`. */
    readonly error: Error;
    /** Builds a Layer providing the fetcher. */
    toLayer<LE = never, LR = never>(build: ((args: Args["Type"], cursor: Option.Option<Cursor["Type"]>) => Effect.Effect<Page["Type"], Error["Type"]>) | Effect.Effect<(args: Args["Type"], cursor: Option.Option<Cursor["Type"]>) => Effect.Effect<Page["Type"], Error["Type"]>, LE, LR>): Layer.Layer<Self, LE, Exclude<LR, Scope.Scope>>;
    /**
     * Returns the held pages when they're fresh, and otherwise loads the list
     * again from the first page, as many pages as it holds, joining a load in
     * flight. As for any query, a call waiting on a load that reverts is
     * interrupted.
     */
    get(args: Args["Type"]): Effect.Effect<ReadonlyArray<Page["Type"]>, Error["Type"], Self | Cache>;
    /**
     * Loads the first page when the list is cold. When it holds pages, stale
     * ones included, it only keeps the entry from being collected.
     */
    prefetch(args: Args["Type"]): Effect.Effect<void, never, Self | Cache>;
    /** Marks one list, or every list of the query, stale, as for any query. */
    invalidate(args?: Args["Type"]): Effect.Effect<void, never, Cache>;
    /** Watches a list and emits its page array, as `changes` does for any query. */
    changes(args: Args["Type"]): Stream.Stream<AsyncResult.AsyncResult<ReadonlyArray<Page["Type"]>, Error["Type"]>, never, Self | Cache>;
    /** Reads a list's page array without loading anything. */
    peek(args: Args["Type"]): Effect.Effect<AsyncResult.AsyncResult<ReadonlyArray<Page["Type"]>, Error["Type"]>, never, Cache>;
    /**
     * Loads the page after the held ones, and resolves with every page held
     * and whether there is a next one.
     *
     * **Details**
     *
     * It appends from the last held page, whatever the list's age. When a
     * refetch from the first page is running or waiting, it makes that refetch
     * load one page more instead. Under a live patch it waits for the patch's
     * run to exit. It fails with the error of the page it waited for, and does
     * nothing when the list has ended.
     */
    loadMore(args: Args["Type"]): Effect.Effect<LoadedMore<Page["Type"]>, Error["Type"], Self | Cache>;
    /**
     * Drops every held page after the first, then invalidates the list, so it
     * loads again from the first page with only that page held.
     */
    reset(args: Args["Type"]): Effect.Effect<void, never, Cache>;
    /**
     * The items of a page array, in order, with a later item whose `key` was
     * already seen left out.
     */
    items(pages: ReadonlyArray<Page["Type"]>): ReadonlyArray<Item>;
    /** One list, as an invalidation target. */
    entry(args: Args["Type"]): EntryTarget<InfiniteQuery<Args["Type"], Page["Type"], Item, Error["Type"]>>;
    /**
     * An optimistic patch of one list, applied to each held page. It can't
     * change the page count, and implies invalidation of the list.
     */
    patch(args: Args["Type"], f: (page: Page["Type"], index: number) => Page["Type"]): Patch<InfiniteQuery<Args["Type"], Page["Type"], Item, Error["Type"]>>;
    /**
     * An optimistic patch of every list of the query that holds pages when the
     * run is issued, applied to each page. It implies invalidation of the whole
     * query.
     */
    patchAll(f: (page: Page["Type"], args: Args["Type"], index: number) => Page["Type"]): Patch<InfiniteQuery<Args["Type"], Page["Type"], Item, Error["Type"]>>;
}
/**
 * Defines an infinite query: a query that holds every page of an accumulating list
 * in one entry, and loads more of them on request.
 *
 * **When to use**
 *
 * Use when a new page appends to what the screen shows, such as an infinite
 * feed or a "load more" button, on a cursor API or an offset one. When a new
 * page replaces the old one, use an ordinary query with the page in its args,
 * even on a cursor API: `h.queries` keeps the old page until the new one loads.
 *
 * **Details**
 *
 * - `page` is the Schema of one page. The entry's value is the page array.
 * - `items` lists a page's items and `key` identifies each item. Both are
 *   required. Items are deduplicated by `key`, keeping the first occurrence,
 *   including when an offset API shifts items between pages.
 * - `cursor` is the Schema of a cursor, and `next` derives the cursor of
 *   the page after `lastPage` from the server's pages, `None` when the
 *   list has ended. It must be pure. The cursor is never stored.
 * - Attach the fetcher with `toLayer`; it takes `(args, cursor)`, with `None`
 *   for the first page.
 * - The other options are a query's. `staleTime` counts from the end of the
 *   last load that started at the first page: loading more changes no
 *   timestamp.
 *
 * One entry holds every page of one list, and one load runs per list. A
 * refetch loads the pages again from the first one, in sequence, as many as
 * the list holds, and swaps them in at the end; a list that got shorter ends
 * early. An invalidation, a patch and the close of the build that loads
 * restart it from the first page, keeping the pages to reach. A visibility,
 * connectivity or interval refetch that arrives while a page is being
 * appended runs once that page is in.
 *
 * A failed load more keeps the held pages and sets an error that a view
 * reads as `More`'s `Failed`. A refetch that fails on a page the list
 * holds is a Failure with the held pages as its previous Success; one that
 * fails on the page past them swaps the pages it loaded in, and sets that
 * error. Nothing retries.
 *
 * **Gotchas**
 *
 * - Write `items` before `key`. TypeScript infers the item type from the
 *   first of the two it reads, so with `key` first an item is `unknown`.
 * - A refetch of a list of 30 pages is 30 requests, one after the other.
 * - Every infinite query with the same arguments shares its page count, which
 *   only goes up until `reset` or the entry is collected.
 * - The server renders the first page only, so the page size is the one
 *   lever on how much of a list a server render shows.
 * - Every page a list field holds is saved in `history.state` on each
 *   navigation. `$.reset` drops the pages after the first, and is the way
 *   to keep that small.
 * - For replacement pagination with an ordinary query, reset the cursor when
 *   a filter changes, or the new filter opens at the old cursor.
 *
 * **Example** (A list of messages)
 *
 * ```ts import.meta.vitest
 * import { Effect, Layer, Option, Schema } from "effect"
 * import { Query } from "@effect/ui"
 *
 * const Page = Schema.Struct({
 *   messages: Schema.Array(Schema.Struct({ id: Schema.String, text: Schema.String })),
 *   next: Schema.NullOr(Schema.Number)
 * })
 *
 * class ListMessages extends Query.InfiniteService<ListMessages>()("chat/ListMessages", {
 *   args: { room: Schema.String },
 *   page: Page,
 *   items: (page) => page.messages,
 *   key: (message) => message.id,
 *   error: Schema.Never,
 *   cursor: Schema.Number,
 *   next: (lastPage) => Option.fromNullishOr(lastPage.next),
 *   staleTime: "30 seconds"
 * }) {
 *   static readonly layer = this.toLayer(({ room }, cursor) => {
 *     const from = Option.getOrElse(cursor, () => 0)
 *     return Effect.succeed({
 *       messages: [{ id: `${room}-${from}`, text: `message ${from}` }],
 *       next: from < 2 ? from + 1 : null
 *     })
 *   })
 * }
 *
 * const program = Effect.gen(function*() {
 *   yield* ListMessages.get({ room: "a" })
 *   const { pages, hasMore } = yield* ListMessages.loadMore({ room: "a" })
 *   return [ListMessages.items(pages).map((message) => message.text), hasMore]
 * }).pipe(Effect.provide(Layer.merge(ListMessages.layer, Query.layer())))
 *
 * await Effect.runPromise(program) // => [["message 0", "message 1"], true]
 * ```
 *
 * @stability experimental
 * @category constructors
 * @since 0.1.0
 */
export declare const InfiniteService: <Self>() => <const Name extends string, const Args extends Service.NoServices | {
    readonly [x: string]: Service.NoServices;
} = {}, PageSchema extends Service.NoServices = never, Item = unknown, CursorSchema extends Service.NoServices = never, Error extends Service.NoServices = Schema.Never>(name: Name, options: NoInfer<Given<"args", Args, {}> & Given<"error", Error, Schema.Never>> & {
    readonly args?: Args | undefined;
    readonly page: PageSchema;
    readonly items: (page: PageSchema["Type"]) => ReadonlyArray<Item>;
    readonly key: (item: NoInfer<Item>) => string;
    readonly error?: Error | undefined;
    readonly cursor: CursorSchema;
    readonly next: (lastPage: PageSchema["Type"], allPages: readonly [PageSchema["Type"], ...Array<PageSchema["Type"]>]) => Option.Option<CursorSchema["Type"]>;
    readonly staleTime: Duration.Input;
    readonly idleTimeToLive?: Duration.Input | undefined;
    readonly refetchInterval?: RefetchInterval<Service.ArgsSchema<Args>["Type"], ReadonlyArray<PageSchema["Type"]>, Error["Type"]> | undefined;
    readonly tags?: ReadonlyArray<Tag> | undefined;
    readonly persist?: boolean | undefined;
    readonly reactivityKeys?: ((args: Service.ArgsSchema<Args>["Type"]) => Reactivity.KeysInput) | undefined;
}) => InfiniteService<Self, Name, Service.ArgsSchema<Args>, PageSchema, Item, CursorSchema, Error>;
/**
 * A stream query class, as returned by `StreamService`.
 *
 * **Details**
 *
 * It's a `Context.Service` whose value is the query's stream function. It
 * has the statics of a query except `set`, since the stream is the entry's
 * only writer.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface StreamService<in out Self, in out Name extends string, in out Args extends Schema.Top, in out Success extends Schema.Top, in out Error extends Schema.Top> extends Context.ServiceClass<Self, Name, (args: Args["Type"]) => Stream.Stream<Success["Type"], Error["Type"]>>, Query<Args["Type"], Success["Type"], Error["Type"]> {
    /**
     * Preserves a supplied Schema; wraps a fields record in `Schema.Struct`.
     * Defaults to an empty struct.
     */
    readonly args: Args;
    readonly success: Success;
    /** Defaults to `Schema.Never`. */
    readonly error: Error;
    /**
     * Builds a Layer providing the stream function. Streams are interrupted
     * when the Layer's Scope closes.
     */
    toLayer<LE = never, LR = never>(build: ((args: Args["Type"]) => Stream.Stream<Success["Type"], Error["Type"]>) | Effect.Effect<(args: Args["Type"]) => Stream.Stream<Success["Type"], Error["Type"]>, LE, LR>): Layer.Layer<Self, LE, Exclude<LR, Scope.Scope>>;
    /**
     * Returns the latest element while the stream is open. Otherwise opens it,
     * or joins the one opening, and returns its first element.
     */
    get(args: Args["Type"]): Effect.Effect<Success["Type"], Error["Type"], Self | Cache>;
    /** Opens the stream unless it's open, and returns nothing. */
    prefetch(args: Args["Type"]): Effect.Effect<void, never, Self | Cache>;
    /**
     * Closes the stream of one entry, or of every entry of the query when
     * called without arguments. A watched entry opens a new one at once.
     */
    invalidate(args?: Args["Type"]): Effect.Effect<void, never, Cache>;
    /**
     * Watches an entry: opens its stream unless it's open, then emits its
     * changes, as `changes` does for any query.
     */
    changes(args: Args["Type"]): Stream.Stream<AsyncResult.AsyncResult<Success["Type"], Error["Type"]>, never, Self | Cache>;
    /** Reads an entry's state without opening its stream. */
    peek(args: Args["Type"]): Effect.Effect<AsyncResult.AsyncResult<Success["Type"], Error["Type"]>, never, Cache>;
    /** One entry, as an invalidation target. */
    entry(args: Args["Type"]): EntryTarget<Query<Args["Type"], Success["Type"], Error["Type"]>>;
    /**
     * An optimistic patch of one entry, applied over each element while the
     * run that declares it is queued or running. It implies invalidation of
     * the entry.
     */
    patch(args: Args["Type"], f: (value: Success["Type"]) => Success["Type"]): Patch<Query<Args["Type"], Success["Type"], Error["Type"]>>;
    /** An optimistic patch of every entry of the query that holds a Success. */
    patchAll(f: (value: Success["Type"], args: Args["Type"]) => Success["Type"]): Patch<Query<Args["Type"], Success["Type"], Error["Type"]>>;
}
/**
 * Defines a stream query: a query whose entry follows a Stream, such as a
 * sync engine's subscription. Attach the stream function with `toLayer`.
 *
 * **When to use**
 *
 * Use when the server pushes changes to the data: every watcher of the same
 * query with the same arguments shares one entry and one open stream.
 *
 * **Details**
 *
 * - The options are a query's, without `staleTime` and `refetchInterval`.
 * - The stream opens where a fetch would start: on the first watcher, `get`
 *   or `prefetch` of an entry with no open stream. The entry is `Initial`,
 *   or its last value, with `waiting` until the first element, which
 *   settles it as a fetch result does. Each later element is stored, or a
 *   chunk's last.
 * - Watchers see changes, as for any query: an element equal to the stored
 *   value is stored but not emitted.
 * - An entry is fresh while its stream is open, and stale otherwise.
 * - The stream stays open while the entry exists: it closes when the entry
 *   is collected, `idleTimeToLive` after it was last watched or asked for.
 * - `invalidate` closes the stream, waits for its cleanup, and a watched
 *   entry opens a new one.
 * - `reactivityKeys` has the same effect as calling `invalidate(args)` when a
 *   matching key is published. Use it for changes the stream can't observe
 *   (such as a session or filter change); to rerun a read on publication
 *   instead, return `reactivity.stream(keys, read)` without declaring
 *   `reactivityKeys`.
 * - A typed failure is stored over the last value and closes the stream.
 *   Completion keeps the last value. Either way nothing reopens the stream
 *   until the entry is asked for again.
 * - A stream that ends before its first element is a defect.
 * - A server render stores the first element and closes the stream. The
 *   client opens it once the fetch-free window closes.
 *
 * **Gotchas**
 *
 * - Under the default `idleTimeToLive` of 5 minutes, a subscription stays
 *   open 5 minutes after its last watcher leaves.
 * - When a run with an optimistic patch succeeds, the stream reopens and its
 *   first element drops the held patch, even if it predates the write. To
 *   avoid that, have the command record the version it wrote for each key,
 *   and filter out older elements in the stream function: the entry stays
 *   `waiting` with the patch until an element passes. If the source resets
 *   its versions, clear the key's version before the new sequence's first
 *   element, or clear it and `invalidate` the entry, as a filtered element
 *   isn't replayed.
 * - An element that already holds the change can arrive while the patch is
 *   live, so write idempotent patches, such as setting a title rather than
 *   adding to a count.
 * - `Stream.fromEffect` completes after one element, so the entry goes
 *   stale at once. In a test that wants a live entry, follow it with
 *   `Stream.never`.
 *
 * **Example** (A note that follows its edits)
 *
 * ```ts import.meta.vitest
 * import { Effect, Layer, Queue, Schema, Stream } from "effect"
 * import { Query } from "@effect/ui"
 *
 * const Note = Schema.Struct({ id: Schema.String, title: Schema.String })
 *
 * const program = Effect.gen(function*() {
 *   const edits = yield* Queue.unbounded<typeof Note.Type>()
 *
 *   class GetNote extends Query.StreamService<GetNote>()("notes/GetNote", {
 *     args: { id: Schema.String },
 *     success: Note
 *   }) {}
 *
 *   const layer = Layer.merge(
 *     GetNote.toLayer(() => Stream.fromQueue(edits)),
 *     Query.layer()
 *   )
 *
 *   return yield* Effect.gen(function*() {
 *     yield* Queue.offer(edits, { id: "1", title: "Draft" })
 *     const first = yield* GetNote.get({ id: "1" })
 *     yield* Queue.offer(edits, { id: "1", title: "Final" })
 *     yield* Effect.yieldNow
 *     // The stream is still open, so this is served from the cache.
 *     const latest = yield* GetNote.get({ id: "1" })
 *     return [first.title, latest.title]
 *   }).pipe(Effect.provide(layer))
 * })
 *
 * await Effect.runPromise(program) // => ["Draft", "Final"]
 * ```
 *
 * @stability experimental
 * @category constructors
 * @since 0.1.0
 */
export declare const StreamService: <Self>() => <const Name extends string, const Args extends Service.NoServices | {
    readonly [x: string]: Service.NoServices;
} = {}, Success extends Service.NoServices = never, Error extends Service.NoServices = Schema.Never>(name: Name, options: NoInfer<Given<"args", Args, {}> & Given<"error", Error, Schema.Never>> & {
    readonly args?: Args | undefined;
    readonly success: Success;
    readonly error?: Error | undefined;
    readonly idleTimeToLive?: Duration.Input | undefined;
    readonly tags?: ReadonlyArray<Tag> | undefined;
    readonly reactivityKeys?: ((args: Service.ArgsSchema<Args>["Type"]) => Reactivity.KeysInput) | undefined;
    readonly staleTime?: never;
    readonly refetchInterval?: never;
    readonly persist?: never;
}) => StreamService<Self, Name, Service.ArgsSchema<Args>, Success, Error>;
/**
 * A declared invalidation tag. A tag is a plain name, so two
 * `Query.Tag("users")` calls are one tag.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface Tag {
    readonly _tag: "Tag";
    readonly name: string;
}
/**
 * Declares an invalidation tag, to list in a query's `tags`.
 *
 * **When to use**
 *
 * Use to invalidate several queries together, such as everything that shows a
 * user, without naming each query where the invalidation happens.
 *
 * @stability experimental
 * @category constructors
 * @since 0.1.0
 */
export declare const Tag: (name: string) => Tag;
/**
 * One entry of a query, as an invalidation target. Built by a query's `entry`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface EntryTarget<R extends Query.Any = Query.Any> {
    readonly _tag: "Entry";
    readonly query: R;
    readonly args: Query.Args<R>;
}
/**
 * What a run invalidates: a whole query, one entry or a tag.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type Target = Query.Any | EntryTarget | Tag;
/**
 * An optimistic patch, built by a query's `patch` or `patchAll`. It is a
 * pure function from a server value to the value to show.
 *
 * **Details**
 *
 * A patch is live while its run is queued or running: nothing fetches the
 * entry, and its watchers see the patched value. After the run succeeds the
 * patch is held until the entry settles or a write is stored. A failure, an
 * interrupt or a defect drops it at once.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type Patch<R extends Query.Any = Query.Any> = {
    readonly _tag: "Patch";
    readonly query: R;
    readonly args: Query.Args<R>;
    readonly patch: (value: Query.Success<R>) => Query.Success<R>;
} | {
    readonly _tag: "PatchAll";
    readonly query: R;
    readonly patch: (value: Query.Success<R>, args: Query.Args<R>) => Query.Success<R>;
};
/**
 * A write of a run's result into one entry, built by a query's `set`. A
 * Command's `writes` is the only place one is used.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface Write<R extends Query.Any = Query.Any> {
    readonly _tag: "Set";
    readonly query: R;
    readonly args: Query.Args<R>;
    readonly value: Query.Success<R>;
}
/**
 * Applies, in order, every patch that targets the entry of `read` at `args`
 * to `value`, and leaves the others out.
 *
 * **When to use**
 *
 * Use to test a Command's `optimistic` patches without a cache. It is the
 * function the cache itself calls.
 *
 * **Example** (Testing a patch)
 *
 * ```ts import.meta.vitest
 * import { Schema } from "effect"
 * import { Query } from "@effect/ui"
 *
 * class GetCount extends Query.Service<GetCount>()("counts/GetCount", {
 *   args: { id: Schema.String },
 *   success: Schema.Number,
 *   error: Schema.Never,
 *   staleTime: "1 minute"
 * }) {}
 *
 * const patches = [GetCount.patch({ id: "a" }, (n) => n + 1)]
 * Query.applyPatches(patches, GetCount, { id: "a" }, 1) // => 2
 * Query.applyPatches(patches, GetCount, { id: "b" }, 1) // => 1
 * ```
 *
 * @stability experimental
 * @category utils
 * @since 0.1.0
 */
export declare const applyPatches: <R extends Query.Any>(patches: ReadonlyArray<Patch>, query: R, args: Query.Args<R>, value: Query.Success<R>) => Query.Success<R>;
/**
 * Whether a run with these `invalidates` and `optimistic` declarations
 * invalidates the entry of `read` at `args`: a declared target hits it, or
 * a patch targets it.
 *
 * **When to use**
 *
 * Use to test a Command's declarations without a cache, using the same
 * predicate as the cache and `get` inside a run.
 *
 * **Details**
 *
 * A write stored fresh is left out of its run's invalidation. This predicate
 * doesn't know about writes: it answers before they are subtracted.
 *
 * **Example** (Testing a Command's targets)
 *
 * ```ts import.meta.vitest
 * import { Schema } from "effect"
 * import { Query } from "@effect/ui"
 *
 * const Users = Query.Tag("users")
 *
 * class GetUser extends Query.Service<GetUser>()("users/GetUser", {
 *   args: { id: Schema.String },
 *   success: Schema.String,
 *   error: Schema.Never,
 *   staleTime: "1 minute",
 *   tags: [Users]
 * }) {}
 *
 * Query.invalidatesEntry({ invalidates: [Users] }, GetUser, { id: "1" }) // => true
 * Query.invalidatesEntry({ invalidates: [GetUser.entry({ id: "1" })] }, GetUser, { id: "2" }) // => false
 * ```
 *
 * @stability experimental
 * @category utils
 * @since 0.1.0
 */
export declare const invalidatesEntry: <R extends Query.Any>(run: {
    readonly invalidates: ReadonlyArray<Target>;
    readonly optimistic?: ReadonlyArray<Patch> | undefined;
}, query: R, args: Query.Args<R>) => boolean;
/**
 * What started a fetch. Every fetch records exactly one, and the fetcher
 * never sees it.
 *
 * **Details**
 *
 * - `watch`: an entry's watcher count went from zero to one over a cold or
 *   stale entry. A watcher that joins others never refetches.
 * - `get` and `prefetch`: the call found a cold or stale entry with no
 *   fetch in flight. A `get` that calls the fetcher for its callers alone,
 *   storing nothing, records `get` too.
 * - `visibility` and `connectivity`: the host signal went from false to
 *   true, and a watched entry was stale or its interval had elapsed.
 * - `interval`: a watched entry's `refetchInterval` fired.
 * - `invalidation`: an invalidation hit a watched entry.
 * - `loadMore`: an infinite query's `loadMore`.
 * - `reset`: an infinite query's `reset` hit a watched list.
 *
 * It is also the `trigger` attribute of the fetch's span.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type Trigger = "watch" | "get" | "prefetch" | "visibility" | "connectivity" | "interval" | "invalidation" | "loadMore" | "reset";
/**
 * A boolean a host reports, with a synchronous getter and a listener. It is
 * state, not a pulse: the cache reads the level as well as its edges.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface Signal {
    /** The current value. */
    readonly get: () => boolean;
    /** Calls `listener` with the new value on every change. Returns the unsubscribe. */
    readonly subscribe: (listener: (value: boolean) => void) => () => void;
}
/**
 * Whether the host is visible, such as a browser tab in the foreground.
 * Defaults to always true, so servers and CLIs provide nothing.
 *
 * **Details**
 *
 * When it goes from false to true, and `Connectivity` is true as well, the
 * cache refetches every watched entry that is stale or whose interval elapsed
 * meanwhile. While it's false, intervals don't fire. The cache reads it once,
 * when it's built.
 *
 * @stability experimental
 * @category references
 * @since 0.1.0
 */
export declare const Visibility: Context.Reference<Signal>;
/**
 * Whether the host is online. Defaults to always true, so servers and CLIs
 * provide nothing.
 *
 * **Details**
 *
 * When it goes from false to true, and `Visibility` is true as well, the cache
 * refetches every watched entry that is stale or whose interval elapsed
 * meanwhile. While it's false, intervals don't fire. Being offline never
 * blocks a fetch: the fetcher fails, and the reconnect refetches. The cache
 * reads it once, when it's built.
 *
 * @stability experimental
 * @category references
 * @since 0.1.0
 */
export declare const Connectivity: Context.Reference<Signal>;
declare const DuplicateName_base: new <A extends Record<string, any> = {}>(args: Types.VoidIfEmpty<{ readonly [P in keyof A as P extends "_tag" ? never : P]: A[P]; }>) => Readonly<A> & {
    readonly _tag: "DuplicateName";
} & import("effect/Pipeable").Pipeable;
/**
 * A second query was defined under a name already in the cache. The first
 * definition wins: it pins the Schemas, the stale and idle times, the interval
 * and the tags.
 *
 * @stability experimental
 * @category problems
 * @since 0.1.0
 */
export declare class DuplicateName extends DuplicateName_base<{
    readonly message: string;
    readonly query: string;
}> {
}
declare const IntervalThrew_base: new <A extends Record<string, any> = {}>(args: Types.VoidIfEmpty<{ readonly [P in keyof A as P extends "_tag" ? never : P]: A[P]; }>) => Readonly<A> & {
    readonly _tag: "IntervalThrew";
} & import("effect/Pipeable").Pipeable;
/**
 * A function-form `refetchInterval` threw. The entry has no interval until
 * its next settle. `error` is what was thrown.
 *
 * @stability experimental
 * @category problems
 * @since 0.1.0
 */
export declare class IntervalThrew extends IntervalThrew_base<{
    readonly message: string;
    readonly query: string;
    readonly logKey: string;
    readonly error: unknown;
}> {
}
declare const IntervalInvalid_base: new <A extends Record<string, any> = {}>(args: Types.VoidIfEmpty<{ readonly [P in keyof A as P extends "_tag" ? never : P]: A[P]; }>) => Readonly<A> & {
    readonly _tag: "IntervalInvalid";
} & import("effect/Pipeable").Pipeable;
/**
 * A function-form `refetchInterval` returned zero, a negative, or a bare
 * number under 1000. The entry has no interval until its next settle.
 *
 * @stability experimental
 * @category problems
 * @since 0.1.0
 */
export declare class IntervalInvalid extends IntervalInvalid_base<{
    readonly message: string;
    readonly query: string;
    readonly logKey: string;
}> {
}
declare const FetchRestarted_base: new <A extends Record<string, any> = {}>(args: Types.VoidIfEmpty<{ readonly [P in keyof A as P extends "_tag" ? never : P]: A[P]; }>) => Readonly<A> & {
    readonly _tag: "FetchRestarted";
} & import("effect/Pipeable").Pipeable;
/**
 * One entry's fetch was restarted 10 times in a row with no settle between.
 * Nothing changes; it's reported once per streak.
 *
 * @stability experimental
 * @category problems
 * @since 0.1.0
 */
export declare class FetchRestarted extends FetchRestarted_base<{
    readonly message: string;
    readonly query: string;
    readonly logKey: string;
}> {
}
declare const PageRepeated_base: new <A extends Record<string, any> = {}>(args: Types.VoidIfEmpty<{ readonly [P in keyof A as P extends "_tag" ? never : P]: A[P]; }>) => Readonly<A> & {
    readonly _tag: "PageRepeated";
} & import("effect/Pipeable").Pipeable;
/**
 * A list's walk got a page again: `next` returned a cursor that encodes
 * equal to one the walk already used. Nothing changes; it's reported once per
 * walk.
 *
 * @stability experimental
 * @category problems
 * @since 0.1.0
 */
export declare class PageRepeated extends PageRepeated_base<{
    readonly message: string;
    readonly query: string;
    readonly logKey: string;
}> {
}
declare const DuplicateKeyInPage_base: new <A extends Record<string, any> = {}>(args: Types.VoidIfEmpty<{ readonly [P in keyof A as P extends "_tag" ? never : P]: A[P]; }>) => Readonly<A> & {
    readonly _tag: "DuplicateKeyInPage";
} & import("effect/Pipeable").Pipeable;
/**
 * A page of a list holds two items with one `key`. The first survives in
 * `items`. A duplicate across two pages is left out without a report.
 *
 * @stability experimental
 * @category problems
 * @since 0.1.0
 */
export declare class DuplicateKeyInPage extends DuplicateKeyInPage_base<{
    readonly message: string;
    readonly query: string;
    readonly logKey: string;
}> {
}
declare const PatchInvalid_base: new <A extends Record<string, any> = {}>(args: Types.VoidIfEmpty<{ readonly [P in keyof A as P extends "_tag" ? never : P]: A[P]; }>) => Readonly<A> & {
    readonly _tag: "PatchInvalid";
} & import("effect/Pipeable").Pipeable;
/**
 * A patch made a value the query's `success` Schema rejects, the first time it
 * was applied. The value is used as is.
 *
 * @stability experimental
 * @category problems
 * @since 0.1.0
 */
export declare class PatchInvalid extends PatchInvalid_base<{
    readonly message: string;
    readonly query: string;
    readonly logKey: string;
    readonly command: string;
}> {
}
declare const PatchMutated_base: new <A extends Record<string, any> = {}>(args: Types.VoidIfEmpty<{ readonly [P in keyof A as P extends "_tag" ? never : P]: A[P]; }>) => Readonly<A> & {
    readonly _tag: "PatchMutated";
} & import("effect/Pipeable").Pipeable;
/**
 * A patch changed the server value it was given, the first time it was
 * applied. A patch must return a new value.
 *
 * **Details**
 *
 * The cache encodes the server value with the query's `success` Schema before
 * a run's patches are first applied and after, and compares snapshots of the
 * two encodings with `Equal.equals`. The check sees everything the Schema
 * encodes. Where the Schema passes a value through as it is, as `Schema.Any`
 * does, it sees the value's own data properties, and not:
 *
 * - inside a value that implements `Equal`;
 * - state that only a getter reaches, such as a private field or a
 *   `WeakMap`.
 *
 * The check runs no getter and no `Equal` or `Hash` method of the value,
 * and finds an `Equal` value by the presence of its key. A patch that reads
 * a getter which memoizes into the value's own data is reported, since the
 * stored value changed. A `Proxy` has its `getPrototypeOf`, `has`,
 * `ownKeys` and `getOwnPropertyDescriptor` traps called, never `get` or
 * `set`, and one whose traps answer differently each time can be reported on
 * a patch that changed nothing. If a mutation goes unreported,
 * give the query a `success` Schema that encodes the value. A value the Schema
 * can't encode is not checked.
 *
 * @stability experimental
 * @category problems
 * @since 0.1.0
 */
export declare class PatchMutated extends PatchMutated_base<{
    readonly message: string;
    readonly query: string;
    readonly logKey: string;
    readonly command: string;
}> {
}
declare const UncoveredWrite_base: new <A extends Record<string, any> = {}>(args: Types.VoidIfEmpty<{ readonly [P in keyof A as P extends "_tag" ? never : P]: A[P]; }>) => Readonly<A> & {
    readonly _tag: "UncoveredWrite";
} & import("effect/Pipeable").Pipeable;
/**
 * A run wrote an entry that existed when it started and that neither its
 * `invalidates` nor a patch covers. The write applies.
 *
 * @stability experimental
 * @category problems
 * @since 0.1.0
 */
export declare class UncoveredWrite extends UncoveredWrite_base<{
    readonly message: string;
    readonly query: string;
    readonly logKey: string;
    readonly command: string;
}> {
}
declare const InvalidateIgnored_base: new <A extends Record<string, any> = {}>(args: Types.VoidIfEmpty<{ readonly [P in keyof A as P extends "_tag" ? never : P]: A[P]; }>) => Readonly<A> & {
    readonly _tag: "InvalidateIgnored";
} & import("effect/Pipeable").Pipeable;
/**
 * A query's own `invalidate` was called on a per-request server cache, where
 * an entry settles once. Nothing changes.
 *
 * @stability experimental
 * @category problems
 * @since 0.1.0
 */
export declare class InvalidateIgnored extends InvalidateIgnored_base<{
    readonly message: string;
    readonly query: string | undefined;
}> {
}
declare const EncodeFailed_base: new <A extends Record<string, any> = {}>(args: Types.VoidIfEmpty<{ readonly [P in keyof A as P extends "_tag" ? never : P]: A[P]; }>) => Readonly<A> & {
    readonly _tag: "EncodeFailed";
} & import("effect/Pipeable").Pipeable;
/**
 * An entry failed to encode when the server cache was serialised. It is left
 * out, and the client fetches it.
 *
 * @stability experimental
 * @category problems
 * @since 0.1.0
 */
export declare class EncodeFailed extends EncodeFailed_base<{
    readonly message: string;
    readonly query: string;
    readonly logKey: string;
}> {
}
declare const HydrationMalformed_base: new <A extends Record<string, any> = {}>(args: Types.VoidIfEmpty<{ readonly [P in keyof A as P extends "_tag" ? never : P]: A[P]; }>) => Readonly<A> & {
    readonly _tag: "HydrationMalformed";
} & import("effect/Pipeable").Pipeable;
/**
 * The serialised cache the client hydrates from isn't the expected shape. It
 * is ignored whole.
 *
 * @stability experimental
 * @category problems
 * @since 0.1.0
 */
export declare class HydrationMalformed extends HydrationMalformed_base<{
    readonly message: string;
}> {
}
declare const HydrationDecodeFailed_base: new <A extends Record<string, any> = {}>(args: Types.VoidIfEmpty<{ readonly [P in keyof A as P extends "_tag" ? never : P]: A[P]; }>) => Readonly<A> & {
    readonly _tag: "HydrationDecodeFailed";
} & import("effect/Pipeable").Pipeable;
/**
 * A hydrated entry's arguments or value failed to decode when its query
 * registered. The entry is cold. `logKey` is there only when the arguments
 * decoded.
 *
 * @stability experimental
 * @category problems
 * @since 0.1.0
 */
export declare class HydrationDecodeFailed extends HydrationDecodeFailed_base<{
    readonly message: string;
    readonly query: string;
    readonly part: "value" | "args";
    /** Only when `part` is `"value"`: decoded args are what a log key is built from. */
    readonly logKey: string | undefined;
}> {
}
declare const ReactivityMissing_base: new <A extends Record<string, any> = {}>(args: Types.VoidIfEmpty<{ readonly [P in keyof A as P extends "_tag" ? never : P]: A[P]; }>) => Readonly<A> & {
    readonly _tag: "ReactivityMissing";
} & import("effect/Pipeable").Pipeable;
/**
 * A query declared `reactivityKeys` in a cache built without
 * `Reactivity.Reactivity`. Reported once per query; nothing registers.
 *
 * @stability experimental
 * @category problems
 * @since 0.1.0
 */
export declare class ReactivityMissing extends ReactivityMissing_base<{
    readonly message: string;
    readonly query: string;
}> {
}
/**
 * Diagnostic problems reported by the cache without changing its behavior.
 *
 * **Details**
 *
 * A problem names its query and the entry's log key, which is the entry's key
 * built with every `Schema.Redacted` argument redacted. It never carries a
 * value or the key itself.
 *
 * @stability experimental
 * @category problems
 * @since 0.1.0
 */
export type Problem = DuplicateName | IntervalThrew | IntervalInvalid | FetchRestarted | PageRepeated | DuplicateKeyInPage | PatchInvalid | PatchMutated | UncoveredWrite | InvalidateIgnored | EncodeFailed | HydrationMalformed | HydrationDecodeFailed | ReactivityMissing;
/**
 * Helper types for `Problem`.
 *
 * @stability experimental
 * @since 0.1.0
 */
export declare namespace Problem {
    /**
     * What the `Problems` sink takes: any tagged problem with a message. It is
     * open, since modules built on the cache report their own.
     *
     * @category models
     * @since 0.1.0
     */
    interface Any {
        readonly _tag: string;
        readonly message: string;
    }
}
/**
 * Where the cache reports problems: a synchronous function, called with each
 * one. The default is `console.warn(problem.message)`.
 *
 * **When to use**
 *
 * Use to send problems somewhere else, such as a Logger, by providing a
 * function that forks `Effect.logWarning`.
 *
 * **Details**
 *
 * Every check runs in every build. The cache reads the sink once, when it's
 * built, and swallows anything the sink throws.
 *
 * @stability experimental
 * @category references
 * @since 0.1.0
 */
export declare const Problems: Context.Reference<(problem: Problem.Any) => void>;
declare const Cache_base: Context.ServiceClass<Cache, "@effect/ui/Query/Cache", {
    readonly "~@effect/ui/Query/Cache": "~@effect/ui/Query/Cache";
}>;
/**
 * The cache service used by queries.
 *
 * @stability experimental
 * @category services
 * @since 0.1.0
 */
export declare class Cache extends Cache_base {
}
/**
 * Layer that provides a cache for plain Effect code.
 *
 * **Details**
 *
 * `idleTimeToLive` is how long an entry stays once nothing watches it, 5
 * minutes by default; a query can override it. The cache takes `Visibility`,
 * `Connectivity`, `Problems`, `Clock`, and optional `Reactivity.Reactivity`
 * from where the Layer is built, and is disposed with the Layer's Scope:
 * fetches in flight are interrupted, and the close waits for their cleanup.
 *
 * **Gotchas**
 *
 * Throws on a negative `idleTimeToLive`.
 *
 * @stability experimental
 * @category layers
 * @since 0.1.0
 */
export declare const layer: (options?: {
    readonly idleTimeToLive?: Duration.Input | undefined;
}) => Layer.Layer<Cache>;
export {};
//# sourceMappingURL=Query.d.ts.map
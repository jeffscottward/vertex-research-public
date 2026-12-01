import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as Command from "./Command.ts";
/**
 * Marks a route definition.
 *
 * @stability experimental
 * @category type IDs
 * @since 0.1.0
 */
export declare const TypeId: "~@effect/ui/Route";
/**
 * The names of a template's `:name` params.
 *
 * @stability experimental
 * @category utility types
 * @since 0.1.0
 */
export type PathParams<Path extends string> = Path extends `${string}:${infer Rest}` ? Rest extends `${infer Name}/${infer Tail}` ? Name | PathParams<`/${Tail}`> : Rest : never;
/**
 * A route definition: a path template and the Schemas of its params and
 * search.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface Route<out Path extends string, out Params extends Schema.Struct.Fields, out Search extends Schema.Struct.Fields> {
    readonly [TypeId]: typeof TypeId;
    readonly path: Path;
    readonly params: Params;
    readonly search: Search;
}
/**
 * Any route definition.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type Any = Route<string, Schema.Struct.Fields, Schema.Struct.Fields>;
/**
 * The `params` fields of a route value: the declared ones, plus `"*"` for a
 * template ending in `*`.
 *
 * @stability experimental
 * @category utility types
 * @since 0.1.0
 */
export type ParamFields<R> = R extends Route<infer Path, infer Params, infer _Search> ? Path extends `${string}*` ? Params & {
    readonly "*": Schema.String;
} : Params : never;
/**
 * The `search` fields of a route value.
 *
 * @stability experimental
 * @category utility types
 * @since 0.1.0
 */
export type SearchFields<R> = R extends Route<infer _Path, infer _Params, infer Search> ? Search : never;
/**
 * A field as a route value holds it: a field with a decoding default, such
 * as `Schema.withDecodingDefaultKey`, also gets that default in `make`.
 *
 * @stability experimental
 * @category utility types
 * @since 0.1.0
 */
export type MakeField<S extends Schema.Constraint> = S extends {
    readonly "~type.optionality": "required";
    readonly "~encoded.optionality": "optional";
    readonly "~type.constructor.default": "no-default";
} ? Schema.withConstructorDefault<S & Schema.WithoutConstructorDefault> : S;
/**
 * A params or search Struct, each field as `MakeField` gives it, which `make`
 * fills in, defaults included, when no field needs a value.
 *
 * @stability experimental
 * @category utility types
 * @since 0.1.0
 */
export type FieldsSchema<Fields extends Schema.Struct.Fields> = {} extends Schema.Struct<{
    readonly [K in keyof Fields]: MakeField<Fields[K]>;
}>["~type.make.in"] ? Schema.withConstructorDefault<Schema.Struct<{
    readonly [K in keyof Fields]: MakeField<Fields[K]>;
}>> : Schema.Struct<{
    readonly [K in keyof Fields]: MakeField<Fields[K]>;
}>;
/**
 * A redirect: a template whose raw params and search map to a route value.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface Redirect {
    readonly _tag: "Redirect";
    readonly path: string;
    readonly to: (params: Readonly<Record<string, string>>, search: Readonly<Record<string, string | ReadonlyArray<string>>>) => {
        readonly _tag: string;
    };
}
/**
 * What `resolve` returns: the route a URL resolves to, whether a redirect or
 * a normalisation (such as a trailing slash) changed the URL, whether the
 * route is the union's catch-all `"/*"` route, and the search keys that were
 * dropped because their values failed to decode.
 *
 * **Details**
 *
 * The server answers a changed URL with a permanent redirect to
 * `print(route)`, a non-empty `invalid` with a temporary one, since the same
 * URL may be valid later, and a `notFound` route with a 404. `notFound` is
 * true whether the catch-all matched the path or a required search field that
 * failed to decode fell back to it. A union without a catch-all never sets
 * it, because such URLs don't resolve.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface Resolved<A> {
    readonly route: A;
    readonly redirected: boolean;
    readonly notFound: boolean;
    /** The search keys treated as absent, because their values failed to decode or were repeated. */
    readonly invalid: ReadonlyArray<string>;
}
/**
 * A route union: a `Schema.TaggedUnion` of route values, with a parser, a
 * printer and one constructor per route.
 *
 * **Details**
 *
 * The schema members come from {@link Union.Base} and the constructors from
 * {@link Union.Constructors}.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type Union<Routes extends Record<string, Any>> = Union.Base<Routes> & Union.Constructors<Routes>;
/**
 * Types that make up a {@link Union}.
 *
 * @stability experimental
 * @since 0.1.0
 */
export declare namespace Union {
    /**
     * The `Schema.TaggedStruct` of each route value, by tag.
     *
     * @stability experimental
     * @category models
     * @since 0.1.0
     */
    type Cases<Routes extends Record<string, Any>> = {
        readonly [K in keyof Routes & string]: Schema.TaggedStruct<K, {
            readonly params: FieldsSchema<ParamFields<Routes[K]>>;
            readonly search: FieldsSchema<SearchFields<Routes[K]>>;
        }>;
    };
    /**
     * The schema members of a {@link Union}, without the constructors.
     *
     * **Details**
     *
     * Everything `Schema.TaggedUnion` has, including `make`, `cases` and
     * `match`, plus the parser, the printer and `subset`. `annotate`, `check`
     * and `rebuild` return a plain `Schema.TaggedUnion`.
     *
     * @stability experimental
     * @category models
     * @since 0.1.0
     */
    interface Base<Routes extends Record<string, Any>> extends Schema.TaggedUnion<Cases<Routes>> {
        /** The route definitions, by tag. */
        readonly routes: Routes;
        /** The tag of the catch-all route, the first declared `"/*"`, if any. */
        readonly catchAll: (keyof Routes & string) | undefined;
        /** Parses a URL path, with its search, into a route value, resolving redirects. */
        readonly parse: (url: string) => Option.Option<this["Type"]>;
        /** Like `parse`, and also reports whether the URL was redirected or normalised. */
        readonly resolve: (url: string) => Option.Option<Resolved<this["Type"]>>;
        /**
         * Prints a route value as an absolute URL path under the base, with its
         * search. A param equal to its field's decoding default is left out.
         */
        readonly print: (route: this["Type"]) => string;
        /**
         * Prints a route value's path under the base, without its search: the key
         * of a page that updates in place when only the search changes.
         */
        readonly printPath: (route: this["Type"]) => string;
        /** A union of some of the routes, for a section's props. It shares the base path. */
        readonly subset: <const Tags extends keyof Routes & string>(tags: ReadonlyArray<Tags>) => Union<{
            readonly [K in Tags]: Routes[K];
        }>;
        /** The base path: `""`, `"#"` or a path such as `"/en"` or `"/docs/"`. */
        readonly base: () => string;
        /** Sets the base path. Router and server Layers call it when built. */
        readonly setBase: (base: string) => void;
    }
    /**
     * One constructor per route, keyed by tag.
     *
     * **Details**
     *
     * A constructor takes what `make` takes, without `_tag`: `{ params, search }`.
     * The argument is optional when the route has no field that needs a value.
     * It fills in `params`, `search` and decoding defaults, and validates, as
     * `make` does.
     *
     * @stability experimental
     * @category models
     * @since 0.1.0
     */
    type Constructors<Routes extends Record<string, Any>> = {
        readonly [K in keyof Routes & string]: (...args: Command.MakeArgs<WithoutTag<Cases<Routes>[K]["~type.make.in"]>>) => Cases<Routes>[K]["Type"];
    };
    /**
     * Keys that can't be route tags because they collide with union, schema,
     * function or object members, plus `then`, which would make the union a
     * thenable that `await` and `Promise.resolve` call.
     *
     * @stability experimental
     * @category models
     * @since 0.1.0
     */
    type ReservedTag = Extract<keyof Base<{}> | keyof Function, string> | "constructor" | "hasOwnProperty" | "isPrototypeOf" | "propertyIsEnumerable" | "toLocaleString" | "valueOf" | "__proto__" | "__defineGetter__" | "__defineSetter__" | "__lookupGetter__" | "__lookupSetter__" | "then";
}
type WithoutTag<Input> = {
    readonly [K in keyof Input as K extends "_tag" ? never : K]: Input[K];
};
/**
 * Any route union.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface AnyUnion {
    readonly parse: (url: string) => Option.Option<{
        readonly _tag: string;
    }>;
    readonly resolve: (url: string) => Option.Option<Resolved<{
        readonly _tag: string;
    }>>;
    readonly print: (route: any) => string;
    readonly printPath: (route: any) => string;
    readonly catchAll: string | undefined;
    readonly base: () => string;
    readonly setBase: (base: string) => void;
}
/** Fields that weren't given infer as their constraint, which means none. */
type Declared<Fields extends Schema.Struct.Fields> = string extends keyof Fields ? {} : Fields;
/**
 * Defines a route from a path template and the Schemas of its params and
 * search.
 *
 * **Details**
 *
 * Every `:name` in the template must have a Schema in `params`, which is a
 * compile error otherwise. A trailing `*` captures the rest of the path, as
 * the `"*"` param. Params and search decode from URL strings through
 * `Schema.toCodecStringTree`, so a `Schema.Number` param parses `"42"`. A
 * search field that is neither optional nor defaulted makes the route a 404
 * when it's missing or fails to decode.
 *
 * Give a search field a default with the Schema API, as
 * `Schema.Number.pipe(Schema.withDecodingDefaultKey(Effect.succeed(1)))`:
 * its type is then `number`, an absent or invalid param decodes to the
 * default, `print` leaves the param out while it holds the default, and the
 * union's `make` fills it in.
 *
 * @stability experimental
 * @category constructors
 * @since 0.1.0
 */
export declare const make: <const Path extends string, const Params extends Schema.Struct.Fields = {}, const Search extends Schema.Struct.Fields = {}>(path: Path, ...[options]: [PathParams<Path>] extends [never] ? [options?: {
    readonly params?: Params | undefined;
    readonly search?: Search | undefined;
}] : [options: {
    readonly params: Params & { readonly [K in PathParams<Path>]: Schema.Constraint; };
    readonly search?: Search | undefined;
}]) => Route<Path, Declared<Params>, Declared<Search>>;
/**
 * A redirect for a route union: a template whose raw string params and search
 * map to a route value.
 *
 * **Details**
 *
 * A redirect is ranked with the routes, and `parse` returns the route it
 * maps to. `resolve` reports it as `redirected`, which the server answers
 * with a 301.
 *
 * @stability experimental
 * @category constructors
 * @since 0.1.0
 */
export declare const redirect: <const Path extends string>(path: Path, to: (params: { readonly [K in PathParams<Path>]: string; }, search: Readonly<Record<string, string | ReadonlyArray<string>>>) => {
    readonly _tag: string;
}) => Redirect;
/**
 * Builds a route union from routes by tag, and redirects.
 *
 * **Details**
 *
 * The result is a `Schema.TaggedUnion` whose values are
 * `{ _tag, params, search }`, with `make`, `match`, `guards` and `isAnyOf`,
 * plus `parse`, `resolve`, `print`, `printPath`, `subset` and `catchAll`,
 * and one constructor per route: `AppRoute.Home()`,
 * `AppRoute.Person({ params: { id: 1 } })`. A constructor is `make` with the
 * tag filled in, and `make` stays for a tag held in a variable. Both fill in
 * `params` and `search` when no field needs a value, and a field's decoding
 * default when it's left out.
 *
 * Declare a catch-all `"/*"` route, conventionally `NotFound`, whose tag is
 * `catchAll`: it ranks last, and a required search field that fails to
 * decode resolves to it, so `parse` returns a route for every URL under the
 * base and the Model never holds an `Option`. Without one, `parse` returns
 * `Option.none()` for such URLs and `catchAll` is `undefined`.
 *
 * **Gotchas**
 *
 * - A tag in {@link Union.ReservedTag} (`parse`, `print`, `make`, `match`,
 *   `name`, `Type`, ...) is a type error, and throws when the union is built
 *   if it names a member the union has at runtime.
 *
 * @stability experimental
 * @category constructors
 * @since 0.1.0
 */
export declare const union: <const Routes extends Record<string, Any>>(routes: Routes & { readonly [K in keyof Routes]: K extends Union.ReservedTag ? never : Any; }, ...redirects: ReadonlyArray<Redirect>) => Union<Routes>;
export {};
//# sourceMappingURL=Route.d.ts.map
import * as Duration from "effect/Duration";
import * as Layer from "effect/Layer";
import * as KeyValueStore from "effect/persistence/KeyValueStore";
declare const SaveFailed_base: new <A extends Record<string, any> = {}>(args: import("effect/Types").VoidIfEmpty<{ readonly [P in keyof A as P extends "_tag" ? never : P]: A[P]; }>) => Readonly<A> & {
    readonly _tag: "SaveFailed";
} & import("effect/Pipeable").Pipeable;
/**
 * A Success of a `persist` query failed to encode, or the store failed to
 * write it. The cache is unchanged, and the store keeps what it held.
 *
 * @stability experimental
 * @category problems
 * @since 0.1.0
 */
export declare class SaveFailed extends SaveFailed_base<{
    readonly message: string;
    readonly query: string;
    readonly part: "encode" | "write";
}> {
}
/**
 * Persists `persist` queries to the `KeyValueStore`, one key per entry
 * under `prefix`.
 *
 * **Details**
 *
 * - `prefix` namespaces the keys. Put a user id in it to keep users apart.
 * - `maxAge` is how long a saved entry is kept, from its last save. A
 *   restored Success keeps its own timestamp.
 * - `version` drops every entry saved under another one. Use a build id when
 *   a deploy changes a query's Schemas.
 *
 * The Layer fails on nothing: an entry that can't be read is skipped, and a
 * failed save is reported through `Query.Problems` as a `SaveFailed`.
 *
 * **Gotchas**
 *
 * Throws on an invalid `maxAge`.
 *
 * @stability experimental
 * @category layers
 * @since 0.1.0
 */
export declare const layerKvs: (options: {
    readonly prefix: string;
    readonly maxAge: Duration.Input;
    readonly version?: string | undefined;
}) => Layer.Layer<never, never, KeyValueStore.KeyValueStore>;
export {};
//# sourceMappingURL=QueryPersistence.d.ts.map
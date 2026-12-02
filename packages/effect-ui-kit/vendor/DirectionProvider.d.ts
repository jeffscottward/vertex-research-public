import * as Schema from "effect/Schema";
/**
 * The reading direction of text: left-to-right or right-to-left.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const DirectionProviderDirection: Schema.Literals<readonly ["ltr", "rtl"]>;
/**
 * The reading direction of text.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type DirectionProviderDirection = typeof DirectionProviderDirection.Type;
/**
 * Props for a `DirectionProvider`.
 *
 * **Details**
 *
 * - `direction`: the reading direction the components inside follow,
 *   `"ltr"` by default.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const DirectionProviderProps: Schema.Struct<{
    readonly direction: Schema.optional<Schema.Literals<readonly ["ltr", "rtl"]>>;
}>;
/**
 * The props of a `DirectionProvider`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type DirectionProviderProps = typeof DirectionProviderProps.Type;
/**
 * A headless provider of the reading direction. Call it with the consumer's
 * `h`, the `props`, and a `view` closure that returns the content.
 *
 * **Details**
 *
 * It owns no element, so it writes no attribute and handles no event. The
 * `view` closure gets `direction`, and the components inside it read the
 * same value as shared state.
 *
 * @stability experimental
 * @category components
 * @since 0.1.0
 */
export declare const DirectionProvider: import("@effect/ui/Component").Headless<{
    readonly direction?: "ltr" | "rtl" | undefined;
}, never, {
    direction: "ltr" | "rtl";
}, never, never, import("@effect/ui/Component").Shared<"DirectionProvider">, {
    readonly direction: "ltr" | "rtl";
}, never, never>;
//# sourceMappingURL=DirectionProvider.d.ts.map
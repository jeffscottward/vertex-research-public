import * as UiSchema from "@effect/ui/UiSchema";
import * as Schema from "effect/Schema";
/**
 * Props for a `FileDrop`.
 *
 * **Details**
 *
 * - `accept`: file types allowed for drops and passed to `HtmlFiles.pick`,
 *   matched without case: `.ext` suffix, `type/*` prefix, wildcard for any
 *   file, or exact `type/subtype` (ignoring `;...` parameters). Omitted or
 *   empty allows every file.
 * - `multiple`: allows more than one file per drop or pick (`false` by
 *   default).
 * - `disabled`: disables `trigger`, sets `data-disabled`, hides
 *   `data-drag-over` and ignores drags, drops and picks. `root` keeps its drop
 *   target so the browser does not open a dropped file in the tab.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const FileDropProps: Schema.Struct<{
    readonly accept: Schema.optional<Schema.$Array<Schema.String>>;
    readonly multiple: Schema.optional<Schema.Boolean>;
    readonly disabled: Schema.optional<Schema.Boolean>;
}>;
/**
 * The props of a `FileDrop`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type FileDropProps = typeof FileDropProps.Type;
/**
 * Why `FileDrop` rejected a file batch.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const FileDropRejectReason: Schema.Literals<readonly ["too-many-files", "invalid-type"]>;
/**
 * Why `FileDrop` rejected a file batch.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type FileDropRejectReason = typeof FileDropRejectReason.Type;
/**
 * Events a `FileDrop` emits: `Picked` for accepted files and `Rejected` for
 * files rejected for count or type.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const FileDropEvents: UiSchema.TaggedEnum<{
    readonly Picked: Schema.TaggedStruct<"Picked", {
        readonly files: Schema.$Array<Schema.declare<File, File>>;
    }>;
    readonly Rejected: Schema.TaggedStruct<"Rejected", {
        readonly files: Schema.$Array<Schema.declare<File, File>>;
        readonly reason: Schema.Literals<readonly ["too-many-files", "invalid-type"]>;
    }>;
}>;
/**
 * What a `FileDrop` emits.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type FileDropEvents = typeof FileDropEvents.Type;
/**
 * A headless file drop zone and picker trigger.
 *
 * **Details**
 *
 * `parts` also exposes `dragOver` and `disabled` booleans. Own attributes win
 * over attributes set before the part: `data-drag-over` and `data-disabled` on
 * `root`; `type="button"`, `disabled`, `aria-disabled` (removed) and
 * `data-disabled` on `trigger`. History restore is off (`restore: false`).
 *
 * @stability experimental
 * @category components
 * @since 0.1.0
 */
export declare const FileDrop: import("@effect/ui/Component").Headless<{
    readonly accept?: readonly string[] | undefined;
    readonly multiple?: boolean | undefined;
    readonly disabled?: boolean | undefined;
}, {
    readonly _tag: "Picked";
    readonly files: readonly File[];
} | {
    readonly _tag: "Rejected";
    readonly files: readonly File[];
    readonly reason: "invalid-type" | "too-many-files";
}, {
    dragOver: boolean;
    disabled: boolean;
    root: import("@effect/ui/View").Part<string, [], never>;
    trigger: import("@effect/ui/View").Part<"button", [], never>;
}, never, never, never, never, never, never>;
//# sourceMappingURL=FileDrop.d.ts.map
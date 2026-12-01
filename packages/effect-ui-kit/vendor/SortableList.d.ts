import type * as Component from "@effect/ui/Component";
import * as UiSchema from "@effect/ui/UiSchema";
import * as View from "@effect/ui/View";
import * as Schema from "effect/Schema";
import { type Keyed } from "./internal/attributes.ts";
/**
 * Configure row order, disabled state and orientation.
 *
 * - `items`: unique row IDs in render order. Required.
 * - `disabled`: disables every handle and stops drags and drops.
 * - `orientation`: `"vertical"` by default, which moves with Down and Up and
 *   splits rows into top and bottom halves for a drag, or `"horizontal"`.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const SortableListProps: Schema.Struct<{
    readonly items: Schema.$Array<Schema.String>;
    readonly disabled: Schema.optional<Schema.Boolean>;
    readonly orientation: Schema.optional<Schema.Literals<readonly ["horizontal", "vertical"]>>;
}>;
/**
 * The props of a `SortableList`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type SortableListProps = typeof SortableListProps.Type;
/**
 * `Reordered` asks to move the row at `from` so that it ends up at `to`:
 * splice it out at `from` and back in at `to`. Nothing is emitted when the
 * row lands where it started.
 *
 * @stability experimental
 * @category schemas
 * @since 0.1.0
 */
export declare const SortableListEvents: UiSchema.TaggedEnum<{
    readonly Reordered: Schema.TaggedStruct<"Reordered", {
        readonly from: Schema.Number;
        readonly to: Schema.Number;
    }>;
}>;
/**
 * What a `SortableList` emits.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type SortableListEvents = typeof SortableListEvents.Type;
/**
 * The row being moved: its `id`, its index `from`, and the index `to` it
 * would end up at.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface SortableListMove {
    readonly id: string;
    readonly from: number;
    readonly to: number;
}
/**
 * What a `SortableList`'s `status` should say: `PickedUp` when a handle
 * picks a row up, `Moved` as the landing place changes, `Dropped` and
 * `Cancelled` once the move ends. `position` is 1-based: where the row would
 * land while it moves, and where it is after.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface SortableListAnnouncement {
    readonly _tag: "PickedUp" | "Moved" | "Dropped" | "Cancelled";
    readonly id: string;
    readonly position: number;
    readonly count: number;
}
/**
 * A headless sortable list. Call it with the consumer's `h`, the `props`,
 * `onEmit` for `Reordered`, and a `view` closure that draws
 * `sortableList.list` around one `sortableList.item` per id, each with a
 * `sortableList.handle` inside, and `sortableList.status` anywhere.
 *
 * **Details**
 *
 * The parts also return `moving`, the `SortableListMove` in progress or
 * `undefined`, `announcement`, a `SortableListAnnouncement` or `undefined`,
 * `disabled` and `orientation`.
 *
 * Part attributes override those already set on the builder, including
 * attributes the part removes:
 *
 * - `list`: `data-orientation`, `data-moving` and `data-disabled`
 * - `item`: `draggable`, `data-moving` and `data-drop-position`
 * - `handle`: `type="button"`, `disabled`, `aria-disabled` (removed),
 *   `aria-pressed` (`"true"` only on the row being moved by handle), `data-moving`
 *   and `data-disabled`
 * - `status`: `role="status"`, `aria-live="polite"` and `aria-atomic="true"`
 *
 * `list` handles `focusout`, `dragenter`, `dragleave` and `drop`; `item`
 * handles `dragstart`, `dragover`, `dragleave`, `drop` and `dragend`;
 * `handle` handles `click`, `mousedown` and `keydown`. Each is on a layer of
 * its own, so the consumer's handlers still run. `focusout`, `mousedown`
 * and `keydown` are handled only during a move by handle, so otherwise
 * they reach the consumer's handlers on enclosing elements. Drops accept only
 * rows from the same list. A drop between rows uses the last hovered position.
 * The list follows the nearest `DirectionProvider`
 * or, without one, the list's CSS `direction`.
 *
 * @stability experimental
 * @category components
 * @since 0.1.0
 */
export declare const SortableList: Component.Headless<{
    readonly items: readonly string[];
    readonly disabled?: boolean | undefined;
    readonly orientation?: "horizontal" | "vertical" | undefined;
}, {
    readonly _tag: "Reordered";
    readonly from: number;
    readonly to: number;
}, {
    moving: SortableListMove | undefined;
    announcement: SortableListAnnouncement | undefined;
    disabled: boolean;
    orientation: "horizontal" | "vertical";
    list: View.Part<string, [], never>;
    item: (<B extends Keyed<string>>({ element, id }: {
        readonly element: B;
        readonly id: string;
    }) => ReturnType<B["attr"]>) & Pick<View.Part<string, [id: string], never>, "~R">;
    handle: (<B extends View.PartTarget<"button">>({ element, id }: {
        readonly element: B;
        readonly id: string;
    }) => ReturnType<B["attr"]>) & Pick<View.Part<"button", [id: string], never>, "~R">;
    status: View.Part<string, [], never>;
}, never, never, never, never, never, never>;
//# sourceMappingURL=SortableList.d.ts.map
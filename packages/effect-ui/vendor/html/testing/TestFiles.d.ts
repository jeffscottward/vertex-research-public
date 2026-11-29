/**
 * A fake `HtmlFiles.Files` for whole-app tests, so a test decides what the
 * user chooses in each file picker, and inspects download requests,
 * without a document, in Node too.
 *
 * Provide `layer` next to `TestHost.layer()`. Every pick stays pending
 * until `choose` or `dismiss` settles it. Run `TestHost.settle` after it
 * to see the update. `downloads` returns the files requested for download.
 *
 * **Example** (Choosing a file in a whole-app test)
 *
 * ```ts import.meta.vitest
 * import { UiSchema } from "@effect/ui"
 * import { Html, HtmlFiles } from "@effect/ui/html"
 * import { TestFiles } from "@effect/ui/html/testing"
 * import { TestHost } from "@effect/ui/testing"
 * import { Effect, Layer, Schema } from "effect"
 *
 * const Message = UiSchema.TaggedEnum({
 *   ClickedAttach: {},
 *   Picked: { names: Schema.Array(Schema.String) }
 * })
 *
 * const Attach = Html.component({
 *   name: "Attach",
 *   model: Schema.Array(Schema.String),
 *   message: Message
 * }).make({
 *   init: () => [],
 *   update: {
 *     ClickedAttach: ($) =>
 *       $.run(HtmlFiles.pick(({ files }) => Message.Picked({ names: files.map((file) => file.name) }))),
 *     Picked: (_, { names }) => names
 *   },
 *   view: (h, names) => h.button.on("click", Message.ClickedAttach()).children(names.join(", ") || "Attach")
 * })
 *
 * Effect.gen(function*() {
 *   const root = yield* TestHost.mount(Attach, {})
 *   root.send(Message.ClickedAttach())
 *   yield* TestHost.settle
 *   yield* TestFiles.choose([new File(["hi"], "notes.txt")])
 *   yield* TestHost.settle
 *   root.model() // => ["notes.txt"]
 * }).pipe(Effect.provide(Layer.merge(TestHost.layer(), TestFiles.layer)), Effect.scoped, Effect.runPromise)
 * ```
 *
 * @stability experimental
 * @since 0.1.0
 */
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HtmlFiles from "../HtmlFiles.ts";
/**
 * The `TestFiles` service: the fake's control.
 *
 * @stability experimental
 * @category services
 * @since 0.1.0
 */
export interface TestFiles {
    /** The options of each pending pick, oldest first. */
    readonly pending: () => ReadonlyArray<HtmlFiles.PickOptions>;
    /** Settles every pending pick with `picked`. Throws when none is pending. */
    readonly settle: (picked: HtmlFiles.Picked) => void;
    /** Files requested for download, oldest first. */
    readonly downloads: () => ReadonlyArray<File>;
}
/**
 * The `TestFiles` service.
 *
 * @stability experimental
 * @category services
 * @since 0.1.0
 */
export declare const TestFiles: Context.Service<TestFiles, TestFiles>;
/**
 * Makes a fake picker and its control. `layer` provides a new one per build.
 *
 * @stability experimental
 * @category constructors
 * @since 0.1.0
 */
export declare const make: () => HtmlFiles.Files & TestFiles;
/**
 * Provides a fake `HtmlFiles.Files` with its control, `TestFiles`.
 *
 * @stability experimental
 * @category layers
 * @since 0.1.0
 */
export declare const layer: Layer.Layer<TestFiles>;
/**
 * Settles the pending picks with `files`, as the user choosing them.
 *
 * @stability experimental
 * @category testing
 * @since 0.1.0
 */
export declare const choose: (files: ReadonlyArray<File>) => Effect.Effect<void, never, TestFiles>;
/**
 * Settles the pending picks with no files, as the user dismissing the picker.
 *
 * @stability experimental
 * @category testing
 * @since 0.1.0
 */
export declare const dismiss: Effect.Effect<void, never, TestFiles>;
/**
 * Files requested for download, oldest first. No browser download occurs.
 *
 * @stability experimental
 * @category testing
 * @since 0.1.0
 */
export declare const downloads: Effect.Effect<ReadonlyArray<File>, never, TestFiles>;
//# sourceMappingURL=TestFiles.d.ts.map
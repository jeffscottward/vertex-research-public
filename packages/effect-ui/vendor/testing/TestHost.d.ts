/**
 * Runtime tests: mount a component tree on a plain-object host, drive it, and
 * wait for it to settle.
 *
 * `TestHost` records what it's asked to do, implements every event behaviour
 * `h` promises (only the innermost element with a handler for an event gets
 * it), and never runs `onMount` work: the test sends the message instead. Its
 * Layer swaps in a test scheduler that Commands, Subscriptions, Layer builds,
 * the render flush and the fibers of Layers built on top of it all go
 * through, so `settle` can drain everything, and provides
 * `MessageLog.memory`, so `root.log()` reads back what happened.
 *
 * Runtime tests are plain scoped Effects. An app's tests drive a tree on
 * `TestHost` through `Play` and `HtmlPlay`, which act as a user does and
 * settle on their own. Use `TestHost` directly to assert on what happens
 * between settles. One instance on its own is a `Story` or a `Scene`.
 *
 * **Example** (Counting on a TestHost)
 *
 * ```ts import.meta.vitest
 * import { Effect, Schema } from "effect"
 * import { Component, UiSchema } from "@effect/ui"
 * import { Locator, TestHost } from "@effect/ui/testing"
 *
 * const Msg = UiSchema.TaggedEnum({ ClickedIncrement: {} })
 *
 * const Counter = Component.define({
 *   name: "Counter",
 *   model: Schema.Number,
 *   message: Msg
 * }).make({
 *   init: () => 0,
 *   update: ($) => $.model + 1,
 *   view: (h, count) => h.el("button").on("click", Msg.ClickedIncrement()).children(String(count))
 * })
 *
 * const program = Effect.gen(function*() {
 *   const root = yield* TestHost.mount(Counter, {})
 *   Locator.fire(root.get(Locator.text("0")), "click")
 *   yield* TestHost.settle
 *   return root.text()
 * }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
 *
 * console.log(await Effect.runPromise(program)) // "1"
 * ```
 *
 * @stability experimental
 * @since 0.1.0
 */
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as AsyncResult from "effect/reactivity/AsyncResult";
import type * as Scope from "effect/Scope";
import * as Component from "../Component.ts";
import * as Feature from "../Feature.ts";
import type * as Head from "../Head.ts";
import * as MessageLog from "../MessageLog.ts";
import * as Query from "../Query.ts";
import * as Renderer from "../Renderer.ts";
import * as View from "../View.ts";
import * as Locator from "./Locator.ts";
import * as TestQuery from "./TestQuery.ts";
/**
 * An element on the test host.
 *
 * **Details**
 *
 * `attrs` and `props` hold what the renderer set. To act as the user editing
 * a controlled property, set `props` directly, then fire the event. On a
 * tree `mount` made, the next `settle` undoes an edit the Model refused, as
 * a real host does.
 * `handlers`, `eventOptions`, `owners` and `dispatch` are read from the
 * tree the renderer rendered last, so an element that left it has none.
 * `eventOptions` holds the options set with the handlers. The test host has
 * no default actions, so it applies none of them; a `Story` reports
 * `defaultPrevented`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface TestElement extends Locator.Firable {
    readonly _tag: "Element";
    readonly tag: string;
    readonly attrs: Record<string, string>;
    readonly props: Record<string, unknown>;
    readonly children: Array<TestNode>;
    parent: TestElement | undefined;
    readonly handlers: Readonly<Record<string, View.Handler<unknown, any>>>;
    readonly eventOptions: Readonly<Record<string, View.EventOptions>>;
    /**
     * For each event a part of a headless component handles here, the paths
     * of the instances that get it: the deepest owner first, and the
     * component that wrote the element last. An event only that component
     * handles isn't listed.
     */
    readonly owners: Readonly<Record<string, ReadonlyArray<string>>>;
    readonly dispatch: Renderer.Dispatch | undefined;
}
/**
 * A text node on the test host.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface TestText extends Locator.Firable {
    readonly _tag: "Text";
    readonly tag?: undefined;
    text: string;
    parent: TestElement | undefined;
}
/**
 * Any node on the test host.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type TestNode = TestElement | TestText;
/**
 * Makes a test host. `operations` lists what the renderer asked of it, which
 * `clearOperations` empties.
 *
 * @stability experimental
 * @category constructors
 * @since 0.1.0
 */
export declare const makeHost: () => Renderer.Host<TestNode> & {
    readonly operations: () => ReadonlyArray<string>;
    readonly clearOperations: () => void;
    readonly commits: () => number;
    /** Calls `listener` after every commit. Returns the unsubscribe. */
    readonly onCommit: (listener: () => void) => () => void;
};
/**
 * The `TestHost` service: the host, the test scheduler and the log.
 *
 * @stability experimental
 * @category services
 * @since 0.1.0
 */
export interface TestHost {
    readonly host: ReturnType<typeof makeHost>;
    readonly log: MessageLog.Memory;
    /** Drains the test scheduler once. Returns whether it finished within the budget. */
    readonly drain: (budget: number) => boolean;
    /** Whether the test scheduler has work queued. */
    readonly busy: () => boolean;
    /** How many tasks the test scheduler has run. */
    readonly ran: () => number;
    /** The Command runs and fetches still in flight in every tree mounted on this host. */
    readonly pending: () => ReadonlyArray<Pending>;
    readonly budget: number;
    /** Adds a mounted tree to `pending` and `settle`, until the returned function is called. */
    readonly register: (tree: Tree) => () => void;
    /** The settable `Query.Visibility` every mount gets. */
    readonly visibility: Query.Signal & {
        readonly set: (value: boolean) => void;
    };
    /** The settable `Query.Connectivity` every mount gets. */
    readonly connectivity: Query.Signal & {
        readonly set: (value: boolean) => void;
    };
    /** The problems reported and not yet taken. */
    readonly problems: () => ReadonlyArray<Query.Problem.Any>;
    /** Collects a problem. Every mount's cache reports here. */
    readonly report: (problem: Query.Problem.Any) => void;
    /** Takes every problem with this tag. Throws when there is none. */
    readonly expectProblem: (tag: string) => ReadonlyArray<Query.Problem.Any>;
    /** Wraps a `Clock` so that a woken sleeper drains the test scheduler. */
    readonly drainingClock: (clock: Clock.Clock, context: Context.Context<never>) => Clock.Clock;
    /** The trees mounted on this host. */
    readonly trees: () => ReadonlySet<Tree>;
}
/**
 * A tree registered with `TestHost`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface Tree {
    readonly pending: () => ReadonlyArray<Pending>;
    /** The root's failure, once it crashed. */
    readonly crashed: () => Cause.Cause<unknown> | undefined;
    readonly path: string;
    /** The element it's mounted in. */
    readonly container?: TestElement | undefined;
}
/**
 * Work still in flight: a Command run, a fetch or a lazy component's load.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type Pending = PendingCommand | PendingFetch | PendingLoad;
/**
 * A Command run still in flight: the instance that issued it, its name, and
 * whether it's `running`, `queued`, `awaiting` (its fiber exited and its
 * message waits, on a `Command.afterRefetch` wait or, under `queue`, behind
 * an earlier message of its group) or `stopping` (it was interrupted and its
 * fiber, cleanup included, hasn't exited).
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface PendingCommand {
    readonly _tag: "Command";
    readonly path: string;
    readonly name: string;
    readonly status: string;
}
/**
 * A fetch the cache holds: `running`, or `held` until a live patch's run
 * exits, with the trigger it started or will start with.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface PendingFetch {
    readonly _tag: "Fetch";
    /** The root's path. */
    readonly path: string;
    readonly query: string;
    readonly logKey: string;
    readonly status: "running" | "held";
    readonly trigger: Query.Trigger;
}
/**
 * A `Component.lazy` module a slot waits for: the slot's path and the name
 * given to `lazy`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface PendingLoad {
    readonly _tag: "Load";
    readonly path: string;
    readonly name: string;
}
declare const DrainExhausted_base: new <A extends Record<string, any> = {}>(args: import("effect/Types").VoidIfEmpty<{ readonly [P in keyof A as P extends "_tag" ? never : P]: A[P]; }>) => Readonly<A> & {
    readonly _tag: "DrainExhausted";
} & import("effect/Pipeable").Pipeable;
/**
 * A drain woken by the clock ran out of budget. What was queued stays queued,
 * and the next `settle` runs it and fails on this problem.
 *
 * @stability experimental
 * @category problems
 * @since 0.1.0
 */
export declare class DrainExhausted extends DrainExhausted_base<{
    readonly message: string;
}> {
}
/**
 * The `TestHost` service.
 *
 * @stability experimental
 * @category services
 * @since 0.1.0
 */
export declare const TestHost: Context.Service<TestHost, TestHost>;
/**
 * When a tree's render flush runs among the tasks the test scheduler holds:
 * the steps of Command, Subscription, mount and Layer fibers.
 *
 * **Details**
 *
 * - `"queued"`: in its turn, after the tasks queued before it. The default.
 * - `"first"`: before every task already queued.
 * - `"last"`: once no task is queued, the ones queued meanwhile included.
 * - `{ seed }`: at a place a generator seeded with `seed` picks, so a run
 *   that fails is repeated by its seed.
 *
 * A browser renders on its own clock, between whatever work arrives. A test
 * that passes under one of these and fails under another has found
 * behaviour that depends on when the render ran.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type Flush = "queued" | "first" | "last" | {
    readonly seed: number;
};
/**
 * Provides `TestHost`, the `Renderer` for it, the test scheduler and a
 * `MessageLog.memory` log.
 *
 * **Details**
 *
 * `budget` is how many scheduler tasks `settle` and a clock wake run before
 * they give up (100,000 by default), and `logSize` the size of the log's ring
 * buffer, unbounded by default.
 *
 * `flush` is when a render flush runs among the scheduler's tasks: see
 * `Flush`. Without it, the config `EFFECT_UI_TEST_FLUSH` decides, which the
 * default `ConfigProvider` reads from the environment: `queued`, `first`,
 * `last`, or an integer for a seed. That runs a whole suite under another
 * policy without a change to its tests. Without either it's `"queued"`.
 *
 * The Layer owns settable `Query.Visibility` and `Query.Connectivity`, both
 * starting true, and collects the problems every mounted cache reports.
 *
 * It also provides a `Scheduler` to what is built and run on top of it, such
 * as an app's Layers and the fibers a test forks. Their tasks join the test
 * scheduler's queue, so `settle` runs them with the tree's, and the caller's
 * scheduler runs them when no `settle` does. A backend worker shared by every
 * root has published what a Command handed it by the time `settle` returns,
 * and a test can still await the backend directly.
 *
 * **Gotchas**
 *
 * A problem fails the test: `settle` fails with a `ProblemsError`, and the
 * Layer's Scope closes with one as a defect, unless `expectProblem` took it.
 *
 * Provide the host beneath the app's Layers, as in
 * `Backend.layer.pipe(Layer.provideMerge(TestHost.layer()))`. A Layer merged
 * beside it, as by `Layer.mergeAll`, runs its fibers on the default
 * scheduler, and `settle` can return before they do.
 *
 * @stability experimental
 * @category layers
 * @since 0.1.0
 */
export declare const layer: (options?: {
    readonly budget?: number | undefined;
    readonly logSize?: number | undefined;
    readonly flush?: Flush | undefined;
}) => Layer.Layer<TestHost | Renderer.Renderer>;
/**
 * A tree mounted on `TestHost`'s scheduler, whatever host renders it: what
 * a test reads and drives without looking at nodes.
 *
 * **Details**
 *
 * `mount` hands back a `TestRoot`, which adds the test host's node lookups.
 * `Ssr.ssr` hands back this part only, since its client renders into a real
 * document.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface Root<out Model, in Msg, out Events, in Props = never> {
    /** The root instance's path, `/<name>`. */
    readonly path: string;
    readonly session: string;
    /** The root's current Model, or `undefined` after it crashed. */
    readonly model: () => Model | undefined;
    /** Sends a message to the root. The log shows it as a `Dispatch`. */
    readonly send: (message: Msg) => void;
    /** Gives the root new props without remounting. */
    readonly setProps: (props: Props) => void;
    /** The events the root delivered, in order, as a parent's `onEmit` gets them. */
    readonly emitted: ReadonlyArray<Events>;
    /** This mount's log entries, oldest first. */
    readonly log: () => ReadonlyArray<MessageLog.Entry>;
    /** The Command runs, fetches and lazy loads still in flight in this tree. */
    readonly pending: () => ReadonlyArray<Pending>;
    /** Every fetch the tree's cache started, oldest first: the log's `FetchStarted` entries. */
    readonly fetches: () => ReadonlyArray<MessageLog.FetchStarted>;
    /**
     * A query-only view of the cache's entry for a query and arguments, or
     * `undefined` when it has none. It doesn't create the entry or keep it alive.
     */
    readonly entry: <R extends Query.Query.Any>(read: R, args: Query.Query.Args<R>) => TestQuery.Entry<Query.Query.Success<R>, Query.Query.Error<R>> | undefined;
    /**
     * The head the tree's last fold computed, in the root vocabulary's form,
     * whether or not the host applies it. Name the form to read it, such as
     * `root.head<HtmlHead.HtmlHead>()` for an `Html` root.
     */
    readonly head: <H = Head.Head>() => H;
    /** The `frames` projection after each commit, without consecutive repeats. */
    readonly frames: () => ReadonlyArray<string>;
}
/**
 * A tree mounted on `TestHost`, with lookups over its nodes.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface TestRoot<out Model, in Msg, out Events, in Props = never> extends Root<Model, Msg, Events, Props> {
    /** The element the tree is mounted in. */
    readonly container: TestElement;
    /** The text of everything mounted. */
    readonly text: () => string;
    readonly all: (locator: Locator.Locator) => ReadonlyArray<TestNode>;
    readonly query: (locator: Locator.Locator) => TestNode | undefined;
    readonly get: (locator: Locator.Locator) => TestNode;
}
/**
 * Mounts a component tree on the test host, for the life of the current
 * Scope.
 *
 * **Details**
 *
 * The first render happens at once. Commands, Subscriptions, fetches and
 * Layer builds wait for `settle`. The test host shows every vocabulary, so
 * any root mounts.
 *
 * The mount uses the host's `Query.Visibility`, `Query.Connectivity` and
 * problem collector even if a nearer provide overrides them. Its `Clock`
 * drains the test scheduler whenever a sleeper wakes, so `TestClock.adjust`
 * runs the awakened work without waiting for `settle`.
 * `frames` projects the tree after each commit for `root.frames()`, and
 * defaults to `root.text()`.
 *
 * `props` may be an Effect, such as `Router.props(AppRoute)` under
 * `Router.memory`, run once before `init`, as with `Renderer.mount`.
 *
 * @stability experimental
 * @category constructors
 * @since 0.1.0
 */
export declare const mount: <Name extends string, Props, Model, Msg, Events, R, V extends View.Elements, RF = never, RP = never>(component: Component.Members<Name, Props, Model, Msg, Events, R, V, any>, props: Props | Effect.Effect<Props, never, RP>, options?: {
    readonly fallback?: ((failure: AsyncResult.Failure<never, unknown>, h: View.WithTags<never, {}, V>) => View.Content<never, RF>) | undefined;
    readonly query?: Renderer.QueryOptions | undefined;
    readonly frames?: ((root: TestRoot<Model, Msg, Events>) => string) | undefined;
}) => Effect.Effect<TestRoot<Model, Msg, Events, Props>, never, R | RF | RP | TestHost | Scope.Scope>;
declare const RootCrashed_base: new <A extends Record<string, any> = {}>(args: import("effect/Types").VoidIfEmpty<{ readonly [P in keyof A as P extends "_tag" ? never : P]: A[P]; }>) => Cause.YieldableError & {
    readonly _tag: "RootCrashed";
} & Readonly<A>;
/**
 * A root mounted on the host crashed. `settle` fails with it.
 *
 * @stability experimental
 * @category errors
 * @since 0.1.0
 */
export declare class RootCrashed extends RootCrashed_base<{
    readonly path: string;
    readonly cause: Cause.Cause<unknown>;
}> {
    get message(): string;
}
declare const SettleError_base: new <A extends Record<string, any> = {}>(args: import("effect/Types").VoidIfEmpty<{ readonly [P in keyof A as P extends "_tag" ? never : P]: A[P]; }>) => Cause.YieldableError & {
    readonly _tag: "SettleError";
} & Readonly<A>;
/**
 * `settle` ran out of budget: something keeps scheduling work.
 *
 * @stability experimental
 * @category errors
 * @since 0.1.0
 */
export declare class SettleError extends SettleError_base<{
    readonly message: string;
    readonly pending: ReadonlyArray<Pending>;
    readonly log: ReadonlyArray<MessageLog.Entry>;
}> {
}
/**
 * Runs everything the test scheduler holds, and what that schedules, until
 * nothing is left.
 *
 * **Details**
 *
 * After tasks run on the test scheduler, `settle` waits for one macrotask
 * with no further tasks. This gives resolved Promises and zero-delay timers
 * a chance to resume Subscriptions and Layer fibers on the host's Scheduler.
 * Pending Commands and fetches get up to three quiet macrotasks; a `Component.lazy`
 * load is waited for until it settles.
 *
 * If no tasks have run since `settle` last drained the host and no Command,
 * fetch or load is pending, `settle` returns without a macrotask wait.
 *
 * A fiber blocked on a Queue or `TestClock` does not prevent settling. Advance
 * `TestClock` to wake sleeping fibers. Commands and fetches that have not
 * returned remain in `pending()`.
 *
 * Fibers on the host's Scheduler share the tree's task budget: see `layer`.
 * After draining, `settle` undoes edits the Model refused on each tree
 * registered by `mount`.
 *
 * **Gotchas**
 *
 * Except for lazy loads, `settle` does not wait indefinitely for Promises or
 * real timers. Drive work that outlasts the macrotask grace from the test.
 *
 * A tree mounted with `Renderer.mount` directly isn't registered: `settle`
 * runs its work, but doesn't wait for its runs and fetches, report its crash
 * or restore its controlled properties.
 *
 * When the budget runs out, `settle` fails with a `SettleError` holding the
 * log's tail and what is pending. A crashed root fails it with `RootCrashed`,
 * and a problem nothing took with `expectProblem` with a `ProblemsError`.
 *
 * @stability experimental
 * @category combinators
 * @since 0.1.0
 */
export declare const settle: Effect.Effect<void, SettleError | RootCrashed | TestQuery.ProblemsError, TestHost>;
/**
 * Sets the host's `Query.Visibility`, which every mount on it reads. It
 * starts true. Going from false to true, while online, refetches every
 * watched entry that is stale or whose interval elapsed.
 *
 * @stability experimental
 * @category testing
 * @since 0.1.0
 */
export declare const setVisible: (visible: boolean) => Effect.Effect<void, never, TestHost>;
/**
 * Sets the host's `Query.Connectivity`, which every mount on it reads. It
 * starts true. Going from false to true, while visible, refetches every
 * watched entry that is stale or whose interval elapsed.
 *
 * @stability experimental
 * @category testing
 * @since 0.1.0
 */
export declare const setOnline: (online: boolean) => Effect.Effect<void, never, TestHost>;
/**
 * Returns the problems reported on this host that no `expectProblem` took.
 *
 * @stability experimental
 * @category testing
 * @since 0.1.0
 */
export declare const problems: Effect.Effect<ReadonlyArray<Query.Problem.Any>, never, TestHost>;
/**
 * Takes every reported problem with the given tag, so it no longer fails
 * `settle` or the test, and returns them.
 *
 * **Gotchas**
 *
 * Dies when no problem with that tag was reported.
 *
 * @stability experimental
 * @category testing
 * @since 0.1.0
 */
export declare const expectProblem: <Tag extends string>(tag: Tag) => Effect.Effect<ReadonlyArray<[Extract<Query.Problem | DrainExhausted, {
    readonly _tag: Tag;
}>] extends [never] ? Query.Problem.Any : Extract<Query.Problem | DrainExhausted, {
    readonly _tag: Tag;
}>>, never, TestHost>;
/**
 * Formats log entries one per line, for test failures.
 *
 * @stability experimental
 * @category formatting
 * @since 0.1.0
 */
export declare const formatLog: (entries: ReadonlyArray<MessageLog.Entry>) => string;
/**
 * Formats log entries as a timeline: each fact on its own line, in the order
 * they happened, with the entries that follow from it indented under it.
 *
 * **Details**
 *
 * A fact is an entry without `causedBy`: a message from a DOM event, a
 * Command's result, a Subscription, `root.send` or `root.setProps`, a query
 * result, a Layer build or a run ending. The entries under it are what the
 * tree did about it, in the order they were logged: the messages its `update`
 * sent on, the props, mounts and unmounts of its render, the runs it stopped
 * and the fetches its render started. See `MessageLog.Base`.
 *
 * An entry is listed under its fact even when the flush that logged it ran
 * after later facts, so its number can be higher than the next fact's. An
 * entry whose fact isn't among `entries`, as when a ring buffer dropped it,
 * is listed as a fact, with `(after #n)` naming the missing one.
 *
 * **Example** (Printing what a click did)
 *
 * ```ts
 * import { TestHost } from "@effect/ui/testing"
 *
 * declare const root: TestHost.TestRoot<unknown, unknown, unknown>
 *
 * console.log(TestHost.formatTimeline(root.log()))
 * // #7 /Parent Update Inc (dispatch)
 * //     #8 /Parent/Child[child] PropsChanged
 * // #9 /Parent/Child[child] Update Read (dom click)
 * ```
 *
 * @stability experimental
 * @category formatting
 * @since 0.1.0
 */
export declare const formatTimeline: (entries: ReadonlyArray<MessageLog.Entry>) => string;
/**
 * A stand-in for a feature, from `stub`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface Stub<Self, Props, Events> {
    /** Provides the stub as the feature's implementation. */
    readonly layer: Layer.Layer<Self>;
    /** The props the stub rendered with, in order, without repeats. */
    readonly props: () => ReadonlyArray<Props>;
    /** Makes every mounted stub emit, as the real feature would. Settle first, so it's listening. */
    readonly emit: (events: Events) => void;
}
/**
 * Stands in for a feature in a `Play` or a runtime test: it renders a `<stub>` element
 * with a `data-stub` attribute naming the feature, records the props it gets,
 * and emits what the test sends.
 *
 * @stability experimental
 * @category constructors
 * @since 0.1.0
 */
export declare const stub: <Self, Props, Events>(feature: Feature.Service<Self, Props, Events>) => Stub<Self, Props, Events>;
export {};
//# sourceMappingURL=TestHost.d.ts.map
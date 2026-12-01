/**
 * The message log: a development and test hook the runtime calls once per
 * `update` and at every lifecycle step of every instance.
 *
 * It's off by default. The `MessageLog` service defaults to a no-op whose
 * `enabled` flag is `false`, and the runtime checks the flag before it builds
 * an entry, so an app that doesn't provide a log pays nothing for it. Provide
 * `memory` for a ring buffer, `socket` to stream entries to a devtools
 * process, or `fanout` for several sinks. Production observability goes
 * through Effect's tracer, logger and metrics instead, and slow renders
 * through `Renderer.slowPhases`.
 *
 * Entries hold decoded values and references, never copies. They're encoded
 * through the component's Schemas only when they're sent somewhere, as the
 * versioned `Wire`.
 *
 * **Example** (Keeping the last 1,000 entries)
 *
 * ```ts
 * import { MessageLog } from "@effect/ui"
 *
 * const DevLog = MessageLog.memory({ size: 1_000 })
 * ```
 *
 * @stability experimental
 * @since 0.1.0
 */
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Socket from "effect/socket/Socket";
import type * as Command from "./Command.ts";
import type * as Component from "./Component.ts";
import type * as Query from "./Query.ts";
import type * as Subscription from "./Subscription.ts";
/**
 * The service the runtime records entries to.
 *
 * **Details**
 *
 * `record` is called synchronously from the runtime and must not throw. The
 * runtime checks `enabled` before it builds an entry, and assigns `seq`
 * itself, so every sink numbers entries the same way. It's runtime input
 * only: it's never part of a component's requirements, and app code can't
 * write entries.
 *
 * @stability experimental
 * @category services
 * @since 0.1.0
 */
export interface MessageLog {
    readonly enabled: boolean;
    readonly record: (entry: Entry) => void;
}
/**
 * The no-op log: `enabled` is `false` and nothing is recorded.
 *
 * @stability experimental
 * @category constructors
 * @since 0.1.0
 */
export declare const noop: MessageLog;
/**
 * The `MessageLog` service. It defaults to `noop`, so it never has to be
 * provided.
 *
 * @stability experimental
 * @category services
 * @since 0.1.0
 */
export declare const MessageLog: Context.Reference<MessageLog>;
/**
 * Where a failure happened: the code that threw or failed.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type FailedIn = "init" | "update" | "view" | "content" | "domEvent" | "mount" | "command" | "subscription" | "layer" | "fallback" | "onEmit" | "onFailure" | "head" | "send" | "shares" | "shared";
/**
 * Which Command run an entry is about: the `seq` of the entry that issued it
 * (an `Update` or a `Mounted`) and its index in that entry's `commands`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface Issued {
    readonly seq: number;
    readonly index: number;
}
/**
 * What sent the message an `update` handled.
 *
 * **Details**
 *
 * `DomEvent` is a view handler, such as a click. `Command` is a Command's
 * result, pointing at the entry that issued it and at its span.
 * `Subscription` is a keyed Subscription, with the name and deps its key
 * was built from (see `SubscriptionStarted`). `Query` is a query's
 * `onChange`, pointing at the `QueryChanged` entry it saw. `Emit` is a
 * child's emit, pointing at the child's entry. `Failure` is a parent's
 * `onFailure` for a child that failed, pointing at the child's `Failed`
 * entry. `Send` is a descendant's `$.send` to an owner of shared state,
 * pointing at the sender's entry. `Shared` is a
 * reader's `onChange` for its owner's shared value: the name the reader's
 * `reads` lists the owner under, the owner's path, and the owner's entry
 * that last changed the value. `Collected` is an owner's `collects.onChange` for
 * a change in its readers' reports. `Mount` is an
 * `onMount` result, pointing at its `MountStarted` entry and carrying the
 * mount's name and the args its element last rendered with. `Dispatch` is
 * a message sent from outside the tree, such as `TestHost`'s `root.send`.
 *
 * `Emit`, `Failure`, `Send` and `Shared` name the other instance's path as well as
 * its entry, so a ring buffer that has dropped that entry still says where
 * the message came from.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type Source = {
    readonly _tag: "DomEvent";
    readonly name: string;
} | {
    readonly _tag: "Command";
    readonly name: string;
    readonly issued: Issued;
    readonly spanId: string | undefined;
    readonly traceId: string | undefined;
} | {
    readonly _tag: "Subscription";
    readonly key: string;
    readonly name: string;
    readonly deps: ReadonlyArray<Subscription.Dep> | undefined;
} | {
    readonly _tag: "Query";
    readonly name: string;
    readonly seq: number;
} | {
    readonly _tag: "Emit";
    readonly path: string;
    readonly seq: number;
} | {
    readonly _tag: "Failure";
    readonly path: string;
    readonly seq: number;
} | {
    readonly _tag: "Send";
    readonly path: string;
    readonly seq: number;
} | {
    readonly _tag: "Shared";
    readonly name: string;
    readonly path: string;
    readonly seq: number;
} | {
    readonly _tag: "Collected";
} | {
    readonly _tag: "Mount";
    /** The `seq` of this mount's `MountStarted` entry. */
    readonly seq: number;
    readonly name: string;
    readonly args: unknown;
    /** The mount's args Schema, which the Wire encodes `args` through. */
    readonly argsSchema: Schema.Top;
} | {
    readonly _tag: "Dispatch";
};
/**
 * Fields every entry has: its number, its time from `Clock`, the session it
 * belongs to, and the entry it follows from.
 *
 * **Details**
 *
 * An entry without `causedBy` is a fact: something that reached the tree
 * from outside it. The session starting is one. So is an `Update` whose
 * message came from a DOM event, a Command's result, a Subscription, a mount
 * or `root.send`, a `QueryChanged`, a Layer build, Command run or mount body ending,
 * and a `FetchStarted` a timer, a host signal or a Command's own work
 * started.
 *
 * An entry with `causedBy` is a consequence. The field is the `seq` of the
 * fact it follows from, however many steps lie between them: a child's
 * `Update` for a parent's `$.send` names the fact the parent's `update`
 * handled, not the parent's entry. The entries of a render name the fact
 * that last made the rendered instance dirty, so when one flush renders
 * what two messages changed, an instance both changed names the later one.
 * `CommandInterrupted` names the fact whose handling stopped the run, where
 * `issued` names the entry that started it. When a render stops a mount,
 * `MountEnded.causedBy` names the fact whose render stopped it, and
 * `started` names its `MountStarted` entry. A `FetchStarted` with trigger
 * `"watch"` names the fact whose render declared the query's args. A
 * reader's shared `onChange` `Update` names the fact that changed the
 * owner's value, and an owner's `collects.onChange` `Update` the fact that
 * last changed a report.
 *
 * The `seq` it holds may be of an entry a ring buffer has dropped.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface Base {
    readonly seq: number;
    readonly at: number;
    readonly session: string;
    readonly causedBy?: number;
}
/**
 * Fields every entry about an instance has: its path, its number and its
 * component.
 *
 * **Details**
 *
 * `instance` tells two instances at one path apart. A path names a place in
 * the tree, and a child can mount there again before the instance that was
 * there has logged `Unmounted`. The number is unique in the session, and
 * later instances have higher ones.
 *
 * `component` is on every entry, so an entry still names its component
 * when the instance's first entry has left a ring buffer. Its Schemas encode
 * the entry's values for the Wire.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface InstanceBase extends Base {
    readonly path: string;
    readonly instance: number;
    readonly component: Component.Any;
    /**
     * Marks an entry DevTools stopped recording. It gets no row or slot;
     * DevTools keeps only what the next shown entry's diff and Time travel need.
     */
    readonly excluded?: boolean | undefined;
}
/**
 * One `update` call: the message, what sent it, the props and query results
 * it saw, the Model after it, and the Commands, events, load mores, resets
 * and sends it returned.
 *
 * **Details**
 *
 * It holds the instance's whole state, so a replay can start from any
 * `Update` a ring buffer still has.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface Update extends InstanceBase {
    readonly _tag: "Update";
    readonly source: Source;
    readonly message: unknown;
    readonly props: unknown;
    readonly model: unknown;
    readonly commands: ReadonlyArray<Command.Command<any, any>>;
    readonly events: ReadonlyArray<unknown>;
    /** The `$.loadMore` and `$.reset` calls, in order. */
    readonly lists: ReadonlyArray<Component.ListIssue>;
    /** The `$.send` calls, in order. */
    readonly sends: ReadonlyArray<Component.Send>;
    /** The types of the `$.viewTransition` request, when `update` made one. */
    readonly viewTransition?: ReadonlyArray<string> | undefined;
    /**
     * The query results `update` read as `$.queries`, by query name: what
     * `Story.fromLog` gives it back, as it gives back `props`. Only a
     * component with queries has them.
     */
    readonly queries?: Component.Results | undefined;
    /**
     * The shared values `update` read as `$.reads`, by the local name its
     * `reads` lists each owner under: what `Story.fromLog` gives it back.
     * Only a component that reads shared state has them.
     */
    readonly shared?: Component.SharedRecord | undefined;
    /**
     * The `instance` of the provider whose Layer entries this instance's
     * feature slots read: itself for a component with a provided Layer, or the
     * one above whose services it renders with. Absent when the services it
     * renders with are always ready.
     */
    readonly boundary?: number | undefined;
}
/**
 * An instance mounted: its props, the Model from `init` (or adopted from the
 * server or from history), its query results, and the Commands `init`
 * returned.
 *
 * **Details**
 *
 * `queries` is what the instance starts with: the server's or history's
 * results when it adopted them, and every query empty otherwise. Only a
 * component with queries has it. The first values of its watches come after,
 * as `QueryChanged` entries.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface Mounted extends InstanceBase {
    readonly _tag: "Mounted";
    readonly props: unknown;
    readonly model: unknown;
    readonly queries?: Component.Results | undefined;
    readonly commands: ReadonlyArray<Command.Command<any, any>>;
    readonly events: ReadonlyArray<unknown>;
    readonly adopted: boolean;
    /**
     * The `instance` of the provider whose Layer entries this instance's
     * feature slots read: itself for a component with a provided Layer, or the
     * one above whose services it renders with. Absent when the services it
     * renders with are always ready.
     */
    readonly boundary?: number | undefined;
}
/**
 * A mounted instance got new props from its parent or `root.setProps`, without
 * a re-key. Its queries' args can read them, so `Story.fromLog` applies it to
 * reach the state the instance ended with.
 *
 * **Details**
 *
 * It's logged before the result writes the new props cause. Props equal to the
 * current ones log nothing.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface PropsChanged extends InstanceBase {
    readonly _tag: "PropsChanged";
    readonly props: unknown;
}
/**
 * A query's result changed: the runtime wrote what the query last
 * returned at its args. `result` is opaque. `Story.fromLog` applies it to
 * reach the results the instance ended with.
 *
 * **Details**
 *
 * A query with `onChange` logs this entry before the `Update` of the
 * message it returns, whose source points at it.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface QueryChanged extends InstanceBase {
    readonly _tag: "QueryChanged";
    /** The query's name in `queries`. */
    readonly name: string;
    readonly result: unknown;
}
/**
 * A hydrating instance is waiting for its provided Layer: it shows the nodes
 * the server rendered, inert, and has no Model of its own yet.
 *
 * **Details**
 *
 * It's the instance's first entry, logged when the instance is created, with
 * the props it was given and the Model and query results the server rendered
 * the path with. Its Layer entries follow. When the Layer is ready the
 * instance logs `Mounted`, adopting that state. When the Layer fails and the
 * component handles the failure, it logs `Mounted` with a Model from `init`.
 * An instance removed while it waits logs `Unmounted` and never `Mounted`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface Waiting extends InstanceBase {
    readonly _tag: "Waiting";
    readonly props: unknown;
    /** The Model the server rendered the path with, which the nodes on screen show. */
    readonly model: unknown;
    /** The query results the server rendered the path with. Only a component with queries has them. */
    readonly queries?: Component.Results | undefined;
    /**
     * The `instance` of the provider whose Layer entries this instance's
     * feature slots read: itself for a component with a provided Layer, or the
     * one above whose services it renders with. Absent when the services it
     * renders with are always ready.
     */
    readonly boundary?: number | undefined;
}
/**
 * An instance left the tree: from then on it takes no message, props or
 * query results, and its path is free.
 *
 * **Details**
 *
 * An instance removed with its parent logs its own entry before its
 * parent's. Its Scope closes after, and its Commands log their ends as they
 * exit, which can be later than this entry.
 *
 * It also ends the instance's Subscriptions and any Layer still pending:
 * neither logs an end entry when its instance goes, so a reader closes them
 * at this entry. Mounts log their own `MountEnded`, and Command runs their
 * own `CommandEnded` or `CommandInterrupted`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface Unmounted extends InstanceBase {
    readonly _tag: "Unmounted";
}
/**
 * A keep-alive child that no view writes now, and that its predicate keeps, took
 * its nodes out of the document. It stays mounted: it takes messages and
 * query results, and its Commands and Subscriptions go on.
 *
 * **Details**
 *
 * A kept child shows nothing, contributes no head entries and no reports,
 * and its element mounts are stopped. A ref lookup inside it finds no node.
 * A child moved from one place to another in one render logs nothing.
 * `Drawn` ends the interval.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface Kept extends InstanceBase {
    readonly _tag: "Kept";
}
/**
 * A kept child was written again, put its nodes back in the document, and
 * started its element mounts again.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface Drawn extends InstanceBase {
    readonly _tag: "Drawn";
}
/**
 * An instance's provided Layer is still building once the instance is
 * created, or once a keyed provide selected again. Its Commands,
 * Subscriptions and mounts, and its descendants', wait for it.
 *
 * **Details**
 *
 * `status` is what the instance's feature slots record until the Layer
 * settles: `Pending` at mount, `Rebuilding` after a keyed provide selected
 * again, and `Awaiting` for an instance the server rendered with its services
 * that waits for the client's build. A Wire frame without it, from an older
 * log, is `Pending`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface LayerPending extends InstanceBase {
    readonly _tag: "LayerPending";
    readonly status: "Pending" | "Rebuilding" | "Awaiting";
}
/**
 * The Layer an earlier `LayerPending` waited for is built.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface LayerReady extends InstanceBase {
    readonly _tag: "LayerReady";
}
/**
 * A provided Layer failed to build.
 *
 * **Details**
 *
 * `redacted` is `true` when the feature slots below got a cause that says
 * a provided Layer failed on the server: for a handled failure on the
 * server, whose `cause` is the one its handler got, and on a client that
 * adopted that failure. A replay passes the slots that substitute, not
 * `cause`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface LayerFailed extends InstanceBase {
    readonly _tag: "LayerFailed";
    readonly cause: Cause.Cause<unknown>;
    readonly redacted?: boolean | undefined;
}
/**
 * A Subscription's key started. A query's watch isn't a Subscription here:
 * its fetches are `FetchStarted` entries and its values `QueryChanged`.
 *
 * **Details**
 *
 * `key` is the Subscription's identity, and what its `SubscriptionStopped`
 * and the `Update` entries it sends carry too. `name` and `deps` are what
 * `Subscription.make` built the key from: `Subscription.make("room", "42",
 * ...)` logs `name: "room"`, `deps: ["42"]` and `key: 'room:"42"'`. Group
 * and label by `name`, and never by parsing `key`. `deps` is `undefined`
 * for a Subscription with no deps.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface SubscriptionStarted extends InstanceBase {
    readonly _tag: "SubscriptionStarted";
    readonly key: string;
    readonly name: string;
    readonly deps: ReadonlyArray<Subscription.Dep> | undefined;
}
/**
 * A Subscription's key stopped. `name` and `deps` are those of the
 * `SubscriptionStarted` entry with the same `key`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface SubscriptionStopped extends InstanceBase {
    readonly _tag: "SubscriptionStopped";
    readonly key: string;
    readonly name: string;
    readonly deps: ReadonlyArray<Subscription.Dep> | undefined;
}
/**
 * An element's mount body started, with these args: after the commit, or
 * just before it for a mount made with `beforeCommit`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface MountStarted extends InstanceBase {
    readonly _tag: "MountStarted";
    readonly name: string;
    readonly args: unknown;
    /** The mount's args Schema, which the Wire encodes `args` through. */
    readonly argsSchema: Schema.Top;
}
/**
 * The mount body returned, its Scope closed first, or the body failed.
 *
 * **Details**
 *
 * A completed body's Scope outlives it. Releasing that Scope when the
 * element goes writes no further entry. New args published to a running
 * mount write no entry either: each mount-sourced `Update` carries the
 * args its element last rendered with. Hosts that don't run mounts (the
 * server and `TestHost`) log neither mount starts nor ends.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface MountEnded extends InstanceBase {
    readonly _tag: "MountEnded";
    readonly name: string;
    /** The `seq` of this mount's `MountStarted` entry. */
    readonly started: number;
    readonly reason: "completed" | "closed" | "failed";
    /** True when the body gave at least one result and every result mapped to `Component.noop`. */
    readonly silent: boolean;
}
/**
 * A Command run's fiber started its work, in the run's span.
 *
 * **Details**
 *
 * From here until its end entry the run is running: `CommandEnded`,
 * `CommandInterrupted`, or a `Failed` with its `issued`. A run with an end
 * entry and no `CommandStarted` never began: it was stopped while queued in
 * its group or while it waited for its instance's Layer. `causedBy` names the fact of the step that started it:
 * the one that issued it, the one that freed its group for a queued run, or
 * the Layer build that ended for a run that waited for it.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface CommandStarted extends InstanceBase {
    readonly _tag: "CommandStarted";
    readonly name: string;
    readonly issued: Issued;
    readonly spanId: string;
    readonly traceId: string;
    /** The parent span id, when the run continues an earlier trace through `Command.withParentSpan`. */
    readonly parentSpanId?: string;
}
/**
 * A Command run ended with a result.
 *
 * **Details**
 *
 * `spanId` and `traceId` are the run's span, `undefined` when its span never
 * began. They're here because a run that sends no message has no `Update`
 * entry whose source would carry them.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface CommandEnded extends InstanceBase {
    readonly _tag: "CommandEnded";
    readonly name: string;
    readonly issued: Issued;
    /** The run's span id, or `undefined` when its span never began. */
    readonly spanId: string | undefined;
    /** The run's trace id, or `undefined` when its span never began. */
    readonly traceId: string | undefined;
    /**
     * `true` when the run had at least one result (its Effect's result, each
     * Stream element, a typed failure `onFailure` mapped) and every one was
     * `Component.noop`, so it ended without a message by design. `false` when
     * it sent any message, when a Stream ended with no elements, and when it
     * ended while its instance was closing, since its result wasn't mapped.
     */
    readonly silent: boolean;
    /**
     * For a run issued with `Command.afterRefetch` that succeeded, how its wait
     * ended: `"settled"` when every awaited entry refetched, `"nothing"` when
     * the awaited set was empty, `"budget"` when the budget ran out,
     * `"switch"` or `"interrupt"` when the run was cut, which delivered its
     * message at once, and `"closed"` when the instance closed and the message
     * was dropped. Absent for any other run.
     */
    readonly waitEnded?: WaitEnded | undefined;
    /** With `waitEnded`: the awaited entries still refetching when the wait was cut. */
    readonly outstanding?: ReadonlyArray<AwaitedEntry> | undefined;
}
/**
 * A Command run was interrupted and dispatched nothing. `reason` says what
 * stopped it (see `InterruptReason`).
 *
 * **Details**
 *
 * It's logged when the run's fiber has exited, which is when `h.isRunning`
 * stops counting it and a run queued behind it in its group starts: a run
 * whose cleanup is still going has no entry yet. A run that never got a
 * fiber logs it when it's stopped.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface CommandInterrupted extends InstanceBase {
    readonly _tag: "CommandInterrupted";
    readonly name: string;
    readonly issued: Issued;
    /** The run's span id, or `undefined` when its span never began. */
    readonly spanId: string | undefined;
    /** The run's trace id, or `undefined` when its span never began. */
    readonly traceId: string | undefined;
    readonly reason: InterruptReason;
}
/**
 * What stopped a Command run, as `CommandInterrupted` reports it.
 *
 * **Details**
 *
 * - `"interrupt"`: an `update` issued `Command.interrupt` for its group.
 * - `"switch"`: an `update` issued a later run of its `switch` group.
 * - `"unmount"`: its instance was removed, or the app was disposed.
 * - `"layer"`: its instance's provided Layer failed before the run could
 *   start, or a keyed provide selected again and dropped the runs issued
 *   before it.
 * - `"self"`: its own work was interrupted, and nothing in the tree asked it
 *   to stop.
 *
 * `causedBy` names the fact whose handling stopped it, for every reason but
 * `"self"`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type InterruptReason = "interrupt" | "switch" | "unmount" | "layer" | "self";
/**
 * How a `Command.afterRefetch` wait ended.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type WaitEnded = "settled" | "nothing" | "budget" | "switch" | "interrupt" | "closed";
/**
 * An entry a `Command.afterRefetch` run waits for: the query's name and the
 * entry's log key.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface AwaitedEntry {
    readonly query: string;
    readonly logKey: string;
}
/**
 * A run issued with `Command.afterRefetch` succeeded and waits for the
 * refetches its invalidation started, written at its fiber's exit after
 * the batch's fetch entries. `entries` is the awaited set, which isn't empty:
 * an empty one logs no entry, and `CommandEnded` has `waitEnded: "nothing"`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface CommandAwaiting extends InstanceBase {
    readonly _tag: "CommandAwaiting";
    readonly name: string;
    readonly issued: Issued;
    readonly entries: ReadonlyArray<AwaitedEntry>;
}
/**
 * A Command that never ran: dropped by the server, where no Command runs.
 * Only a Command from `update` is logged; `init`'s are dropped silently,
 * since the client runs them when it adopts.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface CommandDropped extends InstanceBase {
    readonly _tag: "CommandDropped";
    readonly name: string;
    readonly issued: Issued;
    readonly reason: "server";
}
/**
 * A `$.send` that reached no owner: the sender's `reads` lists the owner
 * as `optional`, and no instance of it is above the sender. `path` is the
 * sender's, `owner` the name of the owner, and `issued` the sender's
 * `Update` entry and the send's index in its `sends`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface SendDropped extends InstanceBase {
    readonly _tag: "SendDropped";
    readonly owner: string;
    readonly issued: Issued;
}
/**
 * An instance failed, with the real Cause and where it happened.
 *
 * **Details**
 *
 * `props` are the instance's, as of the failure. An instance that fails in
 * `init`, or whose Layer fails before it mounts, has no `Mounted` entry, so
 * this is the only entry that says what was there.
 *
 * A failed root is the instance with no parent: its `Failed` entry is
 * followed by its `Unmounted`. When the root `fallback` given to `mount`
 * throws, the root logs a second `Failed` after that, `in` `"fallback"`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface Failed extends InstanceBase {
    readonly _tag: "Failed";
    readonly props: unknown;
    readonly in: FailedIn;
    readonly name: string | undefined;
    readonly cause: Cause.Cause<unknown>;
    /**
     * When `update` threw: the message it was given and what sent it. A
     * message whose `update` throws has no `Update` entry, so this is its
     * only record.
     */
    readonly update?: {
        readonly message: unknown;
        readonly source: Source;
    } | undefined;
    /**
     * The run that failed the instance, when `in` is `"command"`. This entry
     * is that run's end: it has no `CommandEnded` or `CommandInterrupted`.
     */
    readonly issued?: Issued | undefined;
}
/**
 * A `mount` or a server render started.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface SessionStarted extends Base {
    readonly _tag: "SessionStarted";
    readonly app: string;
}
/**
 * The query cache started a fetch.
 *
 * **Details**
 *
 * `logKey` is the entry's args key with every `Schema.Redacted` argument
 * redacted, so two entries that differ only in a secret share it.
 * `restart` marks a fetch that replaced an interrupted one, under the same
 * trigger. `inWindow` marks a fetch of a hydrated entry while the
 * fetch-free window is open. `stored: false` marks a fetcher call whose
 * result goes to `get` callers only. A caller that joins a fetch in flight
 * logs nothing.
 *
 * An infinite query logs each page it requests as its own entry: `page` is the
 * page's index, from 0, and `cursor` the cursor encoded by the list's
 * `cursor` Schema, absent for the first page. A query that isn't a list has
 * neither.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface FetchStarted extends Base {
    readonly _tag: "FetchStarted";
    readonly query: string;
    readonly logKey: string;
    readonly trigger: Query.Trigger;
    readonly restart: boolean;
    readonly inWindow: boolean;
    readonly stored: boolean;
    readonly page?: number;
    readonly cursor?: Schema.Json;
    /** The parent span's trace id, absent when the fetch starts its own trace. */
    readonly traceId?: string;
    /** The parent span id, absent when the fetch starts its own trace. */
    readonly parentSpanId?: string;
}
/**
 * Any entry about one instance.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type InstanceEntry = Waiting | Mounted | Update | PropsChanged | QueryChanged | LayerPending | LayerReady | LayerFailed | Failed | Unmounted | Kept | Drawn | MountStarted | MountEnded | CommandStarted | CommandAwaiting | CommandEnded | CommandInterrupted | CommandDropped | SendDropped | SubscriptionStarted | SubscriptionStopped;
/**
 * Any log entry: one about the tree, or one about an instance.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type Entry = SessionStarted | FetchStarted | InstanceEntry;
/**
 * A ring buffer log whose entries can be read back.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface Memory extends MessageLog {
    /** The surviving entries, oldest first. */
    readonly entries: () => ReadonlyArray<Entry>;
}
/**
 * Makes a ring buffer log holding the last `size` entries (1,000 by default).
 *
 * @stability experimental
 * @category constructors
 * @since 0.1.0
 */
export declare const makeMemory: (options?: {
    readonly size?: number | undefined;
}) => Memory;
/**
 * One ring buffer shared by every instance, 1,000 entries by default.
 *
 * @stability experimental
 * @category layers
 * @since 0.1.0
 */
export declare const memory: (options?: {
    readonly size?: number | undefined;
}) => Layer.Layer<never>;
/**
 * Sends every entry to several logs. Enabled when any of them is.
 *
 * **Details**
 *
 * Two Layers of one service can't compose, so this is how a memory buffer and
 * a socket run together.
 *
 * @stability experimental
 * @category combinators
 * @since 0.1.0
 */
export declare const fanoutAll: (logs: ReadonlyArray<MessageLog>) => MessageLog;
/**
 * A Layer that sends entries to every log the given Layers provide.
 *
 * **Details**
 *
 * The other services the Layers provide are kept, such as the
 * `BrowserHost.Controllables` that `DevTools.layer` provides. When two Layers
 * provide the same one, the later Layer's wins.
 *
 * @stability experimental
 * @category layers
 * @since 0.1.0
 */
export declare const fanout: <const Layers extends ReadonlyArray<Layer.Layer<never, any, any>>>(layers: Layers) => Layer.Layer<never, Layer.Error<Layers[number]>, Layer.Services<Layers[number]>>;
/**
 * The Wire format's version, sent in every `Hello` frame.
 *
 * @stability experimental
 * @category Wire
 * @since 0.1.0
 */
export declare const wireVersion = 1;
/**
 * Where a log comes from, as `Hello` reports it.
 *
 * @stability experimental
 * @category Wire
 * @since 0.1.0
 */
export type WireHost = "browser" | "server" | "terminal" | "test";
declare const CommandWire: Schema.Struct<{
    readonly _tag: Schema.Literals<readonly ["Effect", "Stream", "Interrupt"]>;
    readonly name: Schema.String;
    readonly group: Schema.NullOr<Schema.String>;
    readonly args: Schema.Codec<Schema.Json, Schema.Json, never, never>;
}>;
/**
 * The versioned, one-way Schema of what a log sends: a `Hello` once per
 * connection, then entries with their values already encoded.
 *
 * **Details**
 *
 * Models, messages, props and events are encoded through the component's
 * Schemas, and a send's message through its owner's `receives`.
 * A shared value a reader's `Update` holds is encoded through the
 * `schema` of its owner's `shares`, or structurally without one. Command
 * args and a mount's args are encoded through the definition's `args`
 * Schema, field by field, and a field that doesn't encode falls back to a structural
 * encoding, best effort: a value with no JSON form becomes
 * `{ "~unserialisable": "<kind>" }`, a `Redacted` becomes
 * `{ "~redacted": true }`, and a Model or message over `maxEntryBytes` becomes
 * `{ "~truncated": bytes }`. A Cause is sent as `Cause.pretty` plus its
 * reasons, best effort. An entry's `component` is sent as its name.
 *
 * A Subscription's `deps` are sent as an array of JSON values, or `null` for
 * a Subscription with none. They're there to be read: `NaN`, `Infinity` and
 * `-Infinity` are sent as `{ "~unserialisable": "number" }` and `-0` as
 * `0`. The `key` beside them still tells those deps apart.
 *
 * Every `Schema.Redacted` in props, Models, messages, events, Command and
 * mount args, sends and shared values is sent as the placeholder. Two values
 * have no Schema to mark them, and are sent in clear: a Subscription's
 * `key` and `deps`, and the message text of an error in a Cause. Build a
 * Subscription's key from an id that isn't secret, and keep secrets out of
 * error messages.
 *
 * A reader treats each placeholder (see `isPlaceholder`) as a leaf whose
 * value is unknown: two placeholders aren't known to be equal, and a value
 * that is one isn't known to have changed.
 *
 * @stability experimental
 * @category Wire
 * @since 0.1.0
 */
export declare const Wire: Schema.Union<readonly [Schema.TaggedStruct<"Hello", {
    readonly version: Schema.Number;
    readonly host: Schema.Literals<readonly ["browser", "server", "terminal", "test"]>;
}>, Schema.TaggedStruct<"SessionStarted", {
    readonly seq: Schema.Number;
    readonly at: Schema.Number;
    readonly session: Schema.String;
    readonly causedBy: Schema.optionalKey<Schema.Number>;
    readonly app: Schema.String;
}>, Schema.TaggedStruct<"FetchStarted", {
    readonly seq: Schema.Number;
    readonly at: Schema.Number;
    readonly session: Schema.String;
    readonly causedBy: Schema.optionalKey<Schema.Number>;
    readonly query: Schema.String;
    readonly logKey: Schema.String;
    readonly trigger: Schema.Literals<readonly ["watch", "get", "prefetch", "visibility", "connectivity", "interval", "invalidation", "loadMore", "reset"]>;
    readonly restart: Schema.Boolean;
    readonly inWindow: Schema.Boolean;
    readonly stored: Schema.Boolean;
    readonly page: Schema.optionalKey<Schema.Number>;
    readonly cursor: Schema.optionalKey<Schema.Codec<Schema.Json, Schema.Json, never, never>>;
    readonly traceId: Schema.optionalKey<Schema.String>;
    readonly parentSpanId: Schema.optionalKey<Schema.String>;
}>, Schema.TaggedStruct<"Waiting", {
    readonly seq: Schema.Number;
    readonly at: Schema.Number;
    readonly session: Schema.String;
    readonly causedBy: Schema.optionalKey<Schema.Number>;
    readonly path: Schema.String;
    readonly instance: Schema.Number;
    readonly component: Schema.String;
    readonly excluded: Schema.optionalKey<Schema.Boolean>;
    readonly props: Schema.Codec<Schema.Json, Schema.Json, never, never>;
    readonly model: Schema.Codec<Schema.Json, Schema.Json, never, never>;
    readonly queries: Schema.optionalKey<Schema.Codec<Schema.Json, Schema.Json, never, never>>;
    readonly boundary: Schema.optionalKey<Schema.Number>;
}>, Schema.TaggedStruct<"Mounted", {
    readonly seq: Schema.Number;
    readonly at: Schema.Number;
    readonly session: Schema.String;
    readonly causedBy: Schema.optionalKey<Schema.Number>;
    readonly path: Schema.String;
    readonly instance: Schema.Number;
    readonly component: Schema.String;
    readonly excluded: Schema.optionalKey<Schema.Boolean>;
    readonly props: Schema.Codec<Schema.Json, Schema.Json, never, never>;
    readonly model: Schema.Codec<Schema.Json, Schema.Json, never, never>;
    readonly queries: Schema.optionalKey<Schema.Codec<Schema.Json, Schema.Json, never, never>>;
    readonly commands: Schema.$Array<Schema.Struct<{
        readonly _tag: Schema.Literals<readonly ["Effect", "Stream", "Interrupt"]>;
        readonly name: Schema.String;
        readonly group: Schema.NullOr<Schema.String>;
        readonly args: Schema.Codec<Schema.Json, Schema.Json, never, never>;
    }>>;
    readonly events: Schema.$Array<Schema.Codec<Schema.Json, Schema.Json, never, never>>;
    readonly adopted: Schema.Boolean;
    readonly boundary: Schema.optionalKey<Schema.Number>;
}>, Schema.TaggedStruct<"Update", {
    readonly seq: Schema.Number;
    readonly at: Schema.Number;
    readonly session: Schema.String;
    readonly causedBy: Schema.optionalKey<Schema.Number>;
    readonly path: Schema.String;
    readonly instance: Schema.Number;
    readonly component: Schema.String;
    readonly excluded: Schema.optionalKey<Schema.Boolean>;
    readonly source: Schema.Union<readonly [Schema.TaggedStruct<"DomEvent", {
        readonly name: Schema.String;
    }>, Schema.TaggedStruct<"Command", {
        readonly name: Schema.String;
        readonly issued: Schema.Struct<{
            readonly seq: Schema.Number;
            readonly index: Schema.Number;
        }>;
        readonly spanId: Schema.NullOr<Schema.String>;
        readonly traceId: Schema.NullOr<Schema.String>;
    }>, Schema.TaggedStruct<"Subscription", {
        key: Schema.String;
        name: Schema.String;
        deps: Schema.NullOr<Schema.$Array<Schema.Codec<Schema.Json, Schema.Json, never, never>>>;
    }>, Schema.TaggedStruct<"Query", {
        readonly name: Schema.String;
        readonly seq: Schema.Number;
    }>, Schema.TaggedStruct<"Emit", {
        readonly path: Schema.String;
        readonly seq: Schema.Number;
    }>, Schema.TaggedStruct<"Failure", {
        readonly path: Schema.String;
        readonly seq: Schema.Number;
    }>, Schema.TaggedStruct<"Send", {
        readonly path: Schema.String;
        readonly seq: Schema.Number;
    }>, Schema.TaggedStruct<"Shared", {
        readonly name: Schema.String;
        readonly path: Schema.String;
        readonly seq: Schema.Number;
    }>, Schema.TaggedStruct<"Collected", {}>, Schema.TaggedStruct<"Mount", {
        readonly name: Schema.String;
        readonly seq: Schema.Number;
        readonly args: Schema.Codec<Schema.Json, Schema.Json, never, never>;
    }>, Schema.TaggedStruct<"Dispatch", {}>]>;
    readonly message: Schema.Codec<Schema.Json, Schema.Json, never, never>;
    readonly props: Schema.Codec<Schema.Json, Schema.Json, never, never>;
    readonly model: Schema.Codec<Schema.Json, Schema.Json, never, never>;
    readonly queries: Schema.optionalKey<Schema.Codec<Schema.Json, Schema.Json, never, never>>;
    readonly shared: Schema.optionalKey<Schema.Codec<Schema.Json, Schema.Json, never, never>>;
    readonly commands: Schema.$Array<Schema.Struct<{
        readonly _tag: Schema.Literals<readonly ["Effect", "Stream", "Interrupt"]>;
        readonly name: Schema.String;
        readonly group: Schema.NullOr<Schema.String>;
        readonly args: Schema.Codec<Schema.Json, Schema.Json, never, never>;
    }>>;
    readonly events: Schema.$Array<Schema.Codec<Schema.Json, Schema.Json, never, never>>;
    readonly lists: Schema.$Array<Schema.Struct<{
        readonly name: Schema.String;
        readonly op: Schema.Literals<readonly ["loadMore", "reset"]>;
    }>>;
    readonly sends: Schema.$Array<Schema.Struct<{
        readonly owner: Schema.String;
        readonly message: Schema.Codec<Schema.Json, Schema.Json, never, never>;
    }>>;
    readonly viewTransition: Schema.optionalKey<Schema.$Array<Schema.String>>;
    readonly boundary: Schema.optionalKey<Schema.Number>;
}>, Schema.TaggedStruct<"PropsChanged", {
    readonly seq: Schema.Number;
    readonly at: Schema.Number;
    readonly session: Schema.String;
    readonly causedBy: Schema.optionalKey<Schema.Number>;
    readonly path: Schema.String;
    readonly instance: Schema.Number;
    readonly component: Schema.String;
    readonly excluded: Schema.optionalKey<Schema.Boolean>;
    readonly props: Schema.Codec<Schema.Json, Schema.Json, never, never>;
}>, Schema.TaggedStruct<"QueryChanged", {
    readonly seq: Schema.Number;
    readonly at: Schema.Number;
    readonly session: Schema.String;
    readonly causedBy: Schema.optionalKey<Schema.Number>;
    readonly path: Schema.String;
    readonly instance: Schema.Number;
    readonly component: Schema.String;
    readonly excluded: Schema.optionalKey<Schema.Boolean>;
    readonly name: Schema.String;
    readonly result: Schema.Codec<Schema.Json, Schema.Json, never, never>;
}>, Schema.TaggedStruct<"LayerPending", {
    readonly seq: Schema.Number;
    readonly at: Schema.Number;
    readonly session: Schema.String;
    readonly causedBy: Schema.optionalKey<Schema.Number>;
    readonly path: Schema.String;
    readonly instance: Schema.Number;
    readonly component: Schema.String;
    readonly excluded: Schema.optionalKey<Schema.Boolean>;
    readonly status: Schema.optionalKey<Schema.Literals<readonly ["Pending", "Rebuilding", "Awaiting"]>>;
}>, Schema.TaggedStruct<"LayerReady", {
    seq: Schema.Number;
    at: Schema.Number;
    session: Schema.String;
    causedBy: Schema.optionalKey<Schema.Number>;
    path: Schema.String;
    instance: Schema.Number;
    component: Schema.String;
    excluded: Schema.optionalKey<Schema.Boolean>;
}>, Schema.TaggedStruct<"LayerFailed", {
    readonly seq: Schema.Number;
    readonly at: Schema.Number;
    readonly session: Schema.String;
    readonly causedBy: Schema.optionalKey<Schema.Number>;
    readonly path: Schema.String;
    readonly instance: Schema.Number;
    readonly component: Schema.String;
    readonly excluded: Schema.optionalKey<Schema.Boolean>;
    readonly cause: Schema.Struct<{
        readonly pretty: Schema.String;
        readonly reasons: Schema.$Array<Schema.Codec<Schema.Json, Schema.Json, never, never>>;
    }>;
    readonly redacted: Schema.optionalKey<Schema.Boolean>;
}>, Schema.TaggedStruct<"Failed", {
    readonly seq: Schema.Number;
    readonly at: Schema.Number;
    readonly session: Schema.String;
    readonly causedBy: Schema.optionalKey<Schema.Number>;
    readonly path: Schema.String;
    readonly instance: Schema.Number;
    readonly component: Schema.String;
    readonly excluded: Schema.optionalKey<Schema.Boolean>;
    readonly props: Schema.Codec<Schema.Json, Schema.Json, never, never>;
    readonly in: Schema.String;
    readonly name: Schema.NullOr<Schema.String>;
    readonly cause: Schema.Struct<{
        readonly pretty: Schema.String;
        readonly reasons: Schema.$Array<Schema.Codec<Schema.Json, Schema.Json, never, never>>;
    }>;
    readonly update: Schema.optionalKey<Schema.Struct<{
        readonly message: Schema.Codec<Schema.Json, Schema.Json, never, never>;
        readonly source: Schema.Union<readonly [Schema.TaggedStruct<"DomEvent", {
            readonly name: Schema.String;
        }>, Schema.TaggedStruct<"Command", {
            readonly name: Schema.String;
            readonly issued: Schema.Struct<{
                readonly seq: Schema.Number;
                readonly index: Schema.Number;
            }>;
            readonly spanId: Schema.NullOr<Schema.String>;
            readonly traceId: Schema.NullOr<Schema.String>;
        }>, Schema.TaggedStruct<"Subscription", {
            key: Schema.String;
            name: Schema.String;
            deps: Schema.NullOr<Schema.$Array<Schema.Codec<Schema.Json, Schema.Json, never, never>>>;
        }>, Schema.TaggedStruct<"Query", {
            readonly name: Schema.String;
            readonly seq: Schema.Number;
        }>, Schema.TaggedStruct<"Emit", {
            readonly path: Schema.String;
            readonly seq: Schema.Number;
        }>, Schema.TaggedStruct<"Failure", {
            readonly path: Schema.String;
            readonly seq: Schema.Number;
        }>, Schema.TaggedStruct<"Send", {
            readonly path: Schema.String;
            readonly seq: Schema.Number;
        }>, Schema.TaggedStruct<"Shared", {
            readonly name: Schema.String;
            readonly path: Schema.String;
            readonly seq: Schema.Number;
        }>, Schema.TaggedStruct<"Collected", {}>, Schema.TaggedStruct<"Mount", {
            readonly name: Schema.String;
            readonly seq: Schema.Number;
            readonly args: Schema.Codec<Schema.Json, Schema.Json, never, never>;
        }>, Schema.TaggedStruct<"Dispatch", {}>]>;
    }>>;
    readonly issued: Schema.optionalKey<Schema.Struct<{
        readonly seq: Schema.Number;
        readonly index: Schema.Number;
    }>>;
}>, Schema.TaggedStruct<"Unmounted", {
    seq: Schema.Number;
    at: Schema.Number;
    session: Schema.String;
    causedBy: Schema.optionalKey<Schema.Number>;
    path: Schema.String;
    instance: Schema.Number;
    component: Schema.String;
    excluded: Schema.optionalKey<Schema.Boolean>;
}>, Schema.TaggedStruct<"Kept", {
    seq: Schema.Number;
    at: Schema.Number;
    session: Schema.String;
    causedBy: Schema.optionalKey<Schema.Number>;
    path: Schema.String;
    instance: Schema.Number;
    component: Schema.String;
    excluded: Schema.optionalKey<Schema.Boolean>;
}>, Schema.TaggedStruct<"Drawn", {
    seq: Schema.Number;
    at: Schema.Number;
    session: Schema.String;
    causedBy: Schema.optionalKey<Schema.Number>;
    path: Schema.String;
    instance: Schema.Number;
    component: Schema.String;
    excluded: Schema.optionalKey<Schema.Boolean>;
}>, Schema.TaggedStruct<"MountStarted", {
    readonly seq: Schema.Number;
    readonly at: Schema.Number;
    readonly session: Schema.String;
    readonly causedBy: Schema.optionalKey<Schema.Number>;
    readonly path: Schema.String;
    readonly instance: Schema.Number;
    readonly component: Schema.String;
    readonly excluded: Schema.optionalKey<Schema.Boolean>;
    readonly name: Schema.String;
    readonly args: Schema.Codec<Schema.Json, Schema.Json, never, never>;
}>, Schema.TaggedStruct<"MountEnded", {
    readonly seq: Schema.Number;
    readonly at: Schema.Number;
    readonly session: Schema.String;
    readonly causedBy: Schema.optionalKey<Schema.Number>;
    readonly path: Schema.String;
    readonly instance: Schema.Number;
    readonly component: Schema.String;
    readonly excluded: Schema.optionalKey<Schema.Boolean>;
    readonly name: Schema.String;
    readonly started: Schema.Number;
    readonly reason: Schema.Literals<readonly ["completed", "closed", "failed"]>;
    readonly silent: Schema.Boolean;
}>, Schema.TaggedStruct<"CommandStarted", {
    readonly seq: Schema.Number;
    readonly at: Schema.Number;
    readonly session: Schema.String;
    readonly causedBy: Schema.optionalKey<Schema.Number>;
    readonly path: Schema.String;
    readonly instance: Schema.Number;
    readonly component: Schema.String;
    readonly excluded: Schema.optionalKey<Schema.Boolean>;
    readonly name: Schema.String;
    readonly issued: Schema.Struct<{
        readonly seq: Schema.Number;
        readonly index: Schema.Number;
    }>;
    readonly spanId: Schema.String;
    readonly traceId: Schema.String;
    readonly parentSpanId: Schema.optionalKey<Schema.String>;
}>, Schema.TaggedStruct<"CommandAwaiting", {
    readonly seq: Schema.Number;
    readonly at: Schema.Number;
    readonly session: Schema.String;
    readonly causedBy: Schema.optionalKey<Schema.Number>;
    readonly path: Schema.String;
    readonly instance: Schema.Number;
    readonly component: Schema.String;
    readonly excluded: Schema.optionalKey<Schema.Boolean>;
    readonly name: Schema.String;
    readonly issued: Schema.Struct<{
        readonly seq: Schema.Number;
        readonly index: Schema.Number;
    }>;
    readonly entries: Schema.$Array<Schema.Struct<{
        readonly query: Schema.String;
        readonly logKey: Schema.String;
    }>>;
}>, Schema.TaggedStruct<"CommandEnded", {
    readonly seq: Schema.Number;
    readonly at: Schema.Number;
    readonly session: Schema.String;
    readonly causedBy: Schema.optionalKey<Schema.Number>;
    readonly path: Schema.String;
    readonly instance: Schema.Number;
    readonly component: Schema.String;
    readonly excluded: Schema.optionalKey<Schema.Boolean>;
    readonly name: Schema.String;
    readonly issued: Schema.Struct<{
        readonly seq: Schema.Number;
        readonly index: Schema.Number;
    }>;
    readonly spanId: Schema.NullOr<Schema.String>;
    readonly traceId: Schema.NullOr<Schema.String>;
    readonly silent: Schema.Boolean;
    readonly waitEnded: Schema.optionalKey<Schema.Literals<readonly ["settled", "nothing", "budget", "switch", "interrupt", "closed"]>>;
    readonly outstanding: Schema.optionalKey<Schema.$Array<Schema.Struct<{
        readonly query: Schema.String;
        readonly logKey: Schema.String;
    }>>>;
}>, Schema.TaggedStruct<"CommandInterrupted", {
    readonly seq: Schema.Number;
    readonly at: Schema.Number;
    readonly session: Schema.String;
    readonly causedBy: Schema.optionalKey<Schema.Number>;
    readonly path: Schema.String;
    readonly instance: Schema.Number;
    readonly component: Schema.String;
    readonly excluded: Schema.optionalKey<Schema.Boolean>;
    readonly name: Schema.String;
    readonly issued: Schema.Struct<{
        readonly seq: Schema.Number;
        readonly index: Schema.Number;
    }>;
    readonly spanId: Schema.NullOr<Schema.String>;
    readonly traceId: Schema.NullOr<Schema.String>;
    readonly reason: Schema.Literals<readonly ["interrupt", "switch", "unmount", "layer", "self"]>;
}>, Schema.TaggedStruct<"CommandDropped", {
    readonly seq: Schema.Number;
    readonly at: Schema.Number;
    readonly session: Schema.String;
    readonly causedBy: Schema.optionalKey<Schema.Number>;
    readonly path: Schema.String;
    readonly instance: Schema.Number;
    readonly component: Schema.String;
    readonly excluded: Schema.optionalKey<Schema.Boolean>;
    readonly name: Schema.String;
    readonly issued: Schema.Struct<{
        readonly seq: Schema.Number;
        readonly index: Schema.Number;
    }>;
    readonly reason: Schema.Literal<"server">;
}>, Schema.TaggedStruct<"SendDropped", {
    readonly seq: Schema.Number;
    readonly at: Schema.Number;
    readonly session: Schema.String;
    readonly causedBy: Schema.optionalKey<Schema.Number>;
    readonly path: Schema.String;
    readonly instance: Schema.Number;
    readonly component: Schema.String;
    readonly excluded: Schema.optionalKey<Schema.Boolean>;
    readonly owner: Schema.String;
    readonly issued: Schema.Struct<{
        readonly seq: Schema.Number;
        readonly index: Schema.Number;
    }>;
}>, Schema.TaggedStruct<"SubscriptionStarted", {
    readonly seq: Schema.Number;
    readonly at: Schema.Number;
    readonly session: Schema.String;
    readonly causedBy: Schema.optionalKey<Schema.Number>;
    readonly path: Schema.String;
    readonly instance: Schema.Number;
    readonly component: Schema.String;
    readonly excluded: Schema.optionalKey<Schema.Boolean>;
    readonly key: Schema.String;
    readonly name: Schema.String;
    readonly deps: Schema.NullOr<Schema.$Array<Schema.Codec<Schema.Json, Schema.Json, never, never>>>;
}>, Schema.TaggedStruct<"SubscriptionStopped", {
    readonly seq: Schema.Number;
    readonly at: Schema.Number;
    readonly session: Schema.String;
    readonly causedBy: Schema.optionalKey<Schema.Number>;
    readonly path: Schema.String;
    readonly instance: Schema.Number;
    readonly component: Schema.String;
    readonly excluded: Schema.optionalKey<Schema.Boolean>;
    readonly key: Schema.String;
    readonly name: Schema.String;
    readonly deps: Schema.NullOr<Schema.$Array<Schema.Codec<Schema.Json, Schema.Json, never, never>>>;
}>]>;
/**
 * One frame of the Wire.
 *
 * @stability experimental
 * @category Wire
 * @since 0.1.0
 */
export type Wire = typeof Wire.Type;
/**
 * The Wire's form of an entry, without the `Hello` frame.
 *
 * @stability experimental
 * @category Wire
 * @since 0.1.0
 */
export type WireEntry = Exclude<Wire, {
    readonly _tag: "Hello";
}>;
/**
 * A value the encoder sent in place of one it couldn't or mustn't send.
 *
 * @stability experimental
 * @category Wire
 * @since 0.1.0
 */
export type Placeholder = {
    readonly "~unserialisable": string;
} | {
    readonly "~redacted": true;
} | {
    readonly "~truncated": number;
};
/**
 * Whether a JSON value from a Wire frame is a `Placeholder`: an object with
 * one key, `"~unserialisable"` with a string, `"~redacted"` with `true`,
 * or `"~truncated"` with a number.
 *
 * @stability experimental
 * @category Wire
 * @since 0.1.0
 */
export declare const isPlaceholder: (value: unknown) => value is Placeholder;
/**
 * Turns entries into Wire frames.
 *
 * @stability experimental
 * @category Wire
 * @since 0.1.0
 */
export interface Encoder {
    readonly encode: (entry: Entry) => WireEntry;
}
/**
 * Makes an encoder. `onWarning` is called once per component and field the
 * first time its Schema fails to encode a value, which is sent as a
 * placeholder instead.
 *
 * @stability experimental
 * @category Wire
 * @since 0.1.0
 */
export declare const makeEncoder: (options?: {
    readonly maxEntryBytes?: number | undefined;
    readonly onWarning?: ((message: string) => void) | undefined;
}) => Encoder;
/**
 * Encodes a Command by name, group and args. Args and group fields use the
 * Command's `args` Schema, replacing every `Schema.Redacted` with a
 * placeholder. A leaf that fails to encode falls back to structural encoding.
 * An `Interrupt` has `null` args.
 *
 * @stability experimental
 * @category Wire
 * @since 0.1.0
 */
export declare const encodeCommand: (command: Command.Command<any, any>) => typeof CommandWire.Type;
/**
 * Encodes a `$.send` as the owner's name and the message. The
 * message goes through the owner's `receives` Schema the way `encodeArgs`
 * encodes Command args: redacted, with a structural fallback for what doesn't
 * encode.
 *
 * @stability experimental
 * @category Wire
 * @since 0.1.0
 */
export declare const encodeSend: (send: Component.Send) => {
    readonly owner: string;
    readonly message: Schema.Json;
};
/**
 * Returns a schema that encodes `Schema.Redacted` values as
 * `{ "~redacted": true }` and rejects those placeholders on decode.
 * Returns `schema` unchanged if it contains no `Schema.Redacted`.
 *
 * @stability experimental
 * @category Wire
 * @since 0.1.0
 */
export declare const redactSchema: (schema: Schema.Top) => Schema.Top;
/**
 * Encodes any value as JSON, best effort, with the Wire's placeholders for
 * what has no JSON form.
 *
 * @stability experimental
 * @category Wire
 * @since 0.1.0
 */
export declare const structural: (value: unknown, seen?: Set<unknown>) => Schema.Json;
/**
 * Makes a log that encodes entries off the runtime's path. `record` only
 * queues an entry. A fiber in the current Scope takes everything queued,
 * encodes it as Wire frames, and passes the batch to `onBatch`.
 *
 * **Details**
 *
 * The runtime calls `record` on every `update`, so a sink that sends frames
 * somewhere builds on this rather than encode inside `record`. A value whose
 * Schema fails to encode is sent as a placeholder, and a warning is logged
 * the first time per component and field. `maxEntryBytes` caps Models,
 * messages, query results and shared values, as in `makeEncoder`. A batch
 * whose `onBatch` dies is dropped, and an error is logged. Entries
 * recorded once the Scope has closed are dropped.
 *
 * **Example** (Keeping encoded frames in an array)
 *
 * ```ts
 * import { MessageLog } from "@effect/ui"
 * import { Effect, Layer } from "effect"
 *
 * const frames: Array<MessageLog.WireEntry> = []
 *
 * const FramesLog = Layer.effect(
 *   MessageLog.MessageLog,
 *   MessageLog.makeEncoded((batch) => Effect.sync(() => frames.push(...batch)))
 * )
 * ```
 *
 * @stability experimental
 * @category constructors
 * @since 0.1.0
 */
export declare const makeEncoded: (onBatch: (batch: ReadonlyArray<WireEntry>) => Effect.Effect<void>, options?: {
    readonly maxEntryBytes?: number | undefined;
}) => Effect.Effect<MessageLog, never, Scope.Scope>;
/**
 * Streams entries to a devtools process over a WebSocket, as newline-free
 * JSON Wire frames, one per message.
 *
 * **Details**
 *
 * Entries are encoded by `makeEncoded`. The Layer keeps the last `buffer`
 * frames (1,000 by default), which every new connection receives after its
 * `Hello`. It also retains older frames needed to reconstruct mounted
 * instances, their current state, and waiting or running commands. Retained
 * command outcomes prevent completed commands from appearing as waiting.
 * Older history may be missing.
 *
 * Session starts are retained for the lifetime of the layer. An instance
 * releases its retained frames when its `Unmounted` leaves the buffer.
 * Retained frames precede the buffer in sequence order on each connection.
 * A lost connection is retried with backoff, and one warning is logged.
 *
 * @stability experimental
 * @category layers
 * @since 0.1.0
 */
export declare const socket: (url: string, options?: {
    readonly buffer?: number | undefined;
    readonly maxEntryBytes?: number | undefined;
    readonly host?: WireHost | undefined;
}) => Layer.Layer<never, never, Socket.WebSocketConstructor>;
export {};
//# sourceMappingURL=MessageLog.d.ts.map
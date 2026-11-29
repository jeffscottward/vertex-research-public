/**
 * Features are components a parent refers to by service instead of by value,
 * so the implementation can be swapped with a Layer.
 *
 * A feature service holds the contract: the Props and Events Schemas. Model
 * and Message belong to the implementation. The app provides an implementation
 * with `Todos.toLayer(TodoList)`, and a test or storybook provides a fake with
 * `Todos.toLayer(FakeTodos)`. A parent renders it with `Todos.render(h, ...)` and
 * requires `Todos` only: the implementation's requirements are closed where
 * the feature's Layer is built.
 *
 * **Example** (Declaring a feature and providing an implementation)
 *
 * ```ts import.meta.vitest
 * import { Component, Feature, UiSchema } from "@effect/ui"
 * import { Schema } from "effect"
 *
 * const TodosProps = Schema.Struct({ filter: Schema.Literals(["all", "open"]) })
 * const TodosEvents = UiSchema.TaggedEnum({ Counted: { open: Schema.Number } })
 *
 * class Todos extends Feature.Service<Todos>()("Todos", { props: TodosProps, events: TodosEvents }) {}
 *
 * const TodoList = Component.define({
 *   name: "TodoList",
 *   props: TodosProps,
 *   model: Schema.Struct({}),
 *   message: Schema.Never,
 *   events: TodosEvents
 * }).make({
 *   init: () => ({}),
 *   update: ($) => $.model,
 *   view: (h) => h.el("ul")
 * })
 *
 * // The app picks the implementation. A test provides a fake the same way.
 * const TodosLive = Todos.toLayer(TodoList)
 * ```
 *
 * @stability experimental
 * @since 0.1.0
 */
import * as Context from "effect/Context";
import * as Layer from "effect/Layer";
import type * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Schema from "effect/Schema";
import type * as Component from "./Component.ts";
import type * as View from "./View.ts";
/**
 * Identifies a feature service.
 *
 * @stability experimental
 * @category type ids
 * @since 0.1.0
 */
export declare const TypeId: "~@effect/ui/Feature";
/**
 * Identifies a feature service.
 *
 * @stability experimental
 * @category type ids
 * @since 0.1.0
 */
export type TypeId = typeof TypeId;
/**
 * The value behind a feature service: a closed component.
 *
 * **Details**
 *
 * `context` is the Context the feature's Layer was built with, minus `Scope`,
 * which closes the implementation's requirements. It isn't an instance, so
 * Layer memoisation is harmless and every child still gets its own instance,
 * Model and Scope.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface Implementation<in out Props, out Events> {
    readonly component: Component.Mountable<Props, Events>;
    readonly context: Context.Context<never>;
}
/**
 * A feature service class, as returned by `Service`.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export interface Service<in out Self, in out Props, in out Events> extends Context.Key<Self, Implementation<Props, Events>> {
    readonly [TypeId]: {
        readonly name: string;
    };
    /** The Props Schema. The log encodes a feature's props with it, whatever the implementation. */
    readonly props: Schema.Codec<Props, any>;
    /** The Events Schema. */
    readonly events: Schema.Codec<Events, any>;
    /**
     * Declares a child of this feature in a parent's view, from the parent's
     * `h`. The parent requires the service only. `fallback` is required: the
     * service may be building (`Initial`) or failed (`Failure`).
     */
    render<Msg, RF = never>(h: View.HelperBase<Msg, unknown>, options: View.Child.Options<Props, Events, NoInfer<Msg>> & {
        readonly fallback: (result: AsyncResult.Initial<never, unknown> | AsyncResult.Failure<never, unknown>) => View.Content<NoInfer<Msg>, RF>;
        /** A feature takes no slots: its implementation may not declare them, and its parent can't see. */
        readonly slots?: never;
    }): View.Child<Msg, Self | NoInfer<RF>>;
    /**
     * Provides this feature with `component`. The Layer requires whatever the
     * component requires, and closes it where the Layer is built.
     */
    toLayer<R>(component: Component.Mountable<Props, Events, R>): Layer.Layer<Self, never, R>;
}
/**
 * Any feature service.
 *
 * @stability experimental
 * @category models
 * @since 0.1.0
 */
export type Any = Service<any, any, any>;
/**
 * Returns `true` if `u` is a feature service.
 *
 * @stability experimental
 * @category guards
 * @since 0.1.0
 */
export declare const isService: (u: unknown) => u is Any;
/**
 * Declares a feature service from its Props and Events Schemas.
 *
 * **When to use**
 *
 * Use when a piece of UI should be swappable: the app provides the live
 * implementation and a test provides a fake. To load a component from a
 * chunk of its own, use `Component.lazy`.
 *
 * **Details**
 *
 * The class is a `Context.Service` with `props`, `events`, `render` and
 * `toLayer`. `name` is also the path segment of every instance of the
 * feature, so paths don't change when the implementation does. `toLayer(C)`
 * doesn't compile if `C`'s props or events don't fit the contract.
 *
 * **Example** (A feature with a fake for tests)
 *
 * ```ts import.meta.vitest
 * import { Component, Feature } from "@effect/ui"
 * import { Schema } from "effect"
 *
 * class Todos extends Feature.Service<Todos>()("Todos", {
 *   props: Schema.Struct({ filter: Schema.Literals(["all", "open"]) })
 * }) {}
 *
 * const FakeTodos = Component.define({
 *   name: "FakeTodos",
 *   props: Todos.props,
 *   model: Schema.Struct({}),
 *   message: Schema.Never
 * }).make({
 *   init: () => ({}),
 *   update: ($) => $.model,
 *   view: (h) => h.el("p", "no todos")
 * })
 *
 * const TodosFake = Todos.toLayer(FakeTodos)
 * ```
 *
 * @stability experimental
 * @category constructors
 * @since 0.1.0
 */
export declare const Service: <Self>() => <const Name extends string, Props extends Schema.Codec<any, any>, Events extends Schema.Codec<any, any> = Schema.Never>(name: Name, schemas: {
    readonly props: Props;
    readonly events?: Events | undefined;
}) => Context.ServiceClass<Self, `feature/${Name}`, Implementation<Props["Type"], Events["Type"]>> & Service<Self, Props["Type"], Events["Type"]> & {
    readonly props: Props;
    readonly events: Events;
};
//# sourceMappingURL=Feature.d.ts.map
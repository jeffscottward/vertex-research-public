import * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";
import type * as Component from "../../Component.ts";
import type * as Renderer from "../../Renderer.ts";
import type * as Case from "../../testing/Case.ts";
import * as BrowserHost from "../BrowserHost.ts";
import type * as Html from "../Html.ts";
/**
 * Mounts `c` into `container`, sends its messages, and returns the root
 * after the DOM commit. The current Scope owns the mount.
 *
 * **Details**
 *
 * The root starts from the case's `model` when it has one, and the case's
 * `layer` is built in the current Scope and provided around the mount.
 * Messages are sent in order, as with `Play.fromCase`. The Effect waits
 * for the following commit, including a held view transition, but not for
 * in-flight Commands.
 *
 * A full reload starts the case over rather than replaying messages onto
 * a saved Model. In-place hot reload still updates the mounted component.
 *
 * @stability experimental
 * @category constructors
 * @since 0.1.0
 */
export declare const mount: <C extends Case.AnyComponent, R>(c: Case.Case<C, R> & {
    readonly component: BrowserHost.HtmlRoot<ElementsOf<C>>;
}, container: globalThis.Element) => Effect.Effect<Renderer.Root<Component.Model<C>, Component.Message<C>>, never, Exclude<R, Html.Host> | Scope.Scope>;
type ElementsOf<C> = C extends {
    readonly "~V"?: infer V;
} ? V : never;
export {};
//# sourceMappingURL=BrowserCase.d.ts.map
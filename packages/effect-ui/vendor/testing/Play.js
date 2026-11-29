import * as internal from "../internal/play.js";
/**
 * Mounts `component` on `TestHost` with `props`, settles, and returns a
 * cursor over it, for the life of the current Scope.
 *
 * **Details**
 *
 * `props` may be an Effect, such as `Router.props(AppRoute)` under
 * `Router.memory`, as with `TestHost.mount`. The Layers come from the
 * test's environment, `TestHost.layer()` included.
 *
 * When the scope closes with a success, the end check settles once more, so
 * a crash or a query problem after the last step still fails the test, and
 * fails on an ignored interaction nothing acknowledged. Work still asleep on
 * the clock or waiting outside the app doesn't fail it: read
 * `play.root.pending()` to assert on that. When the scope closes with a
 * failure the end check doesn't run.
 *
 * **Gotchas**
 *
 * Provide `TestHost.layer()` beneath the app's Layers, or a step can settle
 * before their fibers have run: see `TestHost.layer`.
 *
 * @stability experimental
 * @category constructors
 * @since 0.1.0
 */
export const make = (component, props) => internal.begin(internal.PlayCursor, "Play", make, {
  component,
  props
});
/**
 * Mounts a `Case` on `TestHost`, sends its messages, settles, and returns
 * a cursor over it, for the life of the current Scope.
 *
 * **Details**
 *
 * The root starts from the case's `model` when it has one, and the case's
 * `layer` is built in the current Scope and provided around the mount.
 * What the case still needs comes from the test's environment. Otherwise it
 * is `make`, end check included.
 *
 * @stability experimental
 * @category constructors
 * @since 0.1.0
 */
export const fromCase = c => internal.begin(internal.PlayCursor, "Play", fromCase, c);

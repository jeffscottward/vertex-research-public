// What: Client-only BrowserHost.mountEffect adapter backed by an explicit Effect v4 Scope.
// Used by: apps/web/src/components/effect-ui/feature-flags-island.ts.
// See: apps/web/src/lib/effect-ui/react-island.tsx, docs/vertex-rebuild/effect-ui-migration.md.
import type { Members } from "@effect/ui/Component";
import { type HtmlRoot, mountEffect } from "@effect/ui/html/BrowserHost";
import type { Elements, Host } from "@effect/ui/html/Html";
import { runFork, runPromise } from "effect/Effect";
import { succeed } from "effect/Exit";
import { close, make, provide } from "effect/Scope";

import type {
  EffectUiIslandMounter,
  EffectUiMountedRoot,
  EffectUiMountOptions,
} from "./react-island.tsx";

type HtmlMountableComponent<
  Name extends string,
  Props,
  Model,
  Msg,
  Events,
  L,
> = Members<Name, Props, Model, Msg, Events, Host, Elements, L> &
  HtmlRoot<Elements>;

/**
 * Wraps an `@effect/ui/html` component into an `EffectUiIslandMounter` that embeds cleanly
 * inside a host page (`head: false`), manages its own Effect v4 `Scope`, and supports
 * synchronous in-place prop updates via `root.setProps`.
 */
export const createBrowserIslandMounter =
  <Name extends string, Props, Model, Msg, Events, L>(
    component: HtmlMountableComponent<Name, Props, Model, Msg, Events, L>
  ): EffectUiIslandMounter<Props, Events> =>
  async (
    container: HTMLElement,
    initialProps: Props,
    options: EffectUiMountOptions<Events>
  ): Promise<EffectUiMountedRoot<Props>> => {
    const scope = await runPromise(make());
    const root = await runPromise(
      mountEffect(component, initialProps, container, {
        head: false,
        key: options.key,
        onEmit: options.onEmit,
      }).pipe(provide(scope))
    );

    return {
      dispose: () => {
        runFork(close(scope, succeed(undefined)));
      },
      setProps: (nextProps: Props) => {
        root.setProps(nextProps);
      },
    };
  };

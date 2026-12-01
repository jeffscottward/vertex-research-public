// What: Client-only React 19 <-> Effect UI island bridge with StrictMode isolation, dynamic loading, and zero-CLS SSR fallback.
// Used by: apps/web/src/components/feature-flags-panel.tsx.
// See: apps/web/src/lib/effect-ui/browser-mounter.ts, docs/vertex-rebuild/effect-ui-migration.md.
"use client";

import { type ReactNode, useEffect, useId, useRef, useState } from "react";

export interface EffectUiMountedRoot<Props> {
  readonly dispose: () => void;
  readonly setProps: (props: Props) => void;
}

export interface EffectUiMountOptions<Events> {
  readonly key: string;
  readonly onEmit: (event: Events) => void;
}

export type EffectUiIslandMounter<Props, Events> = (
  container: HTMLElement,
  initialProps: Props,
  options: EffectUiMountOptions<Events>
) => Promise<EffectUiMountedRoot<Props>>;

export interface EffectUiIslandProps<Props, Events> {
  readonly className?: string;
  /** Dimension-reserved SSR and loading fallback rendered until the client island mounts (prevents CLS). */
  readonly fallback: ReactNode;
  /** Client-only dynamic loader returning the island mounter (keeps Effect UI out of Cloudflare Worker SSR). */
  readonly load: () => Promise<EffectUiIslandMounter<Props, Events>>;
  readonly name: string;
  readonly onEmit: (event: Events) => void;
  readonly props: Props;
}

/**
 * Mounts an @effect/ui component tree inside a React 19 subtree.
 *
 * Lifecycle guarantees:
 * - Dynamic loader runs strictly inside client `useEffect` (never bundled into Worker SSR).
 * - Each mount owns an isolated child `<div>` removed synchronously on cleanup so React 19
 *   StrictMode async teardown from mount #1 can never mutate mount #2's DOM.
 * - Props updated while mounting are reconciled immediately via `setProps(latestPropsRef.current)`.
 * - Stable `onEmit` ref avoids remounting when parent callbacks change identity.
 */
export const EffectUiIsland = <Props, Events>({
  className,
  fallback,
  load,
  name,
  onEmit,
  props,
}: EffectUiIslandProps<Props, Events>) => {
  const reactId = useId();
  const [hostNode, setHostNode] = useState<HTMLDivElement | null>(null);
  const [isMounted, setIsMounted] = useState(false);

  const rootRef = useRef<EffectUiMountedRoot<Props> | null>(null);
  const latestPropsRef = useRef<Props>(props);
  const onEmitRef = useRef(onEmit);
  const mountCounterRef = useRef(0);

  onEmitRef.current = onEmit;

  useEffect(() => {
    latestPropsRef.current = props;
    rootRef.current?.setProps(props);
  }, [props]);

  useEffect(() => {
    if (hostNode === null) return;

    let cancelled = false;
    mountCounterRef.current += 1;
    const key = `${name}-${reactId}-${mountCounterRef.current}`;
    const mountNode = document.createElement("div");
    mountNode.setAttribute("data-effect-ui-mount", name);
    hostNode.append(mountNode);

    const initialProps = latestPropsRef.current;

    void (async () => {
      const mounter = await load();
      if (cancelled) return;
      const mounted = await mounter(mountNode, initialProps, {
        key,
        onEmit: (event) => onEmitRef.current(event),
      });
      if (cancelled) {
        mounted.dispose();
        return;
      }
      rootRef.current = mounted;
      setIsMounted(true);
      if (!Object.is(latestPropsRef.current, initialProps)) {
        mounted.setProps(latestPropsRef.current);
      }
    })();

    return () => {
      cancelled = true;
      const active = rootRef.current;
      rootRef.current = null;
      setIsMounted(false);
      mountNode.remove();
      active?.dispose();
    };
  }, [hostNode, load, name, reactId]);

  return (
    <div
      className={className}
      data-effect-ui-island={name}
      data-effect-ui-state={isMounted ? "mounted" : "loading"}
    >
      {isMounted ? null : fallback}
      <div ref={setHostNode} />
    </div>
  );
};

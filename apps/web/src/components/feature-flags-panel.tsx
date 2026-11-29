// What: Dev/viewer experimental UI feature-flag toggle panel powered by Effect UI (@effect/ui + @effect/ui-kit) and ShadCn theme tokens.
// Used by: apps/web/src/app/(portal)/settings/workspace/page.tsx, apps/web/src/lab/entries/data-settings.tsx.
// Guard: Renders nothing in production when all flags are at their off defaults.
"use client";

import { Badge, cn } from "@darkfactory/ui";
import { FlaskConical } from "lucide-react";
import { useCallback, useMemo } from "react";
import {
  EffectUiIsland,
  type EffectUiIslandMounter,
} from "../lib/effect-ui/react-island.tsx";
import {
  FEATURE_FLAG_REGISTRY,
  FEATURE_FLAGS_QUERY_PARAM,
  type FeatureFlagName,
} from "../lib/feature-flags.ts";
import type {
  FeatureFlagsIslandEvent,
  FeatureFlagsIslandProps,
} from "./effect-ui/feature-flags-island.ts";
import {
  FeatureGate,
  useFeatureFlag,
  useFeatureFlags,
} from "./feature-flags-provider.tsx";

// Browser-only dynamic import: keeps @effect/ui/html/BrowserHost and the Effect UI
// runtime out of the Cloudflare Worker SSR bundle (vite.config.ts sets noDiscovery: true on SSR).
const loadFeatureFlagsIsland = async (): Promise<
  EffectUiIslandMounter<FeatureFlagsIslandProps, FeatureFlagsIslandEvent>
> => {
  const mod = await import("./effect-ui/feature-flags-island.ts");
  return mod.mountFeatureFlagsIsland;
};

/** Dimension-reserved ShadCn card fallback rendered during SSR and before client mount (zero CLS). */
const FeatureFlagsPanelFallback = () => (
  <section
    aria-labelledby="experimental-ui-flags-heading"
    className="min-h-60 min-w-0 overflow-clip rounded-xl border bg-card text-card-foreground shadow-xs"
    data-feature-flags-panel-fallback=""
    data-slot="panel"
  >
    <header
      className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b px-4 py-3"
      data-slot="panel-header"
    >
      <div className="min-w-0 space-y-0.5">
        <h2
          className="font-semibold text-base leading-snug"
          id="experimental-ui-flags-heading"
        >
          Experimental UI flags
        </h2>
        <p className="text-muted-foreground text-sm">
          UI and research views only. Flags default off and never gate
          execution, live orders, arming, or risk settings. Override in this
          browser or via ?{FEATURE_FLAGS_QUERY_PARAM}=&lt;flag&gt;.
        </p>
      </div>
    </header>
    <div className="space-y-3 p-4" data-slot="panel-content">
      <div className="h-10 w-52 rounded-lg bg-muted" />
      <div className="h-16 rounded-md bg-muted/40" />
      <div className="h-16 rounded-md bg-muted/40" />
    </div>
  </section>
);

export interface FeatureFlagsPanelProps {
  readonly className?: string;
  readonly serverPreviewActive?: boolean;
}

export const FeatureFlagsPanel = ({
  className,
  serverPreviewActive = false,
}: FeatureFlagsPanelProps = {}) => {
  const {
    allowClientOverrides,
    clearOverrides,
    localOverrides,
    resolved,
    setOverride,
  } = useFeatureFlags();

  const hasUiPreview = useFeatureFlag("ui-experiments-panel");
  const hasResearchPrototype = useFeatureFlag("research-prototype-slot");
  const hasAnyActiveSmoke = hasUiPreview || hasResearchPrototype;
  const localOverrideCount = Object.keys(localOverrides).length;

  const islandProps = useMemo<FeatureFlagsIslandProps>(
    () => ({
      entries: resolved.map((entry) => {
        const definition = FEATURE_FLAG_REGISTRY[entry.name];
        return {
          area: definition.area,
          description: definition.description,
          enabled: entry.enabled,
          label: definition.label,
          name: entry.name,
          source: entry.source,
        };
      }),
      localOverrideCount,
      queryParam: FEATURE_FLAGS_QUERY_PARAM,
    }),
    [localOverrideCount, resolved]
  );

  const handleIslandEvent = useCallback(
    (event: FeatureFlagsIslandEvent) => {
      if (event._tag === "RequestedReset") {
        clearOverrides();
        return;
      }
      setOverride(event.name as FeatureFlagName, event.enabled);
    },
    [clearOverrides, setOverride]
  );

  if (!(allowClientOverrides || hasAnyActiveSmoke || serverPreviewActive)) {
    return null;
  }

  return (
    <div
      className={cn("space-y-4", className)}
      data-feature-flags-section=""
      {...(serverPreviewActive ? { "data-server-ui-preview": "on" } : {})}
    >
      <FeatureGate flag="ui-experiments-panel">
        <div
          className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-border bg-card px-4 py-3 text-card-foreground"
          data-feature-flag-smoke="ui-experiments-panel"
          role="status"
        >
          <div className="flex min-w-0 items-start gap-2.5">
            <FlaskConical
              aria-hidden="true"
              className="mt-0.5 size-4 shrink-0 text-primary"
            />
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <p className="font-medium text-sm">
                  Experimental UI preview active
                </p>
                <Badge variant="outline">Experimental</Badge>
              </div>
              <p className="text-muted-foreground text-xs">
                Isolated under{" "}
                <code className="font-mono text-foreground">
                  ui-experiments-panel
                </code>
                . Off by default in production; UI and research views only.
              </p>
            </div>
          </div>
        </div>
      </FeatureGate>

      <FeatureGate flag="research-prototype-slot">
        <div
          className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-border bg-card px-4 py-3 text-card-foreground"
          data-feature-flag-smoke="research-prototype-slot"
          role="status"
        >
          <div className="flex min-w-0 items-start gap-2.5">
            <FlaskConical
              aria-hidden="true"
              className="mt-0.5 size-4 shrink-0 text-primary"
            />
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <p className="font-medium text-sm">
                  Research prototype callout active
                </p>
                <Badge variant="secondary">Research</Badge>
              </div>
              <p className="text-muted-foreground text-xs">
                Isolated under{" "}
                <code className="font-mono text-foreground">
                  research-prototype-slot
                </code>
                . Staging slot for read-only research prototypes.
              </p>
            </div>
          </div>
        </div>
      </FeatureGate>

      {allowClientOverrides ? (
        <EffectUiIsland
          fallback={<FeatureFlagsPanelFallback />}
          load={loadFeatureFlagsIsland}
          name="feature-flags-panel"
          onEmit={handleIslandEvent}
          props={islandProps}
        />
      ) : null}
    </div>
  );
};

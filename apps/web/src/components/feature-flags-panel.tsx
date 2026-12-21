// What: Dev/viewer experimental UI feature-flag toggle panel built directly on @darkfactory/ui (shadcn/ui).
// Used by: apps/web/src/app/(portal)/settings/workspace/page.tsx, apps/web/src/lab/entries/data-settings.tsx.
// Guard: Renders nothing in production when all flags are at their off defaults.
"use client";

import { Badge, Button, cn, Panel, Separator } from "@darkfactory/ui";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@darkfactory/ui/client/tabs";
import { FlaskConical, RotateCcw } from "lucide-react";
import { useState } from "react";
import {
  FEATURE_FLAG_REGISTRY,
  FEATURE_FLAGS_QUERY_PARAM,
  type FeatureFlagArea,
  type FeatureFlagName,
  type FeatureFlagSource,
} from "../lib/feature-flags.ts";
import {
  FeatureGate,
  useFeatureFlag,
  useFeatureFlags,
} from "./feature-flags-provider.tsx";

type FeatureFlagAreaFilter = "all" | FeatureFlagArea;

interface FeatureFlagRowEntry {
  readonly area: FeatureFlagArea;
  readonly description: string;
  readonly enabled: boolean;
  readonly label: string;
  readonly name: FeatureFlagName;
  readonly source: FeatureFlagSource;
}

const AREA_LABELS: Readonly<Record<FeatureFlagArea, string>> = Object.freeze({
  research: "Research",
  ui: "UI",
});

const SOURCE_LABELS: Readonly<Record<FeatureFlagSource, string>> =
  Object.freeze({
    default: "Default",
    env: "Environment",
    localStorage: "Browser override",
    query: "Query param",
  });

const AREA_TABS: readonly {
  readonly label: string;
  readonly value: FeatureFlagAreaFilter;
}[] = Object.freeze([
  { label: "All", value: "all" },
  { label: "UI", value: "ui" },
  { label: "Research", value: "research" },
]);

const FeatureFlagSmokeBanner = ({
  badgeLabel,
  badgeVariant,
  description,
  flag,
  heading,
}: {
  readonly badgeLabel: string;
  readonly badgeVariant: "outline" | "secondary";
  readonly description: string;
  readonly flag: FeatureFlagName;
  readonly heading: string;
}) => (
  <FeatureGate flag={flag}>
    <div
      className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-border bg-card px-4 py-3 text-card-foreground"
      data-feature-flag-smoke={flag}
      role="status"
    >
      <div className="flex min-w-0 items-start gap-2.5">
        <FlaskConical
          aria-hidden="true"
          className="mt-0.5 size-4 shrink-0 text-primary"
        />
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <p className="font-medium text-sm">{heading}</p>
            <Badge variant={badgeVariant}>{badgeLabel}</Badge>
          </div>
          <p className="text-muted-foreground text-xs">
            Isolated under{" "}
            <code className="font-mono text-foreground">{flag}</code>.{" "}
            {description}
          </p>
        </div>
      </div>
    </div>
  </FeatureGate>
);

const FeatureFlagRow = ({
  entry,
  onToggle,
}: {
  readonly entry: FeatureFlagRowEntry;
  readonly onToggle: (name: FeatureFlagName, enabled: boolean) => void;
}) => {
  const lockedByQuery = entry.source === "query";
  const labelId = `feature-flag-label-${entry.name}`;
  const noteId = `feature-flag-note-${entry.name}`;

  return (
    <li
      className="flex flex-col gap-3 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between"
      data-feature-flag-row={entry.name}
    >
      <div className="min-w-0 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium text-foreground text-sm" id={labelId}>
            {entry.label}
          </span>
          <Badge variant="secondary">{AREA_LABELS[entry.area]}</Badge>
          <Badge
            data-feature-flag-source={entry.source}
            variant={entry.enabled ? "default" : "outline"}
          >
            {SOURCE_LABELS[entry.source]}
          </Badge>
        </div>
        <p className="text-muted-foreground text-xs">{entry.description}</p>
        <p className="font-mono text-muted-foreground text-xs" id={noteId}>
          {lockedByQuery
            ? `${entry.name} · controlled by ?${FEATURE_FLAGS_QUERY_PARAM}= query param`
            : entry.name}
        </p>
      </div>
      <div className="flex shrink-0 items-center justify-between gap-3 sm:justify-end">
        <span
          className={
            entry.enabled
              ? "font-medium text-foreground text-xs"
              : "font-medium text-muted-foreground text-xs"
          }
          data-feature-flag-state={entry.enabled ? "on" : "off"}
        >
          {entry.enabled ? "On" : "Off"}
        </span>
        <button
          aria-checked={entry.enabled}
          aria-describedby={lockedByQuery ? noteId : undefined}
          aria-labelledby={labelId}
          className="group/switch inline-flex min-h-11 min-w-11 shrink-0 cursor-pointer items-center justify-center rounded-md focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50"
          data-checked={entry.enabled ? "" : undefined}
          data-disabled={lockedByQuery ? "" : undefined}
          data-feature-flag-toggle={entry.name}
          data-unchecked={entry.enabled ? undefined : ""}
          disabled={lockedByQuery}
          name={`feature-flag-${entry.name}`}
          onClick={() => onToggle(entry.name, !entry.enabled)}
          role="switch"
          type="button"
        >
          <span
            aria-hidden="true"
            className={cn(
              "relative inline-flex h-6 w-11 items-center rounded-full border p-0.5 transition-colors duration-fast ease-out",
              entry.enabled
                ? "border-primary bg-primary"
                : "border-border bg-muted"
            )}
          >
            <span
              className={cn(
                "pointer-events-none inline-block size-4 rounded-full shadow-xs transition-transform duration-fast ease-out",
                entry.enabled
                  ? "translate-x-5 bg-primary-foreground"
                  : "translate-x-0 bg-foreground"
              )}
            />
          </span>
        </button>
      </div>
    </li>
  );
};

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

  const [activeArea, setActiveArea] = useState<string>("all");
  const hasUiPreview = useFeatureFlag("ui-experiments-panel");
  const hasResearchPrototype = useFeatureFlag("research-prototype-slot");
  const hasAnyActiveSmoke = hasUiPreview || hasResearchPrototype;
  const localOverrideCount = Object.keys(localOverrides).length;

  if (!(allowClientOverrides || hasAnyActiveSmoke || serverPreviewActive)) {
    return null;
  }

  const entries: readonly FeatureFlagRowEntry[] = resolved.map((entry) => {
    const definition = FEATURE_FLAG_REGISTRY[entry.name];
    return {
      area: definition.area,
      description: definition.description,
      enabled: entry.enabled,
      label: definition.label,
      name: entry.name,
      source: entry.source,
    };
  });

  return (
    <div
      className={cn("space-y-4", className)}
      data-feature-flags-section=""
      {...(serverPreviewActive ? { "data-server-ui-preview": "on" } : {})}
    >
      <FeatureFlagSmokeBanner
        badgeLabel="Experimental"
        badgeVariant="outline"
        description="Off by default in production; UI and research views only."
        flag="ui-experiments-panel"
        heading="Experimental UI preview active"
      />

      <FeatureFlagSmokeBanner
        badgeLabel="Research"
        badgeVariant="secondary"
        description="Staging slot for read-only research prototypes."
        flag="research-prototype-slot"
        heading="Research prototype callout active"
      />

      {allowClientOverrides ? (
        <Panel
          actions={
            localOverrideCount > 0 ? (
              <Button
                data-feature-flags-reset=""
                onClick={clearOverrides}
                size="sm"
                type="button"
                variant="outline"
              >
                <RotateCcw aria-hidden="true" className="size-3.5" />
                <span>Reset overrides</span>
              </Button>
            ) : undefined
          }
          data-feature-flags-panel=""
          description={`UI and research views only. Flags default off and never gate execution, live orders, arming, or risk settings. Override in this browser or via ?${FEATURE_FLAGS_QUERY_PARAM}=<flag>.`}
          flush
          headingId="experimental-ui-flags-heading"
          title="Experimental UI flags"
        >
          <Tabs
            className="gap-3"
            onValueChange={setActiveArea}
            value={activeArea}
          >
            <TabsList
              aria-label="Filter feature flags by area"
              className="mx-4 mt-3"
            >
              {AREA_TABS.map((tab) => (
                <TabsTrigger
                  className="flex-none"
                  data-tab-value={tab.value}
                  key={tab.value}
                  value={tab.value}
                >
                  {tab.label}
                </TabsTrigger>
              ))}
            </TabsList>
            {AREA_TABS.map((tab) => {
              const visible =
                tab.value === "all"
                  ? entries
                  : entries.filter((entry) => entry.area === tab.value);
              return (
                <TabsContent key={tab.value} value={tab.value}>
                  <Separator decorative={false} />
                  <ul className="divide-y divide-border">
                    {visible.map((entry) => (
                      <FeatureFlagRow
                        entry={entry}
                        key={entry.name}
                        onToggle={setOverride}
                      />
                    ))}
                  </ul>
                </TabsContent>
              );
            })}
          </Tabs>
        </Panel>
      ) : null}
    </div>
  );
};

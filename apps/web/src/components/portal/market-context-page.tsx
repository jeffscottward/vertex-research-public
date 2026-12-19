"use client";

// What: the /markets page body: header (status chip from regime + both feeds, Refresh), the unified
// market regime section (QQQ, SPY, IWM, DIA), an optional slot under it (owner market notes and
// the breadth-90 signal card), then volatility (ibkr-monitor) and GEX, macro and macro news
// (market-watch-bot). Read-only public market data.
// Used by: apps/web/src/app/(portal)/markets/page.tsx.
// See: market-regime-section.tsx, market-context-workspace.tsx, market-feeds-workspace.tsx, market-source-status.ts.
import { Button, PageHeader, StatusBadge } from "@darkfactory/ui";
import { Globe, RotateCcw } from "lucide-react";
import Link from "next/link";
import { type ReactNode, useState } from "react";

import {
  type MarketContextGateway,
  MarketContextWorkspace,
} from "./market-context-workspace.tsx";
import {
  type MarketFeedsGateway,
  MarketFeedsWorkspace,
} from "./market-feeds-workspace.tsx";
import { MarketHealthBoard } from "./market-health-board.tsx";
import type { MarketHealthGateway } from "./market-health-client.ts";
import {
  type MarketRegimeGateway,
  MarketRegimeSection,
} from "./market-regime-section.tsx";
import {
  type MarketSourceStatus,
  summarizeMarketStatus,
} from "./market-source-status.ts";
import { SegmentedPills } from "./portal-controls.tsx";

type MarketTab = "health" | "volatility" | "macro" | "news";

const MARKET_TABS = [
  { label: "Market Health", value: "health" },
  { label: "Volatility & Gamma", value: "volatility" },
  { label: "Macro Curves", value: "macro" },
  { label: "Macro News", value: "news" },
] as const;

export interface MarketContextPageProps {
  /** Rendered inside the Volatility & Gamma tab alongside the volatility workspace. */
  readonly belowHeader?: ReactNode;
  readonly contextGateway?: MarketContextGateway;
  readonly feedsGateway?: MarketFeedsGateway;
  readonly healthGateway?: MarketHealthGateway;
  /** Rendered inside the Macro Curves tab (yield curve, VIX term structure, FRED macro). */
  readonly macroCurves?: ReactNode;
  /** Clock for the S&P 500 quote age; the lab passes its fixed time. */
  readonly now?: () => Date;
  readonly regimeGateway?: MarketRegimeGateway;
}

export const MarketContextPage = ({
  belowHeader,
  contextGateway,
  feedsGateway,
  healthGateway,
  macroCurves,
  now,
  regimeGateway,
}: MarketContextPageProps) => {
  const [activeTab, setActiveTab] = useState<MarketTab>("health");
  const [health, setHealth] = useState<MarketSourceStatus>("loading");
  const [regime, setRegime] = useState<MarketSourceStatus>("loading");
  const [volatility, setVolatility] = useState<MarketSourceStatus>("loading");
  const [feeds, setFeeds] = useState<MarketSourceStatus>("loading");
  // Each section reports whether a load (mount, Refresh, timer, Retry) is in flight; all start one.
  const [healthBusy, setHealthBusy] = useState(true);
  const [regimeBusy, setRegimeBusy] = useState(true);
  const [volatilityBusy, setVolatilityBusy] = useState(true);
  const [feedsBusy, setFeedsBusy] = useState(true);
  const [refreshSignal, setRefreshSignal] = useState(0);
  const summary = summarizeMarketStatus([health, regime, volatility, feeds]);
  return (
    <div className="space-y-5" data-slot="sticky-tabs">
      <PageHeader
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button asChild className="min-h-11" size="sm" variant="outline">
              <Link href="/macro" prefetch={false}>
                <Globe aria-hidden="true" className="size-4" />
                Economic dashboard
              </Link>
            </Button>
            <Button
              className="min-h-11"
              disabled={healthBusy || regimeBusy || volatilityBusy || feedsBusy}
              // Each workspace reports its own busy flag when the new load starts and settles; the
              // page does not preset it, so a load that settles before that render cannot leave the
              // button stuck disabled. Late responses are ignored inside each workspace.
              onClick={() => setRefreshSignal((count) => count + 1)}
              variant="secondary"
            >
              <RotateCcw aria-hidden="true" className="size-4" />
              Refresh
            </Button>
          </div>
        }
        description="Volatility, gamma exposure, macro curves and macro news. Public data, refreshed every minute; read-only."
        status={
          <StatusBadge data-market-status={summary.label} status={summary.tone}>
            {summary.label}
          </StatusBadge>
        }
        title="Market context"
      />
      <div
        className="sticky top-(--sticky-tabs-top) z-10 -mx-1 border-border border-b bg-background/95 px-1 py-2 backdrop-blur supports-[backdrop-filter]:bg-background/80"
        data-slot="markets-sticky-tabs"
      >
        <SegmentedPills
          ariaLabel="Market context sections"
          onChange={setActiveTab}
          options={MARKET_TABS}
          value={activeTab}
        />
      </div>
      <div
        className="space-y-6"
        data-market-panel="health"
        hidden={activeTab !== "health"}
      >
        <MarketHealthBoard
          {...(healthGateway === undefined ? {} : { gateway: healthGateway })}
          onBusyChange={setHealthBusy}
          onStatusChange={setHealth}
          refreshSignal={refreshSignal}
        />
        <MarketRegimeSection
          {...(regimeGateway === undefined ? {} : { gateway: regimeGateway })}
          onBusyChange={setRegimeBusy}
          onStatusChange={setRegime}
          refreshSignal={refreshSignal}
        />
      </div>
      <div
        className="space-y-6"
        data-market-panel="volatility"
        hidden={activeTab !== "volatility"}
      >
        <MarketContextWorkspace
          {...(contextGateway === undefined ? {} : { gateway: contextGateway })}
          {...(now === undefined ? {} : { now })}
          onBusyChange={setVolatilityBusy}
          onStatusChange={setVolatility}
          refreshSignal={refreshSignal}
        />
        {belowHeader}
      </div>
      <div
        className="space-y-6"
        data-market-panel="macro"
        hidden={activeTab !== "macro"}
      >
        {macroCurves ?? (
          <p className="rounded-xl border border-border bg-card p-4 text-muted-foreground text-sm">
            Select Volatility &amp; Gamma or Macro News for live feed panels.
          </p>
        )}
      </div>
      <div
        className="space-y-6"
        data-market-panel="news"
        hidden={activeTab !== "news"}
      >
        <MarketFeedsWorkspace
          {...(feedsGateway === undefined ? {} : { gateway: feedsGateway })}
          onBusyChange={setFeedsBusy}
          onStatusChange={setFeeds}
          refreshSignal={refreshSignal}
        />
      </div>
    </div>
  );
};

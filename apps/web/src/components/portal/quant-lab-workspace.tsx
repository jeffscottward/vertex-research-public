"use client";
// What: the Quant lab master-detail calculator workbench + interactive charts + US Treasury yield curve + Quant Roadmap & LSE coverage.
// Used by: apps/web/src/app/(portal)/quant-lab/page.tsx.
// See: apps/web/src/features/quant-lab/calculators.ts; docs/vertex-rebuild/quant-roadmap-integration.md.
import {
  Badge,
  Button,
  Input,
  Label,
  PageHeader,
  Panel,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Textarea,
} from "@darkfactory/ui";
import Link from "next/link";
import { useEffect, useState } from "react";

import { createBrowserOpenbbGateway } from "../../features/openbb/gateway.ts";
import {
  CALCULATORS,
  type Calculator,
  defaultValues,
  runCalculator,
} from "../../features/quant-lab/calculators.ts";
import { buildQuantLabChartModel } from "../../features/quant-lab/chart-models.ts";
import {
  LSE_TOOLS,
  type ToolHome,
} from "../../features/quant-lab/inventory.ts";
import { QUANT_ROADMAP_COVERAGE } from "../../features/quant-lab/roadmap-inventory.ts";
import { GapperTriage } from "./gapper-triage.tsx";
import { IntradayPlanner } from "./intraday-planner.tsx";
import {
  createBrowserIntradayPlannerGateway,
  type IntradayPlannerGateway,
} from "./intraday-planner-client.ts";
import { QuantLabChart } from "./quant-lab-charts.tsx";
import {
  QuantLabYieldCurve,
  type YieldCurveGateway,
} from "./quant-lab-yield-curve.tsx";

const FOUNDATIONS_SECTIONS: Readonly<Record<string, true>> = {
  "expected-value": true,
  "fat-tails": true,
  "random-walk": true,
  returns: true,
  "time-value": true,
  "volatility-drag": true,
};
const RISK_PORTFOLIO_SECTIONS: Readonly<Record<string, true>> = {
  "capm-regression": true,
  correlation: true,
  "delta-neutral-hedge": true,
  diversification: true,
  drawdown: true,
  frontier: true,
  "monte-carlo": true,
  "option-scaling-plan": true,
  ratios: true,
  "risk-parity": true,
  "roadmap-report": true,
  sizing: true,
  "tail-hedge-compare": true,
  "value-at-risk": true,
};
const STATS_VALIDATION_SECTIONS: Readonly<Record<string, true>> = {
  autocorrelation: true,
  garch: true,
  "hypothesis-test": true,
  kalman: true,
  "model-evaluation": true,
  overfitting: true,
  stationarity: true,
  "walk-forward": true,
};

type SidebarGroup = Readonly<{
  heading: string;
  items: readonly Readonly<{ id: string; label: string }>[];
}>;

const SIDEBAR_GROUPS: readonly SidebarGroup[] = [
  {
    heading: "Risk & Portfolio",
    items: CALCULATORS.filter(
      (c) => RISK_PORTFOLIO_SECTIONS[c.section] === true
    ).map((c) => ({ id: c.section, label: c.title })),
  },
  {
    heading: "Foundations & Chance",
    items: CALCULATORS.filter(
      (c) => FOUNDATIONS_SECTIONS[c.section] === true
    ).map((c) => ({ id: c.section, label: c.title })),
  },
  {
    heading: "Statistics & Validation",
    items: CALCULATORS.filter(
      (c) => STATS_VALIDATION_SECTIONS[c.section] === true
    ).map((c) => ({ id: c.section, label: c.title })),
  },
  {
    heading: "Pricing & Macro",
    items: [
      ...CALCULATORS.filter(
        (c) =>
          !(
            FOUNDATIONS_SECTIONS[c.section] === true ||
            RISK_PORTFOLIO_SECTIONS[c.section] === true ||
            STATS_VALIDATION_SECTIONS[c.section] === true
          )
      ).map((c) => ({ id: c.section, label: c.title })),
      { id: "yield-curve", label: "US Treasury yield curve" },
    ],
  },
  {
    heading: "Intraday",
    items: [
      { id: "gap-orb-planner", label: "Gap-fill and ORB planner" },
      { id: "gapper-triage", label: "Gapper catalyst triage" },
    ],
  },
  {
    heading: "Reference",
    items: [
      { id: "roadmap-coverage", label: "Quant Roadmap coverage" },
      { id: "coverage", label: "London Strategic Edge coverage" },
    ],
  },
];

const ALL_VIEW_IDS = new Set([
  ...CALCULATORS.map((c) => c.section),
  "yield-curve",
  "gap-orb-planner",
  "gapper-triage",
  "roadmap-coverage",
  "coverage",
]);

const CalculatorPanel = ({
  calculator,
}: {
  readonly calculator: Calculator;
}) => {
  const [values, setValues] = useState(() => defaultValues(calculator));
  const outcome = runCalculator(calculator, values);
  const chartModel = outcome.ok
    ? buildQuantLabChartModel(calculator.section, values)
    : null;
  const headingId = `quant-lab-${calculator.section}`;
  const summaryTiles = outcome.ok ? outcome.rows.slice(0, 3) : [];
  return (
    <section
      aria-labelledby={headingId}
      className="space-y-4"
      data-section={calculator.section}
      id={calculator.section}
    >
      <div className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-border bg-card px-4 py-3">
        <div>
          <h2
            className="font-semibold text-base text-foreground"
            id={headingId}
          >
            {calculator.title}
          </h2>
          <p className="text-muted-foreground text-xs">
            {calculator.description}
          </p>
        </div>
        <Button
          onClick={() => setValues(defaultValues(calculator))}
          size="sm"
          type="button"
          variant="outline"
        >
          Reset defaults
        </Button>
      </div>

      {summaryTiles.length === 0 ? null : (
        <dl className="grid gap-3 sm:grid-cols-3">
          {summaryTiles.map((tile) => (
            <div
              className="rounded-xl border border-border bg-card px-4 py-3"
              key={tile.label}
            >
              <dt className="text-muted-foreground text-xs">{tile.label}</dt>
              <dd className="mt-1 break-words font-mono font-semibold text-foreground text-lg tabular-nums">
                {tile.value}
              </dd>
            </div>
          ))}
        </dl>
      )}

      <div className="grid gap-4 xl:grid-cols-[minmax(0,22rem)_minmax(0,1fr)] xl:items-start">
        <div className="rounded-xl border border-border bg-card p-4">
          <h3 className="mb-3 font-medium text-foreground text-sm">Inputs</h3>
          <div className="grid gap-3 sm:grid-cols-2">
            {calculator.fields.map((f) => {
              const id = `${calculator.section}-${f.key}`;
              const hintId = `${id}-hint`;
              const describedBy =
                f.hint === undefined ? {} : { "aria-describedby": hintId };
              const update = (value: string) =>
                setValues((current) => ({ ...current, [f.key]: value }));
              return (
                <div
                  className={
                    f.kind === "series"
                      ? "grid gap-1.5 sm:col-span-2"
                      : "grid gap-1.5"
                  }
                  key={f.key}
                >
                  <Label htmlFor={id}>{f.label}</Label>
                  {f.kind === "series" ? (
                    <Textarea
                      className="min-h-24 font-mono text-xs"
                      {...describedBy}
                      id={id}
                      onChange={(event) => update(event.target.value)}
                      value={values[f.key]}
                    />
                  ) : (
                    <Input
                      className="font-mono tabular-nums"
                      {...describedBy}
                      id={id}
                      inputMode="decimal"
                      onChange={(event) => update(event.target.value)}
                      value={values[f.key]}
                    />
                  )}
                  {f.hint === undefined ? null : (
                    <p className="text-muted-foreground text-xs" id={hintId}>
                      {f.hint}
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        <div className="min-w-0 space-y-4">
          <QuantLabChart model={chartModel} />
          <div className="rounded-xl border border-border bg-card p-4">
            <div role="status">
              {outcome.ok ? null : (
                <p className="rounded-md border border-destructive-border bg-destructive-subtle px-3 py-2 text-destructive text-sm">
                  {outcome.message}
                </p>
              )}
            </div>
            {outcome.ok ? (
              <dl className="grid gap-2 text-sm" data-slot="quant-lab-results">
                {outcome.rows.map((r) => (
                  <div
                    className="grid gap-0.5 rounded-md border border-border bg-background/50 px-3 py-2 sm:grid-cols-[minmax(0,13rem)_minmax(0,1fr)] sm:gap-3"
                    key={r.label}
                  >
                    <dt className="text-muted-foreground">{r.label}</dt>
                    <dd className="break-words font-medium font-mono tabular-nums">
                      {r.value}
                    </dd>
                  </div>
                ))}
              </dl>
            ) : null}
          </div>
        </div>
      </div>
    </section>
  );
};

const homeCell = (home: ToolHome, onSelect: (section: string) => void) => {
  if (home.kind === "quant-lab") {
    return (
      <a
        className="underline underline-offset-4"
        href={`#${home.section}`}
        onClick={(event) => {
          event.preventDefault();
          onSelect(home.section);
        }}
      >
        Quant lab
      </a>
    );
  }
  if (home.kind === "vertex") {
    return (
      <Link
        className="underline underline-offset-4"
        href={home.href}
        prefetch={false}
      >
        {home.href}
      </Link>
    );
  }
  if (home.kind === "not-rebuilt") {
    return (
      <span className="text-muted-foreground">Not rebuilt: {home.note}</span>
    );
  }
  return <span className="text-muted-foreground">Data gap: {home.note}</span>;
};

const systemNow = () => new Date();

export const QuantLabWorkspace = ({
  gateway: supplied,
  now = systemNow,
  planner: suppliedPlanner,
}: Readonly<{
  gateway?: YieldCurveGateway;
  now?: () => Date;
  planner?: IntradayPlannerGateway;
}>) => {
  const [planner] = useState(
    () => suppliedPlanner ?? createBrowserIntradayPlannerGateway()
  );
  const [gateway] = useState(() => supplied ?? createBrowserOpenbbGateway());
  const [activeId, setActiveId] = useState<string>(
    () => (CALCULATORS[0] as Calculator).section
  );
  const [query, setQuery] = useState("");
  useEffect(() => {
    const hash = window.location.hash.replace(/^#/u, "");
    if (ALL_VIEW_IDS.has(hash)) {
      setActiveId(hash);
    }
  }, []);
  const activeCalculator = CALCULATORS.find((c) => c.section === activeId);
  const normalizedQuery = query.trim().toLowerCase();
  const visibleGroups =
    normalizedQuery === ""
      ? SIDEBAR_GROUPS
      : SIDEBAR_GROUPS.map((group) => ({
          ...group,
          items: group.items.filter(
            (item) =>
              item.label.toLowerCase().includes(normalizedQuery) ||
              item.id.toLowerCase().includes(normalizedQuery)
          ),
        })).filter((group) => group.items.length > 0);

  return (
    <div className="space-y-4">
      <PageHeader
        description="Interactive research calculators and charts covering the 25-chapter Quantitative Finance Roadmap, portfolio risk reports, options pricing, time series, and the US Treasury yield curve. Local research math for defined-risk options workflows; nothing reads accounts, opens shares, or places orders."
        title="Quant lab"
      />
      <div className="grid gap-6 lg:grid-cols-[17rem_minmax(0,1fr)] lg:items-start">
        <nav
          aria-label="Quant lab calculators"
          className="space-y-4 rounded-xl border border-border bg-card p-3"
        >
          <div className="flex items-center justify-between px-2">
            <span className="font-semibold text-foreground text-xs">
              Calculators ({CALCULATORS.length + 1})
            </span>
            <Badge variant="outline">Local Math</Badge>
          </div>
          <div className="px-1">
            <Label className="sr-only" htmlFor="quant-lab-filter">
              Filter calculators
            </Label>
            <Input
              aria-label="Filter calculators"
              className="min-h-11 text-xs"
              id="quant-lab-filter"
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Filter calculators…"
              type="search"
              value={query}
            />
          </div>
          {visibleGroups.length === 0 ? (
            <p className="px-2 text-muted-foreground text-xs">
              No calculators match “{query}”.
            </p>
          ) : (
            visibleGroups.map((group) => (
              <div className="space-y-1" key={group.heading}>
                <p className="px-2 font-semibold text-[11px] text-muted-foreground uppercase tracking-wider">
                  {group.heading}
                </p>
                <ul className="list-none space-y-0.5 p-0">
                  {group.items.map((item) => {
                    const selected = item.id === activeId;
                    return (
                      <li key={item.id}>
                        <button
                          aria-current={selected ? "page" : undefined}
                          className={`flex min-h-11 w-full items-center justify-between rounded-md border px-2.5 text-left text-sm transition-colors focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 ${
                            selected
                              ? "border-primary-border bg-primary-subtle font-medium text-primary-subtle-foreground"
                              : "border-transparent text-muted-foreground hover:bg-muted hover:text-foreground"
                          }`}
                          data-calculator-nav={item.id}
                          onClick={() => setActiveId(item.id)}
                          type="button"
                        >
                          <span className="truncate">{item.label}</span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))
          )}
        </nav>

        <div className="min-w-0">
          {activeCalculator === undefined ? null : (
            <CalculatorPanel
              calculator={activeCalculator}
              key={activeCalculator.section}
            />
          )}
          {activeId === "yield-curve" ? (
            <QuantLabYieldCurve gateway={gateway} now={now} />
          ) : null}
          {activeId === "gap-orb-planner" ? (
            <IntradayPlanner gateway={planner} />
          ) : null}
          {activeId === "gapper-triage" ? (
            <GapperTriage gateway={planner} />
          ) : null}
          {activeId === "roadmap-coverage" ? (
            <Panel
              description="Every topic from the 25-chapter Quantitative Finance Roadmap plus the multi-sleeve portfolio risk report mapped to its interactive Quant Lab calculator, chart, and companion Vertex Research page."
              flush
              headingId="quant-lab-roadmap-coverage"
              title="Quant Roadmap coverage"
            >
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Area</TableHead>
                    <TableHead>Ch</TableHead>
                    <TableHead>Topic</TableHead>
                    <TableHead>Interactive chart</TableHead>
                    <TableHead>Quant lab</TableHead>
                    <TableHead>Companion</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {QUANT_ROADMAP_COVERAGE.map((row) => (
                    <TableRow key={`${row.chapter}-${row.topic}`}>
                      <TableCell className="whitespace-normal text-xs">
                        {row.area}
                      </TableCell>
                      <TableCell className="font-mono text-xs">
                        {row.chapter}
                      </TableCell>
                      <TableCell className="whitespace-normal">
                        {row.topic}
                      </TableCell>
                      <TableCell className="whitespace-normal text-muted-foreground text-xs">
                        {row.chartLabel}
                      </TableCell>
                      <TableCell>
                        <a
                          className="underline underline-offset-4"
                          href={`#${row.section}`}
                          onClick={(event) => {
                            event.preventDefault();
                            setActiveId(row.section);
                          }}
                        >
                          Open tool
                        </a>
                      </TableCell>
                      <TableCell>
                        <Link
                          className="underline underline-offset-4"
                          href={row.vertexCompanion}
                          prefetch={false}
                        >
                          {row.vertexCompanion}
                        </Link>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </Panel>
          ) : null}
          {activeId === "coverage" ? (
            <Panel
              description="Every public tool found on londonstrategicedge.com (scraped 2026-11-28) and where it lives in Vertex."
              flush
              headingId="quant-lab-coverage"
              title="London Strategic Edge coverage"
            >
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>LSE tool</TableHead>
                    <TableHead>LSE path</TableHead>
                    <TableHead>In Vertex</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {LSE_TOOLS.map((t) => (
                    <TableRow key={t.lsePath}>
                      <TableCell>{t.name}</TableCell>
                      <TableCell className="font-mono text-xs">
                        {t.lsePath}
                      </TableCell>
                      <TableCell className="whitespace-normal">
                        {homeCell(t.home, setActiveId)}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </Panel>
          ) : null}
        </div>
      </div>
    </div>
  );
};

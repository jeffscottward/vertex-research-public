"use client";
// What: the Quant lab master-detail calculator workbench + US Treasury yield curve + LSE coverage.
// Used by: apps/web/src/app/(portal)/quant-lab/page.tsx.
// See: apps/web/src/features/quant-lab/calculators.ts; docs/vertex-rebuild/londonstrategicedge-tools.md.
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
import {
  LSE_TOOLS,
  type ToolHome,
} from "../../features/quant-lab/inventory.ts";
import {
  QuantLabYieldCurve,
  type YieldCurveGateway,
} from "./quant-lab-yield-curve.tsx";

const RISK_SECTIONS: Readonly<Record<string, true>> = {
  correlation: true,
  drawdown: true,
  frontier: true,
  ratios: true,
  "risk-parity": true,
  sizing: true,
  "value-at-risk": true,
};
const TIME_SERIES_SECTIONS: Readonly<Record<string, true>> = {
  garch: true,
  kalman: true,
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
    items: CALCULATORS.filter((c) => RISK_SECTIONS[c.section] === true).map(
      (c) => ({
        id: c.section,
        label: c.title,
      })
    ),
  },
  {
    heading: "Time Series",
    items: CALCULATORS.filter(
      (c) => TIME_SERIES_SECTIONS[c.section] === true
    ).map((c) => ({ id: c.section, label: c.title })),
  },
  {
    heading: "Options & Macro",
    items: [
      ...CALCULATORS.filter(
        (c) =>
          !(
            RISK_SECTIONS[c.section] === true ||
            TIME_SERIES_SECTIONS[c.section] === true
          )
      ).map((c) => ({ id: c.section, label: c.title })),
      { id: "yield-curve", label: "US Treasury yield curve" },
    ],
  },
  {
    heading: "Reference",
    items: [{ id: "coverage", label: "London Strategic Edge coverage" }],
  },
];

const ALL_VIEW_IDS = new Set([
  ...CALCULATORS.map((c) => c.section),
  "yield-curve",
  "coverage",
]);

const CHART_W = 540;
const CHART_H = 190;

const parseSeriesNumbers = (raw: string): number[] =>
  raw
    .split(/[\s,;]+/u)
    .map((token) => token.trim())
    .filter((token) => token !== "")
    .map((token) =>
      token.endsWith("%") ? Number(token.slice(0, -1)) / 100 : Number(token)
    )
    .filter((n) => Number.isFinite(n));

const CalculatorChart = ({
  calculator,
  values,
}: Readonly<{
  calculator: Calculator;
  values: Readonly<Record<string, string>>;
}>) => {
  const seriesField = calculator.fields.find((f) => f.kind === "series");
  if (seriesField === undefined) {
    return null;
  }
  const numbers = parseSeriesNumbers(values[seriesField.key] as string);
  if (numbers.length < 3) {
    return null;
  }
  const minVal = Math.min(...numbers);
  const maxVal = Math.max(...numbers);
  const span = Math.max(1e-9, maxVal - minVal);
  const bins = 8;
  const counts = Array.from({ length: bins }, () => 0);
  for (const val of numbers) {
    const idx = Math.min(bins - 1, Math.floor(((val - minVal) / span) * bins));
    counts[idx] = (counts[idx] as number) + 1;
  }
  const maxCount = Math.max(1, ...counts);
  const stepX = CHART_W / (bins - 1);
  const points = counts.map((count, idx) => ({
    x: Number((idx * stepX).toFixed(1)),
    y: Number((CHART_H - 18 - (count / maxCount) * (CHART_H - 36)).toFixed(1)),
  }));
  const line = points
    .map((p, idx) => `${idx === 0 ? "M" : "L"}${p.x},${p.y}`)
    .join(" ");
  const area = `${line} L${CHART_W},${CHART_H - 18} L0,${CHART_H - 18} Z`;
  const tailPoints = points.slice(0, 3);
  const tailLine = tailPoints
    .map((p, idx) => `${idx === 0 ? "M" : "L"}${p.x},${p.y}`)
    .join(" ");
  const tailEnd = tailPoints.at(-1) as { x: number; y: number };
  const tailArea = `${tailLine} L${tailEnd.x},${CHART_H - 18} L0,${CHART_H - 18} Z`;

  return (
    <div className="rounded-xl border border-border bg-card p-4">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs">
        <span className="font-medium text-foreground">
          {seriesField.label} Distribution
        </span>
        <span className="font-mono text-muted-foreground tabular-nums">
          n={numbers.length} · min {minVal.toFixed(3)} · max {maxVal.toFixed(3)}
        </span>
      </div>
      <svg
        aria-label={`${calculator.title} distribution chart`}
        className="h-auto w-full rounded-md border border-border/60 bg-background"
        role="img"
        viewBox={`0 0 ${CHART_W} ${CHART_H}`}
      >
        {[0.25, 0.5, 0.75].map((fraction) => (
          <line
            key={fraction}
            stroke="var(--border)"
            strokeDasharray="4 4"
            strokeWidth={1}
            x1={0}
            x2={CHART_W}
            y1={(CHART_H - 18) * fraction}
            y2={(CHART_H - 18) * fraction}
          />
        ))}
        <path d={area} fill="var(--info)" fillOpacity={0.16} />
        <path d={line} fill="none" stroke="var(--info)" strokeWidth={2} />
        <path d={tailArea} fill="var(--destructive)" fillOpacity={0.28} />
        <path
          d={tailLine}
          fill="none"
          stroke="var(--destructive)"
          strokeWidth={2}
        />
      </svg>
    </div>
  );
};

const CalculatorPanel = ({
  calculator,
}: {
  readonly calculator: Calculator;
}) => {
  const [values, setValues] = useState(() => defaultValues(calculator));
  const outcome = runCalculator(calculator, values);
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
          <CalculatorChart calculator={calculator} values={values} />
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
}: Readonly<{ gateway?: YieldCurveGateway; now?: () => Date }>) => {
  const [gateway] = useState(() => supplied ?? createBrowserOpenbbGateway());
  const [activeId, setActiveId] = useState<string>(
    () => (CALCULATORS[0] as Calculator).section
  );
  useEffect(() => {
    const hash = window.location.hash.replace(/^#/u, "");
    if (ALL_VIEW_IDS.has(hash)) {
      setActiveId(hash);
    }
  }, []);
  const activeCalculator = CALCULATORS.find((c) => c.section === activeId);

  return (
    <div className="space-y-4">
      <PageHeader
        description="Research calculators for risk, portfolios, time series, options theory and model checks, plus the US Treasury yield curve from stored OpenBB fed-rates data. Calculator math runs in your browser; nothing reads accounts or places orders."
        title="Quant lab"
      />
      <div className="grid gap-6 lg:grid-cols-[16rem_minmax(0,1fr)] lg:items-start">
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
          {SIDEBAR_GROUPS.map((group) => (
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
          ))}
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

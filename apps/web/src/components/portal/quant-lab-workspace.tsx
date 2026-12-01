"use client";
// What: the Quant lab page body: one panel per calculator (live results as you type) and the London Strategic Edge coverage table.
// Used by: apps/web/src/app/(portal)/quant-lab/page.tsx.
// See: apps/web/src/features/quant-lab/calculators.ts; docs/vertex-rebuild/londonstrategicedge-tools.md.
import {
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
import { useState } from "react";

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

const CalculatorPanel = ({
  calculator,
}: {
  readonly calculator: Calculator;
}) => {
  const [values, setValues] = useState(() => defaultValues(calculator));
  const outcome = runCalculator(calculator, values);
  const headingId = `quant-lab-${calculator.section}`;
  return (
    <Panel
      data-section={calculator.section}
      description={calculator.description}
      headingId={headingId}
      id={calculator.section}
      title={calculator.title}
    >
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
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
                    className="min-h-20 font-mono text-xs"
                    {...describedBy}
                    id={id}
                    onChange={(event) => update(event.target.value)}
                    value={values[f.key]}
                  />
                ) : (
                  <Input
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
        <div>
          <div role="status">
            {outcome.ok ? null : (
              <p className="rounded-md border border-destructive/50 px-3 py-2 text-sm">
                {outcome.message}
              </p>
            )}
          </div>
          {outcome.ok ? (
            <dl className="grid gap-2 text-sm" data-slot="quant-lab-results">
              {outcome.rows.map((r) => (
                <div
                  className="grid gap-0.5 rounded-md border px-3 py-2 sm:grid-cols-[minmax(0,12rem)_minmax(0,1fr)] sm:gap-3"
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
    </Panel>
  );
};

const homeCell = (home: ToolHome) => {
  if (home.kind === "quant-lab") {
    return (
      <a className="underline underline-offset-4" href={`#${home.section}`}>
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

const NAV_LINK_CLASS =
  "inline-flex min-h-11 items-center rounded-md border px-3 text-sm hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring/50";

const systemNow = () => new Date();

export const QuantLabWorkspace = ({
  gateway: supplied,
  now = systemNow,
}: Readonly<{ gateway?: YieldCurveGateway; now?: () => Date }>) => {
  const [gateway] = useState(() => supplied ?? createBrowserOpenbbGateway());
  return (
    <div className="space-y-6">
      <PageHeader
        description="Research calculators for risk, portfolios, time series, options theory and model checks, plus the US Treasury yield curve from stored OpenBB fed-rates data. Calculator math runs in your browser; nothing reads accounts or places orders."
        title="Quant lab"
      />
      <nav aria-label="Quant lab calculators">
        <ul className="flex list-none flex-wrap gap-2 p-0">
          {CALCULATORS.map((c) => (
            <li key={c.section}>
              <a className={NAV_LINK_CLASS} href={`#${c.section}`}>
                {c.title}
              </a>
            </li>
          ))}
          <li>
            <a className={NAV_LINK_CLASS} href="#yield-curve">
              US Treasury yield curve
            </a>
          </li>
        </ul>
      </nav>
      {CALCULATORS.map((c) => (
        <CalculatorPanel calculator={c} key={c.section} />
      ))}
      <QuantLabYieldCurve gateway={gateway} now={now} />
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
                <TableCell className="font-mono text-xs">{t.lsePath}</TableCell>
                <TableCell className="whitespace-normal">
                  {homeCell(t.home)}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Panel>
    </div>
  );
};

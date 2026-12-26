"use client";

// What: "Fill costs" on /journal: spread, slippage and markout of the owner's option orders per
// symbol and structure (orderCosts.report). Read-only; formulas: docs/order-costs.md.
import {
  createApiClient,
  ORDER_COST_SMALL_SAMPLE,
  type OrderCostGroup,
  type OrderCostMarkout,
  type OrderCostReport,
} from "@darkfactory/api";
import {
  Button,
  EmptyState,
  Panel,
  Skeleton,
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TableScroll,
} from "@darkfactory/ui";
import { Scale } from "lucide-react";
import { useState } from "react";

import { describeApiFailure } from "./api-failure.ts";
import { newYorkText } from "./intraday-planner-format.ts";
import { useLoadOnce } from "./trade-journal-client.ts";
import {
  formatMoney,
  formatNumber,
  pnlTextClass,
} from "./trade-journal-model.ts";

const DAYS = 90;

const EXCLUDED_REASONS: Readonly<
  Record<keyof OrderCostReport["coverage"]["excludedOrders"], string>
> = {
  crossed: "bid above ask",
  missing: "no quote saved",
  oneSided: "no bid or no ask",
  stale: "quote older than 2 minutes",
  unevenLegs: "combo filled unevenly",
};

const PER_SHARE = new Intl.NumberFormat("en-US", {
  maximumFractionDigits: 3,
  minimumFractionDigits: 2,
  signDisplay: "negative",
});
const SIGNED_PER_SHARE = new Intl.NumberFormat("en-US", {
  maximumFractionDigits: 3,
  minimumFractionDigits: 2,
  signDisplay: "exceptZero",
});

const plural = (value: number, noun: string): string =>
  `${formatNumber(value)} ${noun}${value === 1 ? "" : "s"}`;

/** Orders that are not measured, by reason: "3 no quote saved, 1 bid above ask". */
const excludedText = (
  excluded: OrderCostReport["coverage"]["excludedOrders"]
): string =>
  Object.entries(EXCLUDED_REASONS)
    .map(([reason, text]) => ({
      count: excluded[reason as keyof typeof excluded],
      text,
    }))
    .filter(({ count }) => count > 0)
    .map(({ count, text }) => `${count} ${text}`)
    .join(", ");

const Coverage = ({ report }: Readonly<{ report: OrderCostReport }>) => {
  const { coverage } = report;
  const excluded = excludedText(coverage.excludedOrders);
  return (
    <ul
      className="space-y-1 px-4 py-3 text-muted-foreground text-sm"
      data-order-costs="coverage"
    >
      <li>
        <span className="text-foreground">
          {coverage.ordersMeasured} of{" "}
          {plural(coverage.ordersWithFills, "filled order")} measured
        </span>{" "}
        ({coverage.fillsMeasured} of {plural(coverage.fills, "fill")})
      </li>
      <li>
        {plural(coverage.fillsWithoutUsableQuote, "fill")} without a usable
        quote
      </li>
      {excluded === "" ? null : <li>Orders not measured: {excluded}</li>}
      <li>
        {plural(coverage.ordersWithoutFill, "sent order")} with no fill stored
        (open, cancelled, expired, not taken, or the fill was not read)
      </li>
      {report.lastFillStoredAt === null ? null : (
        <li>
          Last fill stored {newYorkText(new Date(report.lastFillStoredAt))}
        </li>
      )}
    </ul>
  );
};

const MarkoutCell = ({ markout }: Readonly<{ markout: OrderCostMarkout }>) => (
  <TableCell numeric>
    {markout.average === null ? (
      <span className="text-muted-foreground">No mark</span>
    ) : (
      <>
        <span className={pnlTextClass(markout.average)}>
          {SIGNED_PER_SHARE.format(markout.average)}
        </span>
        <Detail>{plural(markout.orders, "order")}</Detail>
      </>
    )}
  </TableCell>
);

const Detail = ({ children }: Readonly<{ children: React.ReactNode }>) => (
  <span className="block text-muted-foreground text-xs">{children}</span>
);

const GroupRow = ({ group }: Readonly<{ group: OrderCostGroup }>) => (
  <TableRow data-order-costs-group={`${group.symbol} ${group.structure}`}>
    <TableCell>
      {group.symbol}
      <Detail>{group.structure}</Detail>
    </TableCell>
    <TableCell numeric>{formatMoney(group.costUsd)}</TableCell>
    <TableCell numeric>
      {group.orders}
      <Detail>{plural(group.fills, "fill")}</Detail>
      {group.orders < ORDER_COST_SMALL_SAMPLE ? (
        <Detail>Small sample</Detail>
      ) : null}
      {group.restedOrders > 0 ? (
        <Detail>{group.restedOrders} filled late</Detail>
      ) : null}
    </TableCell>
    <TableCell numeric>
      {PER_SHARE.format(group.quotedSpread)}
      <Detail>{formatNumber(group.quoteAgeSeconds)} s old</Detail>
    </TableCell>
    <TableCell numeric>
      {PER_SHARE.format(group.effectiveSpread)}
      {group.quotedSpreadPaidPct === null ? null : (
        <Detail>{Math.round(group.quotedSpreadPaidPct)}% of quoted</Detail>
      )}
    </TableCell>
    <TableCell numeric>{SIGNED_PER_SHARE.format(group.slippage)}</TableCell>
    <MarkoutCell markout={group.markout30m} />
    <MarkoutCell markout={group.markout1d} />
  </TableRow>
);

const GroupTable = ({
  groups,
}: Readonly<{ groups: readonly OrderCostGroup[] }>) => (
  <TableScroll label="Fill costs by symbol and structure" minWidth="54rem">
    <Table className="text-sm">
      <TableCaption className="sr-only">
        Fill costs by symbol and structure, highest cost first
      </TableCaption>
      <TableHeader>
        <TableRow>
          <TableHead>Symbol</TableHead>
          <TableHead numeric>Cost</TableHead>
          <TableHead numeric>Orders</TableHead>
          <TableHead numeric>Quoted spread</TableHead>
          <TableHead numeric>Effective spread</TableHead>
          <TableHead numeric>Slippage</TableHead>
          <TableHead numeric>Markout 30 min</TableHead>
          <TableHead numeric>Markout 1 day</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {groups.map((group) => (
          <GroupRow group={group} key={`${group.symbol}|${group.structure}`} />
        ))}
      </TableBody>
    </Table>
  </TableScroll>
);

const HowToRead = () => (
  <dl className="grid gap-x-6 gap-y-2 px-4 py-3 text-muted-foreground text-sm md:grid-cols-2">
    {[
      [
        "Effective spread",
        "Twice the distance from the midpoint, when you sent the order, to your fill. Per share.",
      ],
      [
        "Slippage",
        "Your fill against the ask for a buy, or the bid for a sell. Negative is better than the quote.",
      ],
      [
        "Cost",
        "Dollars paid above the midpoint. Negative means better than the midpoint.",
      ],
      [
        "Markout",
        "The price later against your fill. Positive moved your way. A position that is fully closed has no markout.",
      ],
      [
        "Filled late",
        "A fill came more than 5 minutes after you sent the order, so its cost includes the market move.",
      ],
    ].map(([term, text]) => (
      <div key={term}>
        <dt className="font-medium text-foreground">{term}</dt>
        <dd>{text}</dd>
      </div>
    ))}
  </dl>
);

const OrderCostContent = ({ report }: Readonly<{ report: OrderCostReport }>) =>
  report.coverage.ordersWithFills === 0 ? (
    <EmptyState
      description={
        report.coverage.ordersWithoutFill === 0
          ? "IBKR fills of orders sent from Vertex appear here after the next 5-minute check on a trading day."
          : `${plural(report.coverage.ordersWithoutFill, "sent order")} with no fill stored. If one of them filled, the 5-minute check did not store it.`
      }
      icon={<Scale />}
      title="No fills stored yet"
    />
  ) : (
    <div className="divide-y divide-border">
      <Coverage report={report} />
      {report.groups.length === 0 ? (
        <p className="px-4 py-3 text-sm">
          No filled order could be measured yet, for the reasons above.
        </p>
      ) : (
        <>
          <GroupTable groups={report.groups} />
          <HowToRead />
        </>
      )}
    </div>
  );

const loadReport = (): Promise<OrderCostReport> =>
  createApiClient({ baseUrl: window.location.origin }).orderCosts.report({
    days: DAYS,
  });

export const OrderCosts = ({
  load = loadReport,
}: Readonly<{
  /** Test and lab seam; keep its identity across renders. */
  load?: () => Promise<OrderCostReport>;
}>) => {
  const [reloadKey, setReloadKey] = useState(0);
  const state = useLoadOnce(load, reloadKey);
  const failure =
    state.type === "error" ? describeApiFailure(state.error) : null;
  // The trade journal above already explains the missing access.
  if (failure?.kind === "forbidden") return null;
  return (
    <Panel
      description={`What your option fills cost against the quote when you sent the order. Last ${DAYS} days, read-only.`}
      flush
      title="Fill costs"
    >
      <div data-order-costs-state={state.type}>
        {state.type === "loading" ? (
          <div aria-busy="true" className="p-4" role="status">
            <span className="sr-only">Loading fill costs</span>
            <Skeleton className="h-40 w-full" />
          </div>
        ) : null}
        {failure === null ? null : (
          <div className="space-y-3 p-4" role="status">
            <p className="text-sm">The fill costs could not load.</p>
            <p className="font-mono text-muted-foreground text-xs">
              {failure.code}: {failure.message}
            </p>
            <Button
              onClick={() => setReloadKey((key) => key + 1)}
              size="sm"
              variant="outline"
            >
              Try again
            </Button>
          </div>
        )}
        {state.type === "ready" ? (
          <OrderCostContent report={state.value} />
        ) : null}
      </div>
    </Panel>
  );
};

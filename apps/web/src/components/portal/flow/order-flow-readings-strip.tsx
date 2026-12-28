// What: "Order flow readings" strip of the Live DOM panel: CVD, VAMP, OFI, pressure gradient and
// cancel-to-fill as plain cards. A reading without a value says "Unknown" or "Unavailable" and why.
// Research only: no threshold, alert or order uses these numbers.
// Used by: apps/web/src/components/portal/flow/flow-live-dom-panel.tsx.
import { formatEtSeconds } from "../../../features/flow/format.ts";
import type { OrderFlowReadingCard } from "../../../features/flow/order-flow-readings-view-model.ts";

const valueColor = ({ sign, state }: OrderFlowReadingCard): string => {
  if (state !== "known") return "text-muted-foreground";
  if (sign > 0) return "text-[var(--vx-viz-bull)]";
  if (sign < 0) return "text-[var(--vx-viz-bear)]";
  return "text-foreground";
};

export const OrderFlowReadingsStrip = ({
  bookAt,
  cards,
}: Readonly<{
  /** Time of the last live book update, ISO; null without a live book. */
  bookAt: string | null;
  cards: readonly OrderFlowReadingCard[];
}>) => (
  <section
    aria-label="Order flow readings"
    className="space-y-2"
    data-order-flow-readings=""
  >
    <div className="flex flex-wrap items-baseline justify-between gap-x-3 text-xs">
      <h3 className="font-medium text-foreground">Order flow readings</h3>
      <span className="text-muted-foreground tabular-nums">
        {bookAt === null
          ? "No live book"
          : `Book at ${formatEtSeconds(bookAt)}`}
      </span>
    </div>
    <dl className="grid grid-cols-2 gap-3 lg:grid-cols-5">
      {cards.map((card) => (
        <div
          className="min-h-32 rounded-md border border-border bg-muted/20 px-3 py-2 last:col-span-2 last:min-h-24 lg:min-h-24 lg:last:col-span-1"
          data-order-flow-reading={card.id}
          data-state={card.state}
          key={card.id}
        >
          <dt className="text-muted-foreground text-xs">{card.label}</dt>
          <dd
            className={`mt-0.5 font-mono font-semibold text-sm tabular-nums ${valueColor(card)}`}
          >
            {card.value}
          </dd>
          <dd className="text-muted-foreground text-xs tabular-nums">
            {card.detail}
          </dd>
        </div>
      ))}
    </dl>
    <p className="text-muted-foreground text-xs">
      Describes the book and trades. Not tested as a trading signal.
    </p>
  </section>
);

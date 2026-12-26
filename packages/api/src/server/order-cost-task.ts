import type { ApiContext } from "./context.ts";

/**
 * Runs fill cost work (docs/order-costs.md) in the request's background, after the response. It
 * never throws and never rejects: a failure is only reported as an event, without a price. Without
 * a scheduler nothing runs, because the order or the margin check must not wait for it.
 */
export const scheduleOrderCostTask = (
  context: ApiContext,
  action: "quoteCapture" | "recordFills",
  attributes: Readonly<Record<string, string>>,
  task: () => Promise<void>
): void => {
  const run = async (): Promise<void> => {
    try {
      await task();
    } catch {
      await context.semanticEvents?.emit({
        action,
        attributes,
        correlation: {
          procedure: `orderCosts.${action}`,
          requestId: context.requestId,
        },
        entityType: "option-order",
        eventId: crypto.randomUUID(),
        name: `vertex.orderCosts.${action}`,
        occurredAt: new Date().toISOString(),
        outcome: "failure",
        source: "api",
      });
    }
  };
  try {
    if (context.scheduleDatabaseTask !== undefined)
      context.scheduleDatabaseTask(run().catch(() => undefined));
  } catch {
    // The scheduler refuses a task while the request ends.
  }
};

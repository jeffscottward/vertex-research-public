import { implement } from "@orpc/server";

import { appContract } from "../contract.ts";
import { buildOrderCostReport } from "../order-costs.ts";
import type { ApiContext } from "./context.ts";
import { requireOperator } from "./operator-access.ts";
import { storageNotConfiguredMessage } from "./storage-not-configured.ts";

// orderCosts.report: read-only fill costs of owner option orders (docs/order-costs.md). Operator and
// read-only viewer sessions; agent keys are refused by the allow-list in handler.ts.

const DAY_MS = 86_400_000;

const api = implement(appContract).$context<ApiContext>();

const report = api.orderCosts.report
  .use(requireOperator)
  .handler(async ({ context, errors, input }) => {
    const repository = context.repositories.orderCosts;
    if (repository === undefined)
      throw errors.STORAGE_ERROR({
        message: storageNotConfiguredMessage("Order cost"),
      });
    const now = new Date();
    const since = new Date(now.getTime() - input.days * DAY_MS);
    let rows: Awaited<ReturnType<typeof repository.readSince>>;
    try {
      rows = await repository.readSince(since);
    } catch {
      throw errors.STORAGE_ERROR();
    }
    return {
      asOf: now.toISOString(),
      since: since.toISOString(),
      ...buildOrderCostReport(rows),
    };
  });

export const orderCostsRouter = { report };

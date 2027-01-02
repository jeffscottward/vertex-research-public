// What: the stored whale contracts of the option tape (flow_whale_contracts, migration 0134).
// flow.collect adds and grades them; flow.optionWhales reads them. Research only: no order path.
import { and, asc, desc, eq, gte, isNull, lt, lte, or, sql } from "drizzle-orm";

import { flowWhaleContracts } from "../../schema/index.ts";
import type { DatabaseExecutor } from "../client.ts";
import type { FlowRepository } from "../flow.ts";
import { insertOnce, isUndefinedTableError } from "./helpers.ts";

export const createFlowWhaleMethods = (
  database: DatabaseExecutor
): Pick<
  FlowRepository,
  | "insertWhaleContracts"
  | "readWhaleContracts"
  | "recordWhaleAttempt"
  | "waitingWhaleContracts"
  | "whaleContractDays"
> => ({
  insertWhaleContracts: (rows) =>
    insertOnce(rows, (batch) =>
      database
        .insert(flowWhaleContracts)
        .values(batch)
        .onConflictDoNothing()
        .returning({ tradeDay: flowWhaleContracts.tradeDay })
    ),
  readWhaleContracts: async ({ ticker, from }) => {
    try {
      return await database
        .select()
        .from(flowWhaleContracts)
        .where(
          and(
            eq(flowWhaleContracts.ticker, ticker),
            gte(flowWhaleContracts.tradeDay, from)
          )
        )
        .orderBy(
          desc(flowWhaleContracts.tradeDay),
          desc(flowWhaleContracts.sweepPremium)
        );
    } catch (error) {
      if (isUndefinedTableError(error)) return [];
      throw error;
    }
  },
  recordWhaleAttempt: async ({
    ticker,
    tradeDay,
    expiry,
    strike,
    right,
    ...values
  }) => {
    await database
      .update(flowWhaleContracts)
      .set({
        ...values,
        attempts: sql`${flowWhaleContracts.attempts} + 1`,
      })
      .where(
        and(
          eq(flowWhaleContracts.ticker, ticker),
          eq(flowWhaleContracts.tradeDay, tradeDay),
          eq(flowWhaleContracts.expiry, expiry),
          eq(flowWhaleContracts.strike, strike),
          eq(flowWhaleContracts.right, right),
          eq(flowWhaleContracts.state, "waiting")
        )
      );
  },
  waitingWhaleContracts: ({ checkDayTo, limit, triedBefore }) =>
    database
      .select()
      .from(flowWhaleContracts)
      .where(
        and(
          eq(flowWhaleContracts.state, "waiting"),
          lte(flowWhaleContracts.checkDay, checkDayTo),
          or(
            isNull(flowWhaleContracts.lastAttemptAt),
            lt(flowWhaleContracts.lastAttemptAt, triedBefore)
          )
        )
      )
      .orderBy(
        sql`${flowWhaleContracts.lastAttemptAt} asc nulls first`,
        desc(flowWhaleContracts.tradeDay),
        desc(flowWhaleContracts.sweepPremium)
      )
      .limit(limit),
  whaleContractDays: async (from) => {
    const rows = await database
      .selectDistinct({ tradeDay: flowWhaleContracts.tradeDay })
      .from(flowWhaleContracts)
      .where(gte(flowWhaleContracts.tradeDay, from))
      .orderBy(asc(flowWhaleContracts.tradeDay));
    return rows.map((row) => row.tradeDay);
  },
});

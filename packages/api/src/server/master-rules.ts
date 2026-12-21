// master_rules_search: Postgres weighted tsvector full-text search over trader master rules
// imported by `bun run vertex:master-rules:import` into master_rules and master_rule_kbs.
// Results are advisory research input only and never authorize a trade.
import {
  DatabasePersistenceError,
  type MasterRulesRepository,
} from "@darkfactory/db/server";
import { implement } from "@orpc/server";

import { appContract } from "../contract.ts";
import {
  MASTER_RULES_NOTE,
  type MasterRulesSearchOutput,
} from "../contracts/master-rules.ts";
import type { ApiContext } from "./context.ts";
import { requireOperator } from "./operator-access.ts";
import { storageNotConfiguredMessage } from "./storage-not-configured.ts";
import { storageReadRequestFailedMessage } from "./storage-request-failed.ts";

type MasterRulesErrors = Readonly<{
  STORAGE_ERROR: (options?: { message?: string }) => Error;
}>;

const masterRulesRepository = (
  context: ApiContext,
  errors: MasterRulesErrors
): MasterRulesRepository => {
  const repository = context.masterRules;
  if (repository === undefined)
    throw errors.STORAGE_ERROR({
      message: storageNotConfiguredMessage("Master rules"),
    });
  return repository;
};

const api = implement(appContract).$context<ApiContext>();

const search = api.masterRules.search
  .use(requireOperator)
  .handler(
    async ({ context, errors, input }): Promise<MasterRulesSearchOutput> => {
      const repository = masterRulesRepository(context, errors);
      const kb = input.kb ?? null;
      const cls = input.cls ?? null;
      try {
        const result = await repository.search({
          cls,
          kb,
          limit: input.limit,
          query: input.query,
        });
        return {
          cls,
          kb,
          kbKnown: result.kbKnown,
          matches: result.matches,
          note: MASTER_RULES_NOTE,
          query: input.query,
          total: result.total,
        };
      } catch (error) {
        if (error instanceof DatabasePersistenceError)
          throw errors.STORAGE_ERROR({
            message: storageReadRequestFailedMessage("Master rules"),
          });
        throw error;
      }
    }
  );

export const masterRulesRouter = { search };

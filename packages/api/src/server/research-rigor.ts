import { implement } from "@orpc/server";

import { appContract } from "../contract.ts";
import {
  auditStrategySpec,
  evaluateBacktestSkeptic,
  scanBacktestSourceForLookahead,
} from "../quant-lab/quant-backtest-skeptic.ts";
import { verifyDecisionLedger } from "../quant-lab/quant-decision-ledger.ts";
import { inspectFinancialTextForInjection } from "../quant-lab/quant-info-injection-guard.ts";
import {
  analyzeMicrostructure,
  validateMicrostructureInput,
} from "../quant-lab/quant-microstructure.ts";
import {
  evaluatePaperToLiveReadiness,
  evaluatePostTradeReview,
} from "../quant-lab/quant-paper-readiness.ts";
import type { ApiContext } from "./context.ts";
import { requireOperator } from "./operator-access.ts";

// Read-only oRPC router for Vertex research rigor diagnostics.
// Every procedure is deterministic, operator-authenticated, and strictly research-only.

type ResearchRigorErrorFactories = Readonly<{
  BAD_REQUEST: (options?: { message?: string }) => Error;
}>;

const api = implement(appContract).$context<ApiContext>();

const scanLookahead = api.researchRigor.scanLookahead
  .use(requireOperator)
  .handler(({ input }) => scanBacktestSourceForLookahead(input));

const auditStrategySpecProcedure = api.researchRigor.auditStrategySpec
  .use(requireOperator)
  .handler(({ input }) => auditStrategySpec(input));

const evaluateBacktestSkepticProcedure =
  api.researchRigor.evaluateBacktestSkeptic
    .use(requireOperator)
    .handler(({ input }) => evaluateBacktestSkeptic(input));

const verifyDecisionLedgerProcedure = api.researchRigor.verifyDecisionLedger
  .use(requireOperator)
  .handler(async ({ input }) => await verifyDecisionLedger(input.entries));

const evaluatePaperReadinessProcedure = api.researchRigor.evaluatePaperReadiness
  .use(requireOperator)
  .handler(({ input }) => evaluatePaperToLiveReadiness(input));

const evaluatePostTradeReviewProcedure =
  api.researchRigor.evaluatePostTradeReview
    .use(requireOperator)
    .handler(({ input }) => evaluatePostTradeReview(input));

const analyzeMicrostructureProcedure = api.researchRigor.analyzeMicrostructure
  .use(requireOperator)
  .handler(({ input, errors }) => {
    const failures = errors as unknown as ResearchRigorErrorFactories;
    const validationError = validateMicrostructureInput(input);
    if (validationError !== null) {
      throw failures.BAD_REQUEST({ message: validationError });
    }
    return analyzeMicrostructure(input);
  });

const inspectInfoInjectionProcedure = api.researchRigor.inspectInfoInjection
  .use(requireOperator)
  .handler(({ input }) => inspectFinancialTextForInjection(input));

export const researchRigorRouter = {
  analyzeMicrostructure: analyzeMicrostructureProcedure,
  auditStrategySpec: auditStrategySpecProcedure,
  evaluateBacktestSkeptic: evaluateBacktestSkepticProcedure,
  evaluatePaperReadiness: evaluatePaperReadinessProcedure,
  evaluatePostTradeReview: evaluatePostTradeReviewProcedure,
  inspectInfoInjection: inspectInfoInjectionProcedure,
  scanLookahead,
  verifyDecisionLedger: verifyDecisionLedgerProcedure,
};

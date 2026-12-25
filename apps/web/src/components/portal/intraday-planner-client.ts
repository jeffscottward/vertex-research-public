"use client";

import {
  type ApiClient,
  createApiClient,
  type InstantBacktestSeriesListOutput,
  type IntradayPlannerGappersInput,
  type IntradayPlannerGappersOutput,
  type IntradayPlannerPlanInput,
  type IntradayPlannerPlanOutput,
} from "@darkfactory/api";

import { describeSetupReplayFailure } from "./setup-replay-client.ts";

// Read side of the intraday planner (intradayPlanner.*) and the stored series it picks from.
export interface IntradayPlannerGateway {
  readonly gappers: (
    input: IntradayPlannerGappersInput
  ) => Promise<IntradayPlannerGappersOutput>;
  readonly plan: (
    input: IntradayPlannerPlanInput
  ) => Promise<IntradayPlannerPlanOutput>;
  readonly series: () => Promise<InstantBacktestSeriesListOutput>;
}

export const createIntradayPlannerGateway = (
  client: ApiClient
): IntradayPlannerGateway => ({
  gappers: (input) => client.intradayPlanner.gappers(input),
  plan: (input) => client.intradayPlanner.plan(input),
  series: () => client.instantBacktest.series(),
});

export const createBrowserIntradayPlannerGateway =
  (): IntradayPlannerGateway => {
    // Made on first use: the page renders on the server first, where there is no window.
    let gateway: IntradayPlannerGateway | undefined;
    const current = (): IntradayPlannerGateway => {
      gateway ??= createIntradayPlannerGateway(
        createApiClient({ baseUrl: window.location.origin })
      );
      return gateway;
    };
    return Object.freeze({
      gappers: (input: IntradayPlannerGappersInput) => current().gappers(input),
      plan: (input: IntradayPlannerPlanInput) => current().plan(input),
      series: () => current().series(),
    });
  };

/** One line for the page: the server's message, or the operator-access notice. */
export const describePlannerFailure = describeSetupReplayFailure;

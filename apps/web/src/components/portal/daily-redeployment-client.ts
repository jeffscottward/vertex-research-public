"use client";

import {
  type ApiClient,
  createApiClient,
  type DailyRedeploymentLatestOutput,
  type DailyRedeploymentSetPreferenceInput,
  type DailyRedeploymentSetPreferenceOutput,
} from "@darkfactory/api";

// Proposal-only daily redeployment gateway (dailyRedeployment.*).
// Records operator proposal intent only; no order, execution, or arming route exists.
export interface DailyRedeploymentGateway {
  readonly latest: (
    planDate?: string
  ) => Promise<DailyRedeploymentLatestOutput>;
  readonly setPreference: (
    input: DailyRedeploymentSetPreferenceInput
  ) => Promise<DailyRedeploymentSetPreferenceOutput>;
}

export const createDailyRedeploymentGateway = (
  client: ApiClient
): DailyRedeploymentGateway => ({
  latest: (planDate) =>
    client.dailyRedeployment.latest(planDate === undefined ? {} : { planDate }),
  setPreference: (input) => client.dailyRedeployment.setPreference(input),
});

export const createBrowserDailyRedeploymentGateway =
  (): DailyRedeploymentGateway => {
    let gateway: DailyRedeploymentGateway | undefined;
    const current = (): DailyRedeploymentGateway => {
      gateway ??= createDailyRedeploymentGateway(
        createApiClient({ baseUrl: window.location.origin })
      );
      return gateway;
    };
    return Object.freeze({
      latest: (planDate?: string) => current().latest(planDate),
      setPreference: (input: DailyRedeploymentSetPreferenceInput) =>
        current().setPreference(input),
    });
  };

"use client";

import {
  type ApiClient,
  createApiClient,
  type SectorBreadthCalendar,
} from "@darkfactory/api";
import { isOperatorAccessDenied } from "./agent-ops-client.tsx";
import { isNotYetCollected } from "./load-failure-next-step.ts";

// Sector breadth heat calendar (sectorBreadth.calendar). Read only: nothing here creates, routes or
// simulates an order.

export interface SectorBreadthGateway {
  readonly calendar: () => Promise<SectorBreadthCalendar>;
}

export const createSectorBreadthGateway = (
  client: ApiClient
): SectorBreadthGateway => ({
  calendar: () => client.sectorBreadth.calendar({}),
});

/** A gateway that builds its API client on first use (the page origin). */
export const createBrowserSectorBreadthGateway = (): SectorBreadthGateway => {
  let gateway: SectorBreadthGateway | undefined;
  return Object.freeze({
    calendar: () => {
      gateway ??= createSectorBreadthGateway(
        createApiClient({ baseUrl: window.location.origin })
      );
      return gateway.calendar();
    },
  });
};

export const SECTOR_BREADTH_NOT_COLLECTED_TEXT =
  "No breadth data stored yet. The scheduler stores it after the US close.";

/** The sentence the card shows for a failed load. */
export const describeSectorBreadthFailure = (error: unknown): string => {
  if (isOperatorAccessDenied(error)) return "Operator access required.";
  if (isNotYetCollected(error)) return SECTOR_BREADTH_NOT_COLLECTED_TEXT;
  const message =
    typeof error === "object" && error !== null && "message" in error
      ? error.message
      : null;
  return typeof message === "string" && message.trim() !== ""
    ? message.trim()
    : "Request failed.";
};

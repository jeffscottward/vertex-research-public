"use client";

import {
  type ApiClient,
  createApiClient,
  type PickListImportInput,
  type PickListImportMethod,
  type PickListOutput,
  type PickListProposalOutput,
  type PickListScreenOutput,
  type PickListScreenStatus,
} from "@darkfactory/api";

import { utcTime } from "../owner-market-notes-model.ts";

/** Output of pickLists.syncBucket (packages/api/src/contracts/pick-lists.ts). */
export type PickListBucketResult = Readonly<{
  list: PickListOutput;
  basketId: string;
  memberCount: number;
  omitted: readonly string[];
}>;

export interface PickListGateway {
  readonly import: (input: PickListImportInput) => Promise<PickListOutput>;
  readonly list: () => Promise<PickListOutput[]>;
  /** Read-only buy proposal for every bucketed list; it never places an order. */
  readonly proposal: () => Promise<PickListProposalOutput>;
  readonly screen: (id: string) => Promise<PickListScreenOutput>;
  readonly syncBucket: (
    id: string,
    bucketSymbol: string
  ) => Promise<PickListBucketResult>;
}

export const createPickListGateway = (client: ApiClient): PickListGateway => ({
  import: (input) => client.pickLists.import(input),
  list: async () => (await client.pickLists.list({})).items,
  proposal: () => client.pickLists.proposal({}),
  screen: (id) => client.pickLists.screen({ id }),
  syncBucket: (id, bucketSymbol) =>
    client.pickLists.syncBucket({ bucketSymbol, id }),
});

export const createBrowserPickListGateway = (): PickListGateway => {
  let gateway: PickListGateway | undefined;
  const current = (): PickListGateway => {
    gateway ??= createPickListGateway(
      createApiClient({ baseUrl: window.location.origin })
    );
    return gateway;
  };
  return Object.freeze({
    import: (input: PickListImportInput) => current().import(input),
    list: () => current().list(),
    proposal: () => current().proposal(),
    screen: (id: string) => current().screen(id),
    syncBucket: (id: string, bucketSymbol: string) =>
      current().syncBucket(id, bucketSymbol),
  });
};

// The server's 503 text names the cause (not configured, or a database error with its UTC time) and
// whether a change may have been saved. Without it, the page names the time it saw the failure.
const storageFailureText = (message: unknown, at: string): string =>
  typeof message === "string" && message.trim() !== ""
    ? `Storage error (503): ${message.trim()}`
    : `Pick list storage gave no cause for a failure at ${utcTime(at)} (503). Reload to check whether the change was saved, then retry.`;

export const describePickListFailure = (
  error: unknown,
  at: string = new Date().toISOString()
): string => {
  const read = (key: string): unknown =>
    typeof error === "object" && error !== null
      ? Reflect.get(error, key)
      : null;
  switch (read("code")) {
    case "UNAUTHORIZED": {
      return "Session expired. Sign in again.";
    }
    case "FORBIDDEN": {
      return "Operator access required.";
    }
    case "NOT_FOUND": {
      return "Pick list no longer exists. Reload the page.";
    }
    case "CONFLICT": {
      return "Another basket already uses this symbol. Choose another.";
    }
    case "VALIDATION_ERROR":
    case "BAD_REQUEST": {
      return "Rejected: invalid input.";
    }
    case "STORAGE_ERROR": {
      return storageFailureText(read("message"), at);
    }
    default: {
      return "Request failed. Retry.";
    }
  }
};

/** Default bucket symbol: the slug's letters and digits, uppercased, at most 10. */
export const defaultBucketSymbol = (slug: string): string =>
  slug
    .toUpperCase()
    .replaceAll(/[^A-Z0-9]/gu, "")
    .slice(0, 10);

export const METHOD_LABELS: Readonly<Record<PickListImportMethod, string>> = {
  adapter: "Adapter import",
  manual: "Manual import",
};

export const STATUS_LABELS: Readonly<Record<PickListScreenStatus, string>> = {
  fail: "Fail",
  no_data: "No daily bars",
  not_evaluated: "Gate not evaluated",
  not_screened: "Not screened (over run limit)",
  pass: "Pass",
};

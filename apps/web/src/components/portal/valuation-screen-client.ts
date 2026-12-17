"use client";

import {
  type ApiClient,
  createApiClient,
  type PickListOutput,
  VALUATION_FAVORITES_LIST,
  type ValuationScreenRow,
} from "@darkfactory/api";

// Valuation screen gateway: one ticker per call (researchLenses.valuationScreen, read-only) and the
// owner's favorites pick list (pickLists.list, pickLists.import). No order path.
export interface ValuationScreenGateway {
  /** The latest snapshot of the owner's favorites list, or null when the list does not exist. */
  readonly favorites: () => Promise<readonly string[] | null>;
  readonly saveFavorites: (
    symbols: readonly string[],
    asOf: string
  ) => Promise<void>;
  readonly screen: (symbol: string) => Promise<ValuationScreenRow>;
}

/** The owner's favorites list among all pick lists, or null. */
export const favoritesOf = (
  lists: readonly PickListOutput[]
): readonly string[] | null => {
  const list = lists.find(
    (item) =>
      item.source === VALUATION_FAVORITES_LIST.source &&
      item.slug === VALUATION_FAVORITES_LIST.slug
  );
  return list === undefined
    ? null
    : list.latest.members.map((member) => member.symbol);
};

export const createValuationScreenGateway = (
  client: ApiClient
): ValuationScreenGateway => ({
  favorites: async () => favoritesOf((await client.pickLists.list({})).items),
  saveFavorites: async (symbols, asOf) => {
    await client.pickLists.import({
      asOf,
      list: {
        name: VALUATION_FAVORITES_LIST.name,
        slug: VALUATION_FAVORITES_LIST.slug,
      },
      members: symbols.map((symbol, index) => ({ rank: index + 1, symbol })),
      method: "manual",
      source: VALUATION_FAVORITES_LIST.source,
      sourceLabel: VALUATION_FAVORITES_LIST.sourceLabel,
    });
  },
  screen: (symbol) => client.researchLenses.valuationScreen({ symbol }),
});

export const createBrowserValuationScreenGateway =
  (): ValuationScreenGateway => {
    let gateway: ValuationScreenGateway | undefined;
    const current = (): ValuationScreenGateway => {
      gateway ??= createValuationScreenGateway(
        createApiClient({ baseUrl: window.location.origin })
      );
      return gateway;
    };
    return Object.freeze({
      favorites: () => current().favorites(),
      saveFavorites: (symbols: readonly string[], asOf: string) =>
        current().saveFavorites(symbols, asOf),
      screen: (symbol: string) => current().screen(symbol),
    });
  };

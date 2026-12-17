"use client";

// What: React hook that loads the owner's favorites pick list, screens each favorite and consumer
// peer once (at most VALUATION_CONCURRENCY requests in flight), retries a row and saves the default
// favorites as a pick list. A response after unmount is dropped. Research only: no order path.
// Used by: components/portal/valuation-screen-workspace.tsx.

import {
  VALUATION_CONSUMER_PEERS,
  VALUATION_DEFAULT_FAVORITES,
} from "@darkfactory/api";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  describeResearchLensFailure,
  isRetryableResearchLensFailure,
} from "./research-lenses-client.ts";
import type { ValuationScreenGateway } from "./valuation-screen-client.ts";
import {
  newYorkDate,
  uniqueSymbols,
  type ValuationRowState,
} from "./valuation-screen-model.ts";
import { runWithConcurrency } from "./watchlist-analytics.ts";

/** Requests in flight at once (each reads one SEC company-facts document). */
export const VALUATION_CONCURRENCY = 2;

export type ValuationFavorites =
  | Readonly<{ type: "loading" }>
  | Readonly<{
      type: "ready";
      symbols: readonly string[];
      saved: boolean;
      /** The pick list could not be read: the symbols are the defaults and no save is offered. */
      loadFailed: boolean;
    }>;

export type ValuationSaveState =
  | "idle"
  | "saving"
  | "saved"
  | Readonly<{ error: string }>;

export type ValuationScreenView = Readonly<{
  favorites: ValuationFavorites;
  favoriteSymbols: readonly string[];
  peers: readonly string[];
  states: ReadonlyMap<string, ValuationRowState>;
  save: ValuationSaveState;
  retry: (symbol: string) => void;
  saveFavorites: () => void;
}>;

const NO_SYMBOLS: readonly string[] = Object.freeze([]);

export const useValuationScreen = ({
  gateway,
  now,
}: Readonly<{
  gateway: ValuationScreenGateway;
  now: () => Date;
}>): ValuationScreenView => {
  const [favorites, setFavorites] = useState<ValuationFavorites>({
    type: "loading",
  });
  const [states, setStates] = useState<ReadonlyMap<string, ValuationRowState>>(
    () => new Map()
  );
  const [save, setSave] = useState<ValuationSaveState>("idle");
  const started = useRef(new Set<string>());
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const screenOne = useCallback(
    async (symbol: string) => {
      // The page closed: the queue stops instead of downloading the remaining SEC documents.
      if (!mounted.current) return;
      setStates((map) => new Map(map).set(symbol, { type: "loading" }));
      try {
        const row = await gateway.screen(symbol);
        if (mounted.current)
          setStates((map) => new Map(map).set(symbol, { row, type: "ready" }));
      } catch (error) {
        if (mounted.current)
          setStates((map) =>
            new Map(map).set(symbol, {
              message: describeResearchLensFailure(error),
              retryable: isRetryableResearchLensFailure(error),
              type: "error",
            })
          );
      }
    },
    [gateway]
  );

  useEffect(() => {
    const load = async () => {
      let next: ValuationFavorites;
      try {
        const saved = await gateway.favorites();
        next = {
          loadFailed: false,
          // No list yet: the defaults with a Save button. An empty list: the defaults.
          saved: saved !== null,
          symbols:
            saved === null || saved.length === 0
              ? VALUATION_DEFAULT_FAVORITES
              : saved,
          type: "ready",
        };
      } catch {
        // The pick list could not be read: screen the defaults and offer no save.
        next = {
          loadFailed: true,
          saved: true,
          symbols: VALUATION_DEFAULT_FAVORITES,
          type: "ready",
        };
      }
      if (mounted.current) setFavorites(next);
    };
    void load();
  }, [gateway]);

  const favoriteSymbols =
    favorites.type === "ready" ? favorites.symbols : NO_SYMBOLS;
  const peers = useMemo(
    () =>
      uniqueSymbols([VALUATION_CONSUMER_PEERS]).filter(
        (symbol) => !favoriteSymbols.includes(symbol)
      ),
    [favoriteSymbols]
  );

  useEffect(() => {
    if (favorites.type === "loading") return;
    // Each symbol is fetched once per page view; favorites first.
    const fresh = uniqueSymbols([favoriteSymbols, peers]).filter(
      (symbol) => !started.current.has(symbol)
    );
    for (const symbol of fresh) started.current.add(symbol);
    void runWithConcurrency(fresh, VALUATION_CONCURRENCY, screenOne);
  }, [favorites.type, favoriteSymbols, peers, screenOne]);

  const saveFavorites = () => {
    setSave("saving");
    gateway.saveFavorites(favoriteSymbols, newYorkDate(now())).then(
      () => {
        setSave("saved");
        setFavorites({
          loadFailed: false,
          saved: true,
          symbols: favoriteSymbols,
          type: "ready",
        });
      },
      (error: unknown) => setSave({ error: describeResearchLensFailure(error) })
    );
  };

  return {
    favoriteSymbols,
    favorites,
    peers,
    retry: (symbol) => void screenOne(symbol),
    save,
    saveFavorites,
    states,
  };
};

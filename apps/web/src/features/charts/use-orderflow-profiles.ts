"use client";

import { useCallback, useEffect, useState } from "react";

import {
  DEFAULT_ORDERFLOW_PROFILES,
  type OrderflowProfilesSelection,
  orderflowProfilesStorageKey,
  parseOrderflowProfiles,
} from "./orderflow-profiles-overlay.ts";

type ProfileStorage = Pick<Storage, "getItem" | "setItem">;

const defaultStorage = (): ProfileStorage | null => {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
};

const readStored = (
  storage: ProfileStorage | null,
  key: string
): OrderflowProfilesSelection => {
  try {
    return parseOrderflowProfiles(storage?.getItem(key) ?? null);
  } catch {
    return DEFAULT_ORDERFLOW_PROFILES;
  }
};

/**
 * Per-ticker Volume / Delta / TPO overlay toggle state persisted in localStorage.
 * Initializes with SSR-safe defaults and hydrates from storage in an effect so
 * server-rendered markup and initial client hydration always match.
 */
export const useOrderflowProfiles = (
  symbol: string,
  storage?: ProfileStorage | null
): readonly [
  OrderflowProfilesSelection,
  (next: OrderflowProfilesSelection) => void,
] => {
  const key = orderflowProfilesStorageKey(symbol);
  const [profiles, setProfilesState] = useState<OrderflowProfilesSelection>(
    DEFAULT_ORDERFLOW_PROFILES
  );
  useEffect(() => {
    const resolved = storage === undefined ? defaultStorage() : storage;
    setProfilesState(readStored(resolved, key));
  }, [key, storage]);

  const setProfiles = useCallback(
    (next: OrderflowProfilesSelection) => {
      setProfilesState(next);
      const resolved = storage === undefined ? defaultStorage() : storage;
      try {
        resolved?.setItem(key, JSON.stringify(next));
      } catch {
        // Storage unavailable or full: keep the in-memory toggle state.
      }
    },
    [key, storage]
  );

  return [profiles, setProfiles] as const;
};

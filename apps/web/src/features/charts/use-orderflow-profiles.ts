"use client";

import { useCallback, useEffect, useRef, useState } from "react";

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

/** Per-ticker Volume / Delta / TPO overlay toggle state persisted in localStorage. */
export const useOrderflowProfiles = (
  symbol: string,
  storage: ProfileStorage | null = defaultStorage()
): readonly [
  OrderflowProfilesSelection,
  (next: OrderflowProfilesSelection) => void,
] => {
  const key = orderflowProfilesStorageKey(symbol);
  const [profiles, setProfilesState] = useState<OrderflowProfilesSelection>(
    () => readStored(storage, key)
  );
  const keyRef = useRef(key);
  useEffect(() => {
    if (keyRef.current === key) return;
    keyRef.current = key;
    setProfilesState(readStored(storage, key));
  }, [key, storage]);

  const setProfiles = useCallback(
    (next: OrderflowProfilesSelection) => {
      setProfilesState(next);
      try {
        storage?.setItem(key, JSON.stringify(next));
      } catch {
        // Storage unavailable or full: keep the in-memory toggle state.
      }
    },
    [key, storage]
  );

  return [profiles, setProfiles] as const;
};

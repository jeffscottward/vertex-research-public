"use client";

import { useCallback, useEffect, useState } from "react";

import type { VolumeBubblesConfig } from "./types.ts";
import {
  DEFAULT_VOLUME_BUBBLES_CONFIG,
  parseVolumeBubblesConfig,
  volumeBubblesStorageKey,
} from "./volume-bubbles-overlay.ts";

type BubbleStorage = Pick<Storage, "getItem" | "setItem">;

const defaultStorage = (): BubbleStorage | null => {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
};

const readStored = (
  storage: BubbleStorage | null,
  key: string
): VolumeBubblesConfig => {
  try {
    return parseVolumeBubblesConfig(storage?.getItem(key) ?? null);
  } catch {
    return DEFAULT_VOLUME_BUBBLES_CONFIG;
  }
};

/**
 * Per-ticker Volume Bubbles overlay configuration persisted in localStorage.
 * Initializes with SSR-safe defaults and hydrates in an effect so server markup
 * and initial client hydration always match.
 */
export const useVolumeBubbles = (
  symbol: string,
  storage?: BubbleStorage | null
): readonly [VolumeBubblesConfig, (next: VolumeBubblesConfig) => void] => {
  const key = volumeBubblesStorageKey(symbol);
  const [config, setConfigState] = useState<VolumeBubblesConfig>(
    DEFAULT_VOLUME_BUBBLES_CONFIG
  );
  useEffect(() => {
    const resolved = storage === undefined ? defaultStorage() : storage;
    setConfigState(readStored(resolved, key));
  }, [key, storage]);

  const setConfig = useCallback(
    (next: VolumeBubblesConfig) => {
      setConfigState(next);
      const resolved = storage === undefined ? defaultStorage() : storage;
      try {
        resolved?.setItem(key, JSON.stringify(next));
      } catch {
        // Storage unavailable or full: keep in-memory config.
      }
    },
    [key, storage]
  );

  return [config, setConfig] as const;
};

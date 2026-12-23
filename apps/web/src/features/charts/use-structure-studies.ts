"use client";

import { useCallback, useEffect, useState } from "react";
import {
  DEFAULT_STRUCTURE_STUDIES,
  parseStructureStudies,
  type StructureStudiesSelection,
  structureStudiesStorageKey,
} from "./structure-studies-overlay.ts";

type StudyStorage = Pick<Storage, "getItem" | "setItem">;

const defaultStorage = (): StudyStorage | null => {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
};

const readStored = (
  storage: StudyStorage | null,
  key: string
): StructureStudiesSelection => {
  try {
    return parseStructureStudies(storage?.getItem(key) ?? null);
  } catch {
    return DEFAULT_STRUCTURE_STUDIES;
  }
};

/**
 * Per-ticker structure study overlay toggle state persisted in localStorage.
 * Initializes with SSR-safe defaults and hydrates in an effect so server markup
 * and initial client hydration always match.
 */
export const useStructureStudies = (
  symbol: string,
  storage?: StudyStorage | null
): readonly [
  StructureStudiesSelection,
  (next: StructureStudiesSelection) => void,
] => {
  const key = structureStudiesStorageKey(symbol);
  const [studies, setStudiesState] = useState<StructureStudiesSelection>(
    DEFAULT_STRUCTURE_STUDIES
  );
  useEffect(() => {
    const resolved = storage === undefined ? defaultStorage() : storage;
    setStudiesState(readStored(resolved, key));
  }, [key, storage]);

  const setStudies = useCallback(
    (next: StructureStudiesSelection) => {
      setStudiesState(next);
      const resolved = storage === undefined ? defaultStorage() : storage;
      try {
        resolved?.setItem(key, JSON.stringify(next));
      } catch {
        // Storage unavailable or full: keep the in-memory toggle state.
      }
    },
    [key, storage]
  );

  return [studies, setStudies] as const;
};

"use client";

// Academy theme scope: follows the portal Appearance theme (light, dark, or system across all
// 12 themes in @darkfactory/ui) so charts and interactive visuals match the surrounding portal
// without forcing a rogue local Light/Dark toggle.
import { type Palette, paletteFor } from "@darkfactory/academy/chart";
import { THEME_NAMES, type ThemeName, themeColorScheme } from "@darkfactory/ui";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";

type ResolvedAcademyTheme = "dark" | "light";

type AcademyTheme = Readonly<{
  theme: ResolvedAcademyTheme;
  palette: Palette;
}>;

const KNOWN_THEMES: ReadonlySet<string> = new Set(THEME_NAMES);

const resolvePortalTheme = (): ResolvedAcademyTheme => {
  if (typeof document === "undefined") return "dark";
  const raw = document.documentElement.dataset["theme"] ?? "system";
  const themeName: ThemeName = KNOWN_THEMES.has(raw)
    ? (raw as ThemeName)
    : "system";
  const scheme = themeColorScheme(themeName);
  if (scheme !== "system") return scheme;
  if (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function"
  ) {
    return window.matchMedia("(prefers-color-scheme: light)").matches
      ? "light"
      : "dark";
  }
  return "dark";
};

const AcademyThemeContext = createContext<AcademyTheme>({
  palette: paletteFor("dark"),
  theme: "dark",
});

export const useAcademyTheme = (): AcademyTheme =>
  useContext(AcademyThemeContext);

export const AcademyThemeScope = ({
  children,
}: {
  readonly children: ReactNode;
}) => {
  const [theme, setTheme] = useState<ResolvedAcademyTheme>(resolvePortalTheme);

  useEffect(() => {
    const sync = () => setTheme(resolvePortalTheme());
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(document.documentElement, {
      attributeFilter: ["data-theme"],
      attributes: true,
    });
    const media =
      typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-color-scheme: light)")
        : null;
    media?.addEventListener("change", sync);
    return () => {
      observer.disconnect();
      media?.removeEventListener("change", sync);
    };
  }, []);

  const value = useMemo(() => ({ palette: paletteFor(theme), theme }), [theme]);

  return (
    <AcademyThemeContext.Provider value={value}>
      <div className="min-h-full text-foreground" data-academy-theme={theme}>
        {children}
      </div>
    </AcademyThemeContext.Provider>
  );
};

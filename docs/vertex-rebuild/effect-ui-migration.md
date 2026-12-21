# Effect UI Migration for `apps/web`

> **Superseded (2026-12-20, card `vertex-architect-audit-f8x9-fixes`):** `packages/effect-ui` and `packages/effect-ui-kit` were removed (~43.5k LOC) and `FeatureFlagsPanel` was ported back to native `@darkfactory/ui` (shadcn/ui) per architecture audit `vertex-architect-audit-f8x9` (finding P1-3). This file remains as historical pilot documentation.

![Before and after architecture and UI comparison for upgrading apps/web to Effect UI with ShadCn dark tokens](./effect-ui-migration-before-after.svg)

> **EGM Review Status:** Consolidated Goldfish Review completed (14 findings, 14 `PROPOSE FIX` applied via Auto Accept; see [goldfish_review_report.md](./designs/vertex-gauntlet-effect-ui/goldfish_review_report.md)).

## 1. Context & Goal

Vertex Research's web application (`apps/web`) runs on Vinext (Vite + React 19 + Cloudflare Workers) styled with Tailwind CSS v4 and the DarkFactory shadcn/ui (`new-york-v4`) design-token contract (`packages/ui/src/styles.css`, `themes.css`, `design-system/darkfactory/MASTER.md`).

Card `vertex-gauntlet-effect-ui` (owner Discord message (private)) evaluates and executes the upgrade of `apps/web` to **Effect UI** (`https://ui.effect.website`, `https://github.com/Effect-TS/ui/blob/main/packages/ui-kit/README.md`) while preserving the ShadCn dark UI styling pattern, all 11 DarkFactory themes (dark and light), design tokens, accessibility gates (WCAG AA + 1.4.11 >= 3:1 non-text contrast, 44x44px touch targets, `:focus-visible`, `prefers-reduced-motion`, zero layout shift), and 100% test coverage on all new and modified modules.

### Requirement Classification

- **Core:** Preserve strict TypeScript 7 (`exactOptionalPropertyTypes`, `verbatimModuleSyntax`, no `any`), Drizzle/oRPC boundaries, 100% per-file coverage on new/modified files, Cloudflare Worker SSR bundle safety, and DarkFactory's shadcn/ui design-token contract across all 11 named themes + `System`.
- **Implementation:** Adopt `@effect/ui` + `@effect/ui-kit` (backed by `effect` v4) inside `apps/web` via a client-only dynamically loaded React 19 <-> Effect UI island bridge and a ShadCn Theme Token Bridge, migrating core shared Effect UI primitives and a verified portal pilot surface (`FeatureFlagsPanel`).
- **Convention:** Keep all Effect UI state transitions pure (`UiSchema.TaggedEnum` + `update`), keep all styling external via complete static Tailwind v4 utility strings referencing ShadCn CSS variables and `@effect/ui-kit` `data-*` selectors, and verify at both the Effect UI headless layer (`HtmlPlay`) and the mounted React DOM layer (`jsdom`).

## 2. Upstream Research Findings

Verified against `https://ui.effect.website`, `Effect-TS/ui` (`main` @ `77391ee`, 2026-11-29), and npm registry:

| Dimension | Verified Fact | Implication for `apps/web` |
| --- | --- | --- |
| **Packages & versions** | `effect@4.1.7` is published on npm (`latest`). `@effect/ui` and `@effect/ui-kit` are `0.0.0` (experimental, HTTP 404 on npm; peer deps `effect: ^4.1.4` / `^4.1.6`) and published as `pkg.pr.new` commit tarballs (`@77391ee`, HTTP 200 `application/tar+gzip`). `scripts/deployment/approved-inputs.ts` enforces a strict npm-registry-only supply-chain policy that rejects non-registry HTTP tarball URLs. | Install `effect@4.1.7` directly from npm and vendor the verbatim MIT-licensed compiled artifacts of `@effect/ui@77391ee` and `@effect/ui-kit@77391ee` as workspace bricks (`packages/effect-ui` and `packages/effect-ui-kit` with `LICENSE`, `NOTICE.md`, and original SHA-512 provenance) consumed via `workspace:*`. Zero weakening of `approved-inputs.ts` and zero CI dependence on `pkg.pr.new` uptime. Sunset criterion: replace the vendored workspace bricks with npm semver releases once `@effect/ui >= 0.1.0` publishes on npm. |
| **React compatibility** | Effect UI is **not** a React component/hook library. It is an Elm Architecture (TEA) framework with its own host-agnostic virtual DOM (`Html.component`, `BrowserHost`, `HtmlServer`, `HtmlPlay`). `BrowserHost.mountEffect` explicitly supports embedded mounting inside a host page owned by another framework (`head: false`, unique `key`, `onEmit` event callback, and `Renderer.Root.setProps(nextProps)`). | Do **not** rewrite Vinext/React routing or RSC layouts. Mount feature-level Effect UI islands inside React 19 via a strictly-typed `EffectUiIsland` bridge that dynamically loads `BrowserHost` + the island module inside client `useEffect`, keeping `effect` and `@effect/ui*` completely out of the Cloudflare Worker SSR bundle. |
| **Headless kit (`@effect/ui-kit`)** | 51 modules (46 headless components including `Button`, `Switch`, `Tabs`, `Dialog`, `RadioGroup`, `Separator`, `Select`, `Tooltip`, `Popover`, `Accordion`, `Toggle`, plus 5 primitives: `Dismissal`, `ListNavigation`, `Positioning`, `Typeahead`, `VirtualKeyboard`). | Headless parts emit WAI-ARIA attributes, keyboard navigation, hidden form inputs, and presence-only `data-*` attributes (`data-checked`, `data-unchecked`, `data-disabled`, `data-active`, etc.) verified directly against `@effect/ui-kit@77391ee` source. |
| **Tailwind v4 & ShadCn tokens** | `BrowserHost` mounts into light DOM, inheriting `:root` and `[data-theme]` CSS custom properties (`--background`, `--foreground`, `--card`, `--primary`, `--primary-foreground`, `--secondary`, `--muted`, `--accent`, `--destructive`, `--border`, `--ring`, `--radius`, `--spacing`) for all 11 DarkFactory themes (`Default Dark`, `Default Light`, `Graphite`, `Dracula`, `Monokai`, `Tokyo Night`, `One Dark`, `Night Owl`, `Synthwave '84`, `GitHub Dark`, `GitHub Light`). `apps/web/src/app/globals.css` already scans `../**/*.{ts,tsx}`. | Zero Shadow DOM isolation friction and zero dark-only overrides. Complete static Tailwind class strings in `apps/web/src/lib/effect-ui/theme-bridge.ts` map `@effect/ui-kit` `data-*` attributes directly onto ShadCn semantic tokens and DarkFactory's `@utility touch-target` (44x44px hit box). |
| **Testability** | `@effect/ui/html/testing` ships `HtmlPlay` for browserless, deterministic user-flow tests without jsdom mocks. | Test every Effect UI component with `HtmlPlay` (fast, deterministic state, keyboard & ARIA assertions) **and** test React integration + live DOM behavior in `jsdom`. |

## 3. Target Architecture

### 3.1 Module Layout

Application and bridge code lives inside `apps/web` without modifying `packages/ui` exports or disturbing `apps/operator`, while vendored MIT-licensed Effect UI runtime artifacts live in isolated `packages/effect-ui` and `packages/effect-ui-kit` workspace bricks (`brick: "product"`). Every authored export in `apps/web` is consumed in production:

1. **`apps/web/src/lib/effect-ui/theme-bridge.ts`** — ShadCn Theme Token Bridge (theme-agnostic across all 11 dark + light DarkFactory themes):
   - Pure, complete static Tailwind v4 class-recipe builders aligned with `@darkfactory/ui` (`packages/ui/src/styles.css`, `button.tsx`, `panel.tsx`, `badge.tsx`) and driven by `@effect/ui-kit` presence-only `data-*` attributes:
     - `effectButtonClass({ variant, size, className })` — uses DarkFactory `@utility touch-target` (`--chrome-h`) for compact 44x44px hit-box parity, ShadCn semantic colors (`default`, `outline`), `focus-visible:ring-ring/50`, `duration-fast ease-out`, and `data-[disabled]:pointer-events-none data-[disabled]:opacity-50`.
     - `effectSwitchRootClass(className)` — 44x44px hit box (`min-h-11 min-w-11`), `group/switch`, `:focus-visible` ring (`ring-ring ring-offset-background`), and `data-[disabled]:pointer-events-none data-[disabled]:opacity-50`.
     - `effectSwitchTrackClass()` — pure `group-data-[checked]/switch:border-primary group-data-[checked]/switch:bg-primary group-data-[unchecked]/switch:border-border group-data-[unchecked]/switch:bg-muted` with `duration-fast ease-out`.
     - `effectSwitchThumbClass()` — WCAG 1.4.11 >= 3:1 non-text contrast in both states across dark and light themes: `data-[checked]:translate-x-5 data-[checked]:bg-primary-foreground data-[unchecked]:translate-x-0 data-[unchecked]:bg-foreground`.
     - `effectTabsListClass(className)` — `inline-flex max-w-full overflow-x-auto rounded-lg bg-muted p-1 text-muted-foreground` (zero horizontal overflow at 375px).
     - `effectTabsTriggerClass(className)` — `@utility touch-target` 44x44px hit box with `data-[active]:before:bg-background data-[active]:text-foreground data-[active]:before:shadow-sm`.
     - `effectTabsPanelClass(className)` — `min-w-0 outline-none focus-visible:ring-2 focus-visible:ring-ring`.
     - `effectSeparatorClass(className)` — `h-px w-full bg-border`.
     - `effectBadgeClass(variant, className)` — ShadCn `default` / `secondary` / `outline` badge classes matching `@darkfactory/ui`.
2. **`apps/web/src/lib/effect-ui/react-island.tsx`** — Client-Only React 19 <-> Effect UI Island Bridge:
   - Generic `EffectUiIsland<Props, Events>` client component (`"use client"`) plus injectable `mountEffectUiIsland` helper.
   - Lifecycle guarantees:
     - **Dynamic client loading:** accepts a `load: () => Promise<EffectUiIslandModule<Props, Events>>` loader invoked strictly inside `useEffect`, so `effect`, `@effect/ui`, and `@effect/ui-kit` are **never** bundled into the Cloudflare Worker SSR bundle or evaluated under Vite's `noDiscovery: true` SSR environment.
     - **SSR zero layout shift:** renders a caller-supplied dimension-reserved `fallback` (`min-h-*` matching expected island geometry) until mounted, then seamlessly swaps to the live Effect UI tree.
     - **StrictMode isolation:** allocates a fresh child `<div>` (`document.createElement("div")`) per mount, appends it to the host element, and removes it **synchronously** in cleanup before asynchronously closing the mount `Scope` — so StrictMode's async `Scope.close` from mount #1 can never mutate mount #2's DOM.
     - **Unique instance keys:** derives `key` as `<name>-<reactId>-<mountSequence>` via React `useId()` + monotonic counter so multiple mounts and StrictMode remounts never collide.
     - **In-flight prop reconciliation:** tracks `latestPropsRef.current = props`; immediately after `mountEffect` resolves (when `!cancelled`), reconciles with `root.setProps(latestPropsRef.current)` if props changed while mounting. Subsequent prop updates call `root.setProps(props)` in-place without remounting.
     - **Stable event bridge:** stores latest `onEmit` in a ref so parent callback identity changes never trigger remounts.
     - **100% coverage friendly:** uses a callback ref (`setHostNode`) so there is no unreachable `if (!hostRef.current)` guard inside `useEffect`, and supports injecting a deferred `load` in tests to deterministically exercise the cancellation race.
3. **`apps/web/src/components/effect-ui/primitives.ts`** — Pure Reusable `@effect/ui` + `@effect/ui-kit` Core Primitives:
   - Exports composable Effect UI view builders styled via `theme-bridge.ts` with strict TS 7 `exactOptionalPropertyTypes`-safe conditional prop spreads:
     - `renderEffectButton` (wraps `@effect/ui-kit` `Button` with ShadCn variants, touch target, and optional `dataAttributes` / SVG icon)
     - `renderEffectSwitch` (wraps `@effect/ui-kit` `Switch` in strictly controlled mode with native `<button disabled>`, WCAG-compliant thumb/track, `aria-labelledby`, optional `aria-describedby`, and `dataAttributes`)
     - `renderEffectTabs` (wraps `@effect/ui-kit` `Tabs` with `aria-label` on `tablist`, `Tabs.Tab`, and single active `Tabs.Panel` so inactive rows are never duplicated in DOM)
     - `renderEffectSeparator` (wraps `@effect/ui-kit` `Separator`)
     - `renderEffectBadge` (ShadCn badge builder)
     - `renderRotateCcwIcon` (pure `Html.svg` 24x24 `stroke="currentColor"` outline icon matching Lucide `RotateCcw`)
4. **`apps/web/src/components/effect-ui/feature-flags-island.ts`** — Pilot Effect UI Island Component:
   - Pure `Html.component` (`FeatureFlagsIsland`) rendering the full `<section data-slot="panel" data-feature-flags-panel="" aria-labelledby="experimental-ui-flags-heading">` matching `@darkfactory/ui` `Panel` classes verbatim:
     - Header with `"Experimental UI flags"`, description, and conditional `Reset overrides` `@effect/ui-kit` `Button` (omitted completely from DOM when `localOverrideCount === 0`, matching existing contract).
     - Area filter `Tabs` (`All`, `UI`, `Research`) using `@effect/ui-kit` `Tabs` (`aria-label="Filter feature flags by area"`, roving tabindex + Arrow/Home/End keyboard navigation, single active `tabpanel` with unique IDs).
     - `@effect/ui-kit` `Separator` between filter bar and flag list.
     - Keyed flag rows (`data-feature-flag-row`) with controlled `@effect/ui-kit` `Switch` (`checked: entry.enabled`, `disabled: entry.source === "query"`, `aria-labelledby`, `aria-describedby` on query-locked switches, `data-feature-flag-toggle`, `data-feature-flag-state`, `data-feature-flag-source`).
     - Emits typed `FeatureFlagsIslandEvent` (`ToggledFlag`, `PressedReset`) back to React `FeatureFlagsProvider`.
5. **`apps/web/src/components/feature-flags-panel.tsx`** — Pilot Surface Host:
   - Preserves production guard (returns `null` when `!(allowClientOverrides || hasAnyActiveSmoke || serverPreviewActive)`), smoke banners (`ui-experiments-panel`, `research-prototype-slot`), and `data-server-ui-preview="on"`.
   - Replaces the hand-rolled panel controls with `EffectUiIsland` mounting `FeatureFlagsIsland`, providing a dimension-reserved ShadCn card fallback while loading.
6. **`apps/web/vite.config.ts`** — Client Optimizer Policy:
   - Adds `"effect"`, `"@effect/ui"`, `"@effect/ui/html"`, and `"@effect/ui-kit"` to `CLIENT_OPTIMIZE_DEPS_INCLUDE` (leaving `SERVER_OPTIMIZE_DEPS_INCLUDE` untouched because the island is dynamically imported client-side, and preserving the exact React-only `resolve.dedupe` contract tested by `vite.config.test.ts` since `effect@4.1.7` is a single pnpm workspace version).

### 3.2 Data & Event Flow

```text
React Provider (FeatureFlagsProvider / localStorage / URL query)
  │ props: { entries, localOverrideCount, queryParam }
  ▼
EffectUiIsland (React 19, dynamic client import inside useEffect)
  │ fallback: dimension-reserved ShadCn Panel shell (zero CLS during SSR)
  │ per-mount child <div> + unique key (useId + counter)
  │ BrowserHost.mountEffect(..., { head: false, key, onEmit })
  │ latestPropsRef reconciliation + root.setProps(nextProps)
  ▼
FeatureFlagsIsland (Html.component + @effect/ui-kit Button / Switch / Tabs / Separator)
  │ pure update: SwitchedArea | ToggledFlag | PressedReset
  │ controlled Switch (checked = entry.enabled, disabled = query-locked)
  │ emits typed FeatureFlagsIslandEvent -> onEmit
  ▼
React callback: setOverride(name, enabled) | clearOverrides()
```

## 4. Alternatives Considered

1. **Replace Vinext/React wholesale with an Effect UI SPA (`BrowserRouter`):**
   - *Rejected.* `apps/web` has 80+ RSC routes, Better Auth server sessions, Cloudflare Worker SSR, CopilotKit, and TanStack/KLineCharts integrations. Rewriting routing and RSC would violate incremental scope and break Cloudflare SSR and existing E2E routes.
2. **Pre-render with `@effect/ui/html` `HtmlServer` inside Cloudflare Worker SSR:**
   - *Rejected for this slice.* Importing `effect` + `@effect/ui` + `@effect/ui-kit` statically in `"use client"` components would pull the entire Effect UI runtime into the Cloudflare Worker `ssr` bundle and trigger `noDiscovery: true` optimizer constraints. A dimension-reserved ShadCn SSR fallback prevents CLS with zero Worker bundle overhead.
3. **Per-leaf React wrappers (`EffectButton`, `EffectSwitch`, `EffectSeparator`) each creating its own island:**
   - *Rejected.* Instantiating a full TEA runtime (`Scope`, `BrowserHost`, VDOM root, `HtmlScheduler`) for a stateless `<hr>` or single button adds runtime overhead and fails Knip if unconsumed in production. Composing `@effect/ui-kit` primitives inside cohesive feature-level islands (`FeatureFlagsIsland`) delivers the architectural value cleanly.
4. **Web Components (`BrowserHost.defineElement`) with Shadow DOM:**
   - *Rejected.* Shadow DOM isolates Tailwind v4 and DarkFactory `[data-theme]` stylesheets unless adopted manually into every shadow root. Light-DOM `BrowserHost.mountEffect` inherits `@darkfactory/ui/styles.css` and all 11 DarkFactory themes automatically.
5. **Migrate `packages/ui` directly or depend on `pkg.pr.new` HTTP tarball URLs:**
   - *Rejected.* Scoping Effect UI integration to `apps/web` keeps `packages/ui`'s RSC contracts and `apps/operator` untouched. Direct `pkg.pr.new` tarball URLs fail `scripts/deployment/approved-inputs.ts` (`deployment-input:unsupported-acquisition`) and rely on an ephemeral preview CDN; vendoring the verbatim MIT-licensed compiled artifacts (`Effect-TS/ui@77391ee`) as `packages/effect-ui` and `packages/effect-ui-kit` preserves strict supply-chain policy with zero gate weakening until `@effect/ui >= 0.1.0` lands on npm.

## 5. Risks, Edge Cases & Mitigations

| Risk | Mitigation |
| --- | --- |
| **React 19 StrictMode double-mount DOM race** | Each mount owns a private child `<div>` removed synchronously in cleanup; `Scope.close` runs after DOM detachment so mount #1 never touches mount #2. |
| **In-flight prop updates during async dynamic load/mount** | `latestPropsRef` is reconciled via `root.setProps(latestPropsRef.current)` immediately after `mountEffect` resolves. |
| **Async `HtmlScheduler` microtask timing in `jsdom` tests** | Deterministic microtask flush helper inside `act(async () => ...)` in `feature-flags-panel.test.tsx`; keyed rows preserve the same `HTMLButtonElement` DOM node across clicks and resets. |
| **Native `<button disabled>` vs `aria-disabled`** | Verify `@effect/ui-kit@77391ee` `Switch` emits native `disabled` on `<button>` when `disabled: true` (and `tabindex="-1"` / `aria-hidden="true"` on its hidden `<input>`). |
| **Cloudflare Worker SSR bundle & `noDiscovery: true`** | Dynamic `import()` inside `useEffect` keeps `effect`/`@effect/ui*` client-only; verified with full `bun run build` (`vinext build`). |
| **Light-theme & WCAG 1.4.11 contrast regressions** | Theme-agnostic semantic tokens only (no `color-scheme: dark` override, no hex fallbacks); switch thumb uses `data-[checked]:bg-primary-foreground data-[unchecked]:bg-foreground` (>= 7:1 contrast on both dark and light themes). |
| **Coverage ratchet (100% on every new/modified file)** | Callback ref eliminates dead `null` guards; deferred-promise test deterministically hits the cancellation branch; only production-used recipes and variants exist. Never add any file to `scripts/ci/coverage-baseline.json`. |

## 6. Verification & Acceptance Plan

1. **EGM Review:** Completed and archived at `docs/vertex-rebuild/designs/vertex-gauntlet-effect-ui/goldfish_review_report.md` (14/14 findings fixed).
2. **Unit, Play & Component Tests (100% coverage on every new/modified file):**
   - `apps/web/src/lib/effect-ui/theme-bridge.test.ts` — validates all ShadCn token recipes, presence-only `data-*` selectors, WCAG contrast token pairings, and `@utility touch-target` classes.
   - `apps/web/src/lib/effect-ui/react-island.test.tsx` — validates mount, SSR fallback swap, `setProps` live updates, in-flight prop reconciliation, `onEmit` forwarding, unmount `Scope` cleanup, and deterministic deferred cancellation race.
   - `apps/web/src/components/effect-ui/primitives.play.test.ts` — browserless `@effect/ui/html/testing` `HtmlPlay` suite exercising `Button`, `Switch` (controlled toggle, native `disabled`, `aria-describedby`, hidden input non-focusable), `Tabs` (roving tabindex, arrow keys, unique panel IDs), `Separator`, `Badge`, and `FeatureFlagsIsland` end to end.
   - `apps/web/src/components/feature-flags-panel.test.tsx` — verifies all existing contracts (`data-feature-flag-*`, `aria-checked`, `disabled`, `localStorage`, reset omission, query lock, smoke banners) plus Effect UI `Tabs` area filtering and `data-checked`/`data-unchecked`/`data-disabled` attributes.
3. **Repository Gates:**
   - `mise exec -- bun run build` (full Vinext + Cloudflare Worker build)
   - `mise exec -- bun run verify:prepush` (`verify:core` including format, Biome, Markdownlint, Knip, typecheck, OpenAPI, docs + `test:unit` + `test:contract` + `test:operations`)
   - Focused Vitest V8 coverage check proving 100% statements, branches, functions, and lines on every new/modified file.
4. **PR & Merge:**
   - Push `ws/vertex-gauntlet-effect-ui`, run fresh-context exact-head diff review, open PR with dark before-vs-after graphic at the TOP + `Agent review: <40-char SHA>` + `Owner decision: not needed (...)`, watch CI checks to green, merge cleanly, and file `fm receipt vertex-gauntlet-effect-ui done`.

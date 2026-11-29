# Goldfish Annotated Review Report — `effect-ui-migration.md`

![Before and after architecture and UI comparison for upgrading apps/web to Effect UI with ShadCn dark tokens](../../effect-ui-migration-before-after.svg)

**Target:** `docs/vertex-rebuild/effect-ui-migration.md` (first draft)

**Resolution gate:** Auto accept (owner rule 2026-11-13): every `PROPOSE FIX` is applied to `docs/vertex-rebuild/effect-ui-migration.md` and carried into implementation; no finding required an owner fact, so there is no `ESCALATE`.

**Counts:** 1 consolidated multi-rubric Goldfish review (Design Critic, Codebase Readiness, Style & Accessibility), 14 issues found: **14 PROPOSE FIX (all applied)**, **0 CONTEST**, **0 DECLINE**, **0 ESCALATE**.

## Prioritized Findings and Resolutions

### [Issue 1] `feature-flags-panel.test.tsx` async microtask flush, stale DOM ref & native `disabled` — Blocker

- **Raised by:** Codebase Readiness §2.1
- ***AI Suggestion:*** PROPOSE FIX (applied).
- ***Justification:*** Existing `feature-flags-panel.test.tsx` captures `uiToggle` once and checks `aria-checked` across `click()` -> `resetButton.click()`, asserts native `researchToggle.disabled === true`, and expects `[data-feature-flags-reset]` to be absent when `localOverrideCount === 0`. `BrowserHost` flushes DOM updates asynchronously via microtasks.
- ***Applied Edit:*** Updated §3.1.2, §3.1.4, and §6 to verify native `<button disabled>` on `@effect/ui-kit` `Switch`, key rows for in-place DOM patching across `setProps`, omit the reset button when `localOverrideCount === 0`, and flush `HtmlScheduler` microtasks deterministically inside `act()`.

### [Issue 2] Island lifecycle async mount vs. prop-sync race & StrictMode DOM contention — High

- **Raised by:** Design Critic §1.1
- ***AI Suggestion:*** PROPOSE FIX (applied).
- ***Justification:*** Closing the mount `Scope` asynchronously via `Effect.runFork` on the shared host container lets React 19 StrictMode mount #1 teardown race against mount #2; prop updates arriving while `mountEffect` is in flight would be dropped; static `key` collides across instances.
- ***Applied Edit:*** Updated §3.1.2 to allocate an isolated per-mount child `<div>` (removed synchronously on cleanup), derive a unique `key` via `useId()` + monotonic mount counter, reconcile `latestPropsRef.current` immediately after `mountEffect` resolves, and interrupt/close cleanly on unmount.

### [Issue 3] SSR empty-container pop-in & layout shift violation — High

- **Raised by:** Design Critic §1.2
- ***AI Suggestion:*** PROPOSE FIX (applied).
- ***Justification:*** Rendering a `0px` empty `<div>` during Vinext SSR before client mount violates `.impeccable.md`'s no-layout-shift rule.
- ***Applied Edit:*** Updated §3.1.2 and §4 to explicitly justify keeping `HtmlServer` out of the Cloudflare Worker SSR bundle and require a dimension-reserved SSR/loading fallback (`fallback` / `min-h-*`) on `EffectUiIsland`.

### [Issue 4] Per-leaf-node island anti-pattern & Knip dead exports — High

- **Raised by:** Design Critic §1.5; Codebase Readiness §2.4
- ***AI Suggestion:*** PROPOSE FIX (applied).
- ***Justification:*** Speculative per-leaf React wrappers (`EffectButton`, `EffectSeparator`, etc.) instantiate a full TEA runtime per node and fail `knip` when unconsumed in production; unused exported constant maps (`SHADCN_DARK_TOKEN_VARS`, `EFFECT_UI_DATA_STATE_MAP`) also fail `knip`.
- ***Applied Edit:*** Removed speculative `react-primitives.tsx` and unused constant exports; kept `apps/web/src/components/effect-ui/primitives.ts` as pure reusable `@effect/ui-kit` view builders consumed directly inside feature-level islands (`FeatureFlagsIsland`), plus a strict `exactOptionalPropertyTypes` helper.

### [Issue 5] `apps/web/vite.config.ts` optimizer (`noDiscovery: true`), `resolve.dedupe` & Worker SSR bundle bloat — High

- **Raised by:** Codebase Readiness §2.3
- ***AI Suggestion:*** PROPOSE FIX (applied).
- ***Justification:*** Static top-level imports of `effect` or `@effect/ui` in `"use client"` files still execute during Cloudflare Worker SSR and fail `noDiscovery: true` or inflate Worker bundle size; duplicating `effect` breaks runtime identity.
- ***Applied Edit:*** Updated §3.1.2 and §5 to dynamically load `BrowserHost` + the Effect UI island module inside client `useEffect` (keeping `effect` and `@effect/ui*` completely out of Cloudflare Worker SSR), add `"effect"` to `resolve.dedupe`, and add `effect` / `@effect/ui` / `@effect/ui/html` / `@effect/ui-kit` to `CLIENT_OPTIMIZE_DEPS_INCLUDE`.

### [Issue 6] `FeatureFlagsPanel` `<Panel actions>` layout & Lucide icon ownership — High

- **Raised by:** Codebase Readiness §2.2
- ***AI Suggestion:*** PROPOSE FIX (applied).
- ***Justification:*** Splitting `<Panel actions>` (React `<Button>` + `<RotateCcw />`) from the body contradicted putting `Reset overrides` inside `FeatureFlagsIsland`.
- ***Applied Edit:*** Chose cohesive Option B in §3.1.4: `FeatureFlagsIsland` renders the full `<section data-slot="panel" data-feature-flags-panel="" aria-labelledby="experimental-ui-flags-heading">` matching `@darkfactory/ui` `Panel` classes verbatim, with `@effect/ui-kit` `Button` + pure `Html.svg` `RotateCcw` outline icon in `data-slot="panel-actions"`, `Tabs` filter, `Separator`, and `Switch` rows.

### [Issue 7] Dark-only framing & light-theme regression risk — High

- **Raised by:** Style & Accessibility §3.1
- ***AI Suggestion:*** PROPOSE FIX (applied).
- ***Justification:*** DarkFactory supports 11 themes including `Default Light` and `GitHub Light`. Forcing `color-scheme: dark` on `[data-effect-ui-island]` breaks light themes; `packages/ui/src/styles.css` already enforces global reduced motion.
- ***Applied Edit:*** Renamed bridge terminology to theme-agnostic ShadCn Theme Token Bridge (`theme-bridge.ts`), removed any `color-scheme: dark` override or redundant `prefers-reduced-motion` rule, and verified all 11 themes (light + dark) inherit tokens seamlessly.

### [Issue 8] Switch thumb WCAG 1.4.11 non-text contrast failure — High

- **Raised by:** Style & Accessibility §3.2
- ***AI Suggestion:*** PROPOSE FIX (applied).
- ***Justification:*** Unchecked `bg-background` (`#09090b`) thumb over `bg-muted` (`#27272a`) track in `Default Dark` yields ~1.3:1 contrast, failing WCAG 1.4.11 (>= 3:1).
- ***Applied Edit:*** Updated §3.1.1 to style the switch thumb with `data-[checked]:bg-primary-foreground data-[unchecked]:bg-foreground`, achieving >= 7:1 contrast in both checked and unchecked states across dark and light themes.

### [Issue 9] ARIA Tabs duplicate-ID hazard, missing `tablist` label & hidden `<input>` focus safety — High

- **Raised by:** Style & Accessibility §3.4
- ***AI Suggestion:*** PROPOSE FIX (applied).
- ***Justification:*** Keeping inactive tab panels mounted duplicates `id="feature-flag-label-*"` and `[data-feature-flag-toggle]`; WAI-ARIA Tabs requires an accessible name on `role="tablist"`; hidden `<input>` inside `Switch` must not capture Tab focus; query-locked switches need `aria-describedby`.
- ***Applied Edit:*** Updated §3.1.4 to render only the active tab panel's rows in the DOM, add `aria-label="Filter feature flags by area"` on `Tabs.List`, verify hidden `<input>` is non-focusable (`tabindex="-1"`, `aria-hidden="true"`), and wire `aria-describedby` on query-locked switches.

### [Issue 10] Controlled vs. uncontrolled `Switch` state drift & `onEmit` re-entrancy — Medium

- **Raised by:** Design Critic §1.3
- ***AI Suggestion:*** PROPOSE FIX (applied).
- ***Justification:*** Uncontrolled internal `Switch` state would drift from React `FeatureFlagsProvider` on resets or query overrides.
- ***Applied Edit:*** Mandated strictly controlled `Switch` (`checked: entry.enabled`, `disabled: entry.source === "query"`) driven by `props.entries` and explicit `HtmlPlay` + `jsdom` round-trip re-entrancy tests.

### [Issue 11] Dependency pinning (`pkg.pr.new`) integrity & sunset criterion — Medium

- **Raised by:** Design Critic §1.4
- ***AI Suggestion:*** PROPOSE FIX (applied).
- ***Justification:*** `pkg.pr.new` tarballs lack npm's SLA; peer ranges and lockfile SHA-512 integrity must be verified.
- ***Applied Edit:*** Added exact peer verification, SHA-512 lockfile integrity check, and explicit npm `>=0.1.0` migration/sunset criterion to §2 and §4.

### [Issue 12] 100% coverage feasibility (unreachable null-ref & StrictMode timing) — Medium

- **Raised by:** Codebase Readiness §2.5
- ***AI Suggestion:*** PROPOSE FIX (applied).
- ***Justification:*** `if (!hostRef.current) return;` inside `useEffect` creates an unreachable V8 branch; StrictMode cancellation timing can flake without a deterministic deferred loader.
- ***Applied Edit:*** Updated §3.1.2 and §6 to use a callback-ref / direct `mountEffectUiIsland` helper with zero unreachable null guards and deterministic deferred-promise cancellation testing.

### [Issue 13] 44x44px touch targets & compact density (`@utility touch-target`) — Medium

- **Raised by:** Style & Accessibility §3.3
- ***AI Suggestion:*** PROPOSE FIX (applied).
- ***Justification:*** Painting `min-h-11` directly inflates compact controls visually instead of matching `@darkfactory/ui`'s `@utility touch-target`; tabs must not overflow at 375px.
- ***Applied Edit:*** Updated §3.1.1 to use DarkFactory's `@utility touch-target` (`--chrome-h`) for compact button/tab chrome inside a 44x44px hit box and `max-w-full overflow-x-auto` on `Tabs.List`.

### [Issue 14] Tailwind v4 `data-*` selector verification & static scanning — Medium

- **Raised by:** Style & Accessibility §3.5
- ***AI Suggestion:*** PROPOSE FIX (applied).
- ***Justification:*** Tailwind v4 requires complete literal class strings and exact match against presence-only vs value-based `data-*` attributes emitted by `@effect/ui-kit@77391ee`.
- ***Applied Edit:*** Updated §3.1.1 to verify exact `@effect/ui-kit@77391ee` `data-*` attributes after install, drive Switch/Tabs styling purely via static Tailwind `data-[...]:` utility strings (no JS `checked` branch duplication), and use DarkFactory motion tokens (`duration-fast ease-out`).

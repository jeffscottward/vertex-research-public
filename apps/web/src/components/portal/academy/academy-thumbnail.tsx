// What: Theme-aware inline SVG payoff and concept preview thumbnails for Academy lesson cards.
// Replaces missing /academy-media/.../thumb.jpg HTTP 404 images with crisp vector graphics
// styled via Vertex visualization CSS tokens (--vx-viz-*) so light, dark, and system modes
// all render cleanly with zero external image requests.
// Used by: apps/web/src/components/portal/academy/academy-gallery.tsx.

import type { LessonSummary, SceneType } from "@darkfactory/academy";

type PreviewSpec = Readonly<{
  accentVar: string;
  path: string;
  secondaryPath?: string;
  label: string;
}>;

// Exhaustive map across all 9 Academy SceneType values.
const SCENE_PREVIEWS: Readonly<Record<SceneType, PreviewSpec>> = Object.freeze({
  compare: {
    accentVar: "var(--vx-viz-bull)",
    label: "Strategy comparison payoff preview",
    path: "M 24 124 L 128 124 L 228 62 L 296 62",
    secondaryPath: "M 24 102 L 152 102 L 296 46",
  },
  distribution: {
    accentVar: "var(--vx-viz-cyan)",
    label: "Probability distribution preview",
    path: "M 24 132 C 88 132 118 46 160 46 C 202 46 232 132 296 132",
  },
  gex: {
    accentVar: "var(--vx-viz-gold)",
    label: "Gamma exposure profile preview",
    path: "M 24 114 L 84 114 L 122 132 L 164 62 L 222 48 L 296 84",
  },
  greeks: {
    accentVar: "var(--vx-viz-purple)",
    label: "Options Greeks curve preview",
    path: "M 24 66 C 110 68 192 78 296 134",
  },
  ivrv: {
    accentVar: "var(--vx-viz-cyan)",
    label: "Implied vs realized volatility preview",
    path: "M 24 118 L 88 94 L 154 66 L 220 78 L 296 58",
    secondaryPath: "M 24 128 L 96 112 L 160 98 L 224 104 L 296 92",
  },
  payoff: {
    accentVar: "var(--vx-viz-gold)",
    label: "Options payoff diagram preview",
    path: "M 24 122 L 136 122 L 220 68 L 296 68",
  },
  portfolio: {
    accentVar: "var(--vx-viz-bull)",
    label: "Portfolio allocation preview",
    path: "M 24 126 L 92 108 L 160 90 L 228 70 L 296 54",
  },
  pricepath: {
    accentVar: "var(--vx-viz-orange)",
    label: "Price path scenario preview",
    path: "M 24 108 L 78 92 L 126 116 L 182 72 L 236 86 L 296 52",
  },
  quant: {
    accentVar: "var(--vx-viz-cyan)",
    label: "Quantitative model preview",
    path: "M 24 122 C 92 118 132 62 184 68 C 232 74 260 56 296 48",
  },
});

export type AcademyLessonThumbnailProps = Readonly<{
  kind: LessonSummary["kind"];
  sceneType: SceneType;
  slug: string;
}>;

export const AcademyLessonThumbnail = ({
  kind,
  sceneType,
  slug,
}: AcademyLessonThumbnailProps) => {
  const spec = SCENE_PREVIEWS[sceneType];
  const stroke =
    kind === "strategy" && sceneType === "payoff"
      ? "var(--vx-viz-gold)"
      : spec.accentVar;
  const gradId = `vx-acad-${slug.replace(/[^a-zA-Z0-9_-]/g, "")}`;
  return (
    <svg
      aria-label={spec.label}
      className="block h-full w-full"
      data-academy-preview={sceneType}
      preserveAspectRatio="xMidYMid slice"
      role="img"
      viewBox="0 0 320 180"
    >
      <defs>
        <radialGradient cx="50%" cy="28%" id={gradId} r="72%">
          <stop offset="0%" stopColor={stroke} stopOpacity="0.22" />
          <stop offset="100%" stopColor={stroke} stopOpacity="0" />
        </radialGradient>
      </defs>
      <rect fill="var(--vx-viz-canvas)" height={180} width={320} x={0} y={0} />
      <rect fill={`url(#${gradId})`} height={180} width={320} x={0} y={0} />
      <line
        stroke="var(--vx-viz-grid)"
        strokeDasharray="3 4"
        strokeWidth={1}
        x1={20}
        x2={300}
        y1={122}
        y2={122}
      />
      <line
        stroke="var(--vx-viz-grid)"
        strokeOpacity={0.6}
        strokeWidth={1}
        x1={20}
        x2={300}
        y1={76}
        y2={76}
      />
      {spec.secondaryPath === undefined ? null : (
        <path
          d={spec.secondaryPath}
          fill="none"
          stroke="var(--vx-viz-muted)"
          strokeDasharray="4 4"
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeOpacity={0.65}
          strokeWidth={1.75}
        />
      )}
      <path
        d={spec.path}
        fill="none"
        stroke={stroke}
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth={2.75}
      />
    </svg>
  );
};

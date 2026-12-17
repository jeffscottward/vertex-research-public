import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const sessionMock = vi.hoisted(() => ({ isOperator: true }));

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
// Lessons from memory: database courses from their import input (no Postgres, no oRPC dispatch).
vi.mock(
  "../../../lib/academy-lessons.ts",
  () => import("../../../lib/academy-lessons.test-support.ts")
);
vi.mock("../../../lib/request-portal-session.ts", () => ({
  getRequestPortalSession: async () => ({
    expiresAt: new Date(),
    isOperator: sessionMock.isOperator,
    name: "Owner",
    role: "member",
    userId: "u",
  }),
}));

import AcademyError from "./error.tsx";
import AcademyLoading from "./loading.tsx";
import AcademyPage, { metadata } from "./page.tsx";

vi.mock("next/navigation", () => ({
  usePathname: () => "/",
  useRouter: () => ({ refresh: vi.fn() }),
}));

beforeEach(() => {
  sessionMock.isOperator = true;
});

// React separates adjacent text nodes with <!-- --> in static markup; strip them for text checks.
const render = async (searchParams: Record<string, string> = {}) =>
  renderToStaticMarkup(
    await AcademyPage({ searchParams: Promise.resolve(searchParams) })
  ).replaceAll("<!-- -->", "");

describe("academy route files", () => {
  it("shows the gallery to operators with zero raw selects, inline SVG previews, and the active course page", async () => {
    const html = await render();
    expect(metadata).toEqual({ title: "Academy" });
    expect(html).toContain('data-academy-theme="dark"');
    expect(html).not.toContain('data-theme="default-dark"');
    expect(html).not.toContain("<select");
    expect(html).not.toContain("<img");
    // Twelve cards for the active course (Define Your Risk by default).
    expect(html.match(/data-lesson-card=/gu)?.length ?? 0).toBe(12);
    expect(html).toContain("Page 1 of");
  });

  it("renders the filters and page from the URL query", async () => {
    const html = await render({ page: "2", q: "", type: "strategy" });
    expect(html).toContain('data-academy-kind="strategy"');
    expect(html).toContain("Page 2 of");
    expect(html).not.toContain('data-lesson-card="vega-exposure-basics"');
  });

  it("lists every registered course in the course switcher pill bar", async () => {
    const html = await render();
    expect(html).toContain('data-pill-value="dyr"');
    expect(html).toContain('data-pill-value="quantfinancetogo"');
    expect(html).toContain('data-course-card="dyr"');
    expect(html).toContain('href="/academy/c/dyr"');
    expect(html).toContain('data-academy-course="dyr"');
  });

  it("refuses non-operators (private transcripts)", async () => {
    sessionMock.isOperator = false;
    const html = await render();
    expect(html).toContain('data-operator-feature="academy"');
    expect(html).not.toContain("data-academy-gallery");
    expect(html.match(/<h1[\s>]/gu)?.length ?? 0).toBe(1);
    expect(html).toMatch(/<h1[^>]*>Academy<\/h1>/u);
  });

  it("renders loading and error states", () => {
    expect(renderToStaticMarkup(<AcademyLoading />)).toContain(
      "Loading the Academy"
    );
    expect(
      renderToStaticMarkup(<AcademyError reset={() => undefined} />)
    ).toContain("Academy failed to render at");
  });
});

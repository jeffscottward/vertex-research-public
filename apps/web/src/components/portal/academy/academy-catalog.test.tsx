// @vitest-environment jsdom
import { COURSES, type LessonSummary } from "@darkfactory/academy";
import { lessonSummaries, toLessonSummary } from "@darkfactory/academy/lessons";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { DATABASE_COURSE_LESSONS } from "../../../../../../packages/academy/src/lessons/database-courses.test-support.ts";
import {
  AcademyCatalog,
  type AcademyCourseListing,
  AcademyGallery,
} from "./academy-gallery.tsx";
import { DEFAULT_ACADEMY_QUERY } from "./academy-gallery-query.ts";

const testGlobal: typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean } =
  globalThis;
const roots: Root[] = [];
beforeAll(() => {
  testGlobal.IS_REACT_ACT_ENVIRONMENT = true;
});
afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => root.unmount());
  document.body.replaceChildren();
  window.history.replaceState(null, "", "/");
  vi.restoreAllMocks();
});

const dyr = lessonSummaries().filter((lesson) => lesson.course === "dyr");
const qftg: LessonSummary[] = DATABASE_COURSE_LESSONS.map(toLessonSummary)
  .filter(
    (lesson) =>
      lesson.course === "quantfinancetogo" && lesson.kind === "concept"
  )
  .slice(0, 2);
const firstQftg = qftg[0]?.slug ?? "";

const mount = async (node: React.ReactNode) => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () => root.render(node));
  return container;
};

const catalog = (courses: readonly AcademyCourseListing[]) =>
  mount(
    <AcademyCatalog
      courses={courses}
      initialQuery={{ ...DEFAULT_ACADEMY_QUERY, kind: "strategy" }}
      media={{}}
    />
  );

const switchCourse = async (container: HTMLElement, courseId: string) => {
  const pill = container.querySelector(
    `[data-academy-courses] button[data-pill-value="${courseId}"]`
  ) as HTMLButtonElement;
  await act(async () => pill.click());
};

describe("AcademyCatalog", () => {
  it("switches courses via pill bar with zero raw selects and resets filters cleanly", async () => {
    const container = await catalog([
      { course: "dyr", lessons: dyr, sourceCount: 153 },
      { course: "quantfinancetogo", lessons: qftg, sourceCount: 51 },
    ]);
    expect(container.querySelector("select")).toBeNull();
    expect(
      container.querySelector("[data-academy-count]")?.textContent
    ).toContain(`${dyr.length + 2} lessons`);

    // Starts on Define Your Risk with its URL filters preserved.
    expect(
      container.querySelector('[data-course-card="dyr"]')?.textContent
    ).toContain("narrated chart videos");
    expect(
      container.querySelector('[data-academy-course="dyr"]')?.textContent
    ).toContain(`${dyr.length} lessons from 153 Define Your Risk videos`);
    expect(
      container
        .querySelector('[data-academy-course="dyr"] [data-academy-kind]')
        ?.getAttribute("data-academy-kind")
    ).toBe("strategy");
    expect(window.location.search).toBe("?type=strategy");
    expect(container.textContent).toContain(COURSES.dyr.disclaimer);

    // Switch to QuantFinanceToGo: active course card, links, unfiltered lessons, URL untouched.
    await switchCourse(container, "quantfinancetogo");
    const qftgCard = container.querySelector(
      '[data-course-card="quantfinancetogo"]'
    );
    expect(qftgCard?.querySelector("a")?.getAttribute("href")).toBe(
      "/academy/c/quantfinancetogo"
    );
    expect(qftgCard?.textContent).toContain(
      "2 lessons · 51 QuantFinanceToGo videos"
    );
    expect(qftgCard?.textContent).toContain("live animations");
    expect(
      qftgCard?.querySelector(
        `a[href="${COURSES.quantfinancetogo.profileUrl}"]`
      )
    ).not.toBeNull();

    const qftgSection = container.querySelector(
      '[data-academy-course="quantfinancetogo"]'
    );
    expect(qftgSection?.textContent).toContain(
      "2 lessons from 51 QuantFinanceToGo videos"
    );
    expect(qftgSection?.textContent).toContain("link to the source reel");
    expect(qftgSection?.querySelectorAll("[data-lesson-card]")).toHaveLength(2);
    expect(
      qftgSection
        ?.querySelector(`[data-lesson-card="${firstQftg}"]`)
        ?.getAttribute("href")
    ).toBe(`/academy/${firstQftg}`);
    expect(window.location.search).toBe("?type=strategy");
    expect(container.textContent).toContain(
      COURSES.quantfinancetogo.disclaimer
    );
  });

  it("shows a packaged course without lessons as an empty group with its video count", async () => {
    const container = await catalog([
      { course: "dyr", lessons: [], sourceCount: 153 },
      { course: "quantfinancetogo", lessons: qftg, sourceCount: 51 },
    ]);
    const empty = container.querySelector(
      '[data-academy-course="dyr"] [data-course-empty="no-lessons"]'
    );
    expect(empty?.textContent).toContain(
      "No lessons yet: 153 Define Your Risk videos are in the knowledge base."
    );
  });

  it("says a database course with no rows has not been imported yet", async () => {
    const container = await catalog([
      { course: "dyr", lessons: dyr, sourceCount: 153 },
      { course: "quantfinancetogo", lessons: [], sourceCount: 0 },
    ]);
    await switchCourse(container, "quantfinancetogo");
    const empty = container.querySelector(
      '[data-academy-course="quantfinancetogo"] [data-course-empty="not-imported"]'
    );
    expect(empty?.textContent).toContain("Course content not imported yet");
    expect(container.textContent).not.toContain("No lessons yet");
  });

  it("marks an unavailable course on its switcher pill and shows its failure when selected", async () => {
    const container = await catalog([
      { course: "dyr", lessons: dyr, sourceCount: 153 },
      {
        course: "quantfinancetogo",
        lessons: [],
        readFailed: {
          at: "2026-11-15T14:02:30.000Z",
          cause:
            "Academy storage: the database returned an error at 14:02 UTC. Nothing was changed. Try again.",
        },
        sourceCount: 0,
      },
    ]);
    // Read-failed indicator visible even before switching tabs.
    expect(
      container.querySelector(
        '[data-academy-courses] button[data-pill-value="quantfinancetogo"]'
      )?.textContent
    ).toContain("Read failed");
    expect(
      container.querySelectorAll(
        '[data-academy-course="dyr"] [data-lesson-card]'
      ).length
    ).toBeGreaterThan(0);

    await switchCourse(container, "quantfinancetogo");
    const unavailable = container.querySelector(
      '[data-academy-course="quantfinancetogo"] [data-course-empty="read-failed"]'
    );
    expect(unavailable?.textContent).toBe(
      "Lesson read failed at 14:02 UTC: Academy storage: the database returned an error at 14:02 UTC. Nothing was changed. Try again. The other courses are not affected. Reload to retry."
    );
    expect(
      container.querySelector('[data-course-card="quantfinancetogo"]')
        ?.textContent
    ).toContain("Lessons failed to load at 14:02 UTC · reload to retry");
  });

  it("handles an empty courses array gracefully", async () => {
    const container = await catalog([]);
    expect(container.querySelector("[data-course-card]")).toBeNull();
  });
});

describe("AcademyGallery for a database course with no rows", () => {
  it("says the content has not been imported instead of an empty gallery", async () => {
    const container = await mount(
      <AcademyGallery
        course="quantfinancetogo"
        lessons={[]}
        media={{}}
        sourceCount={0}
      />
    );
    expect(
      container.querySelector('[data-course-empty="not-imported"]')?.textContent
    ).toContain("Course content not imported yet");
    expect(container.querySelector("[data-lesson-card]")).toBeNull();
  });
});

describe("AcademyGallery for one course", () => {
  it("takes its copy and disclaimer from the course registry", async () => {
    const container = await mount(
      <AcademyGallery
        course="quantfinancetogo"
        lessons={qftg}
        media={{}}
        sourceCount={51}
      />
    );
    expect(
      container
        .querySelector("[data-academy-gallery]")
        ?.getAttribute("data-academy-gallery")
    ).toBe("quantfinancetogo");
    expect(container.textContent).toContain(COURSES.quantfinancetogo.tagline);
    expect(container.textContent).toContain(
      "2 lessons from 51 QuantFinanceToGo videos (0 tradeable strategies, 2 concept lessons)"
    );
    expect(container.textContent).toContain(
      COURSES.quantfinancetogo.disclaimer
    );
    expect(container.textContent).not.toContain("Define Your Risk");
    expect(
      container.querySelector("#academy-quantfinancetogo-search")
    ).not.toBeNull();
  });
});

// @vitest-environment jsdom
import { lessonSummaries } from "@darkfactory/academy/lessons";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { AcademyGallery } from "./academy-gallery.tsx";
import {
  ACADEMY_PAGE_SIZE,
  type AcademyGalleryQuery,
  DEFAULT_ACADEMY_QUERY,
} from "./academy-gallery-query.ts";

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

const lessons = lessonSummaries();
const first = lessons[0];
if (first === undefined) throw new Error("no lessons");

const mount = async (initialQuery?: AcademyGalleryQuery) => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () =>
    root.render(
      <AcademyGallery
        lessons={lessons}
        media={{
          [first.slug]: {
            captions: "/c.vtt",
            durationSeconds: 61.6,
            thumbnail: "/thumb.jpg",
            video: "/v.mp4",
          },
        }}
        sourceCount={7}
        {...(initialQuery === undefined ? {} : { initialQuery })}
      />
    )
  );
  return container;
};

const changeInput = async (element: HTMLInputElement, value: string) => {
  Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value"
  )?.set?.call(element, value);
  await act(async () =>
    element.dispatchEvent(new Event("input", { bubbles: true }))
  );
};

const chooseSelect = async (
  container: HTMLElement,
  id: string,
  value: string
) => {
  const trigger = container.querySelector(`#${id}`) as HTMLButtonElement;
  await act(async () => trigger.click());
  const option = container.querySelector(
    `#${id}-listbox [data-option-value="${value}"]`
  ) as HTMLElement;
  await act(async () => {
    option.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
  });
};

const cards = (container: HTMLElement) =>
  container.querySelectorAll("[data-lesson-card]");

const firstPage = (count: number) => Math.min(count, ACADEMY_PAGE_SIZE);

const button = (container: HTMLElement, label: string) =>
  [...container.querySelectorAll("button")].find(
    (element) => element.textContent?.trim() === label
  ) as HTMLButtonElement;

const pageCount = Math.ceil(lessons.length / ACADEMY_PAGE_SIZE);

describe("AcademyGallery", () => {
  it("renders inline SVG previews with zero <img> 404 requests and zero native <select> elements", async () => {
    const container = await mount();
    expect(cards(container).length).toBe(firstPage(lessons.length));
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("select")).toBeNull();
    const card = container.querySelector(`[data-lesson-card="${first.slug}"]`);
    expect(card?.querySelector("svg[data-academy-preview]")).not.toBeNull();
    expect(card?.textContent).toContain("62s");
    expect(card?.textContent).toContain(" · ");
    expect(card?.querySelector('[data-slot="badge"]')).toBeNull();
    expect(container.textContent).toContain("from 7 Define Your Risk");
    expect(container.textContent).toContain("Strategy");
    expect(container.textContent).toContain("Concept");
  });

  it("filters by pill bar, every combobox, search, reports no match, and clears", async () => {
    const container = await mount();
    const conceptPill = container.querySelector(
      '[data-academy-kind] button[data-pill-value="concept"]'
    ) as HTMLButtonElement;
    await act(async () => conceptPill.click());
    const concepts = lessons.filter((lesson) => lesson.kind === "concept");
    expect(cards(container).length).toBe(firstPage(concepts.length));
    expect(container.textContent).toContain(
      `Showing ${concepts.length} of ${lessons.length} lessons`
    );
    expect(window.location.search).toBe("?type=concept");
    const allPill = container.querySelector(
      '[data-academy-kind] button[data-pill-value=""]'
    ) as HTMLButtonElement;
    await act(async () => allPill.click());

    for (const [id, value, keep] of [
      [
        "academy-regime",
        first.tags.regime[0] ?? "",
        (l: (typeof lessons)[number]) =>
          l.tags.regime.includes(first.tags.regime[0] as never),
      ],
      [
        "academy-instrument",
        first.tags.instruments[0] ?? "",
        (l: (typeof lessons)[number]) =>
          l.tags.instruments.includes(first.tags.instruments[0] as never),
      ],
      [
        "academy-timeframe",
        first.tags.timeframe,
        (l: (typeof lessons)[number]) =>
          l.tags.timeframe === first.tags.timeframe,
      ],
      [
        "academy-scene",
        first.sceneType,
        (l: (typeof lessons)[number]) => l.sceneType === first.sceneType,
      ],
    ] as const) {
      await chooseSelect(container, id, value);
      expect(cards(container).length).toBe(
        firstPage(lessons.filter(keep).length)
      );
      await chooseSelect(container, id, "");
    }
    const search = container.querySelector(
      "#academy-search"
    ) as HTMLInputElement;
    await changeInput(search, `  ${first.title.toUpperCase()}  `);
    expect(
      container.querySelector(`[data-lesson-card="${first.slug}"]`)
    ).not.toBeNull();
    await changeInput(search, "zzzz no such lesson zzzz");
    expect(cards(container).length).toBe(0);
    expect(container.textContent).toContain("No lesson matches these filters.");
    expect(container.textContent).toContain(`Showing 0 of ${lessons.length}`);
    expect(container.querySelector("[data-academy-pager]")).toBeNull();
    expect(window.location.search).toBe("?q=zzzz+no+such+lesson+zzzz");
    await act(async () => button(container, "Clear").click());
    expect(cards(container).length).toBe(firstPage(lessons.length));
    expect(search.value).toBe("");
    expect(window.location.search).toBe("");
  }, 30_000);

  it("puts the title and lesson count chip in the page header with no rogue theme toggle", async () => {
    const container = await mount();
    const header = container.querySelector("header[data-variant=portal]");
    expect(header?.querySelector("h1")?.textContent).toBe("Academy");
    expect(
      header?.querySelector("[data-academy-count]")?.textContent
    ).toContain(`${lessons.length} lessons`);
    expect(
      header?.querySelector('button[aria-label^="Switch the Academy"]')
    ).toBeNull();
    expect(container.querySelector("[data-slot=panel]")).toBeNull();
    const section = container.querySelector("section[data-academy-course]");
    expect(section?.querySelector("h2")?.textContent).toBe("Lessons");
    expect(section?.querySelector('[role="search"]')).not.toBeNull();
    expect(section?.querySelector("[data-academy-cards]")).not.toBeNull();
  });

  it("pages the grid with Previous and Next, keeping the page in the URL", async () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    const replace = vi.spyOn(window.history, "replaceState");
    const container = await mount();
    expect(replace).not.toHaveBeenCalled();
    const pager = () => container.querySelector("[data-academy-pager]");
    expect(pager()?.textContent).toContain(`Page 1 of ${pageCount}`);
    expect(button(container, "Previous").disabled).toBe(true);
    await act(async () => button(container, "Next").click());
    expect(pager()?.textContent).toContain(`Page 2 of ${pageCount}`);
    expect(window.location.search).toBe("?page=2");
    expect(scroll).toHaveBeenCalledWith({ block: "start" });
    expect(cards(container)[0]?.getAttribute("data-lesson-card")).toBe(
      lessons[ACADEMY_PAGE_SIZE]?.slug
    );
    expect(container.textContent).toContain(
      `${ACADEMY_PAGE_SIZE + 1}–${ACADEMY_PAGE_SIZE * 2} on this page`
    );
    await act(async () => button(container, "Previous").click());
    expect(window.location.search).toBe("");
    for (let page = 1; page < pageCount; page += 1)
      await act(async () => button(container, "Next").click());
    expect(button(container, "Next").disabled).toBe(true);
    expect(cards(container).length).toBe(
      lessons.length - ACADEMY_PAGE_SIZE * (pageCount - 1)
    );
    await changeInput(
      container.querySelector("#academy-search") as HTMLInputElement,
      "a"
    );
    expect(pager()?.textContent ?? "").not.toContain(`Page ${pageCount} of`);
    expect(new URLSearchParams(window.location.search).get("page")).toBeNull();
  }, 30_000);

  it("restores filters and page from the URL query and drops unknown values", async () => {
    window.history.replaceState(
      null,
      "",
      "/academy?type=concept&chart=bogus&page=2#top"
    );
    const concepts = lessons.filter((lesson) => lesson.kind === "concept");
    const container = await mount({
      ...DEFAULT_ACADEMY_QUERY,
      kind: "concept",
      page: 2,
      scene: "bogus",
    });
    expect(
      container
        .querySelector("[data-academy-kind]")
        ?.getAttribute("data-academy-kind")
    ).toBe("concept");
    expect(
      container.querySelector("#academy-scene")?.getAttribute("data-value")
    ).toBe("");
    expect(cards(container)[0]?.getAttribute("data-lesson-card")).toBe(
      concepts[ACADEMY_PAGE_SIZE]?.slug
    );
    expect(
      `${window.location.pathname}${window.location.search}${window.location.hash}`
    ).toBe("/academy?type=concept&page=2#top");
  });
});

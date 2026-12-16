"use client";

import {
  COURSES,
  type Course,
  type CourseId,
  DEFAULT_COURSE_ID,
  type LessonSummary,
} from "@darkfactory/academy";
import { cn, PageHeader, Panel, StatusBadge } from "@darkfactory/ui";
import { ChevronLeft, ChevronRight, ExternalLink, Search } from "lucide-react";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";

import {
  SegmentedPills,
  TerminalSelect,
  type TerminalSelectOption,
} from "../terminal-controls.tsx";
import {
  type AcademyGalleryFilters,
  type AcademyGalleryQuery,
  academyGalleryOptions,
  academyGalleryUrl,
  DEFAULT_ACADEMY_QUERY,
  filterAcademyLessons,
  pageAcademyLessons,
  sanitizeAcademyGalleryQuery,
} from "./academy-gallery-query.ts";
import { AcademyThemeScope } from "./academy-theme.tsx";
import { AcademyLessonThumbnail } from "./academy-thumbnail.tsx";
import { labelOf } from "./labels.ts";

export type AcademyMediaEntry = Readonly<{
  video: string;
  captions: string;
  thumbnail: string;
  durationSeconds: number;
}>;

type Media = Readonly<Record<string, AcademyMediaEntry>>;

export type AcademyGalleryProps = Readonly<{
  lessons: readonly LessonSummary[];
  media: Media;
  sourceCount: number;
  /** Filters and page from the request URL (?q=&type=&regime=&instrument=&timeframe=&chart=&page=). */
  initialQuery?: AcademyGalleryQuery;
  /** Course of the listed lessons (courses.ts); defaults to dyr. */
  course?: CourseId;
}>;

const BUTTON =
  "inline-flex min-h-11 items-center justify-center gap-1 rounded-md border border-border bg-card px-3 text-sm text-foreground transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50";

const toSelectOptions = (
  options: readonly string[]
): readonly TerminalSelectOption[] => [
  { label: "All", value: "" },
  ...options.map((option) => ({ label: labelOf(option), value: option })),
];

/** Lesson and video counts of one course; all copy comes from the course registry. */
const courseDescription = (
  course: Course,
  lessons: readonly LessonSummary[],
  sourceCount: number
) => {
  const strategies = lessons.filter(
    (lesson) => lesson.kind === "strategy"
  ).length;
  return (
    <>
      {lessons.length} lessons from {sourceCount} {course.creator} videos (
      {strategies} tradeable strategies, {lessons.length - strategies} concept
      lessons).{" "}
      {course.narrated
        ? "Each lesson has a chart video with color-coded captions and an interactive example;"
        : "Each lesson has an animated chart, an interactive example and a link to the source reel;"}{" "}
      strategy lessons add a modeled backtest and a paper deployment request
      that respects the master-rule gates.
    </>
  );
};

type CourseLessonsProps = Readonly<{
  course: Course;
  lessons: readonly LessonSummary[];
  media: Media;
  sourceCount: number;
  initialQuery: AcademyGalleryQuery;
  /** Panel heading ("Lessons" on a course page, the course title on /academy). */
  title: string;
  /** Mirror filters and page in the address bar (one gallery per page does). */
  syncUrl: boolean;
}>;

/** One course's lessons: pill bar + styled combobox filters, 3-column vector cards, pager, disclaimer. */
const CourseLessons = ({
  course,
  lessons,
  media,
  sourceCount,
  initialQuery,
  title,
  syncUrl,
}: CourseLessonsProps) => {
  // Control ids stay unique per course.
  const prefix =
    course.id === DEFAULT_COURSE_ID ? "academy" : `academy-${course.id}`;
  const options = useMemo(() => academyGalleryOptions(lessons), [lessons]);
  const [query, setQuery] = useState(() =>
    sanitizeAcademyGalleryQuery(initialQuery, options)
  );
  const panel = useRef<HTMLElement>(null);
  // Any filter change starts again from the first page.
  const set = (key: keyof AcademyGalleryFilters) => (value: string) =>
    setQuery((current) => ({ ...current, [key]: value, page: 1 }));
  const goTo = (page: number) => {
    setQuery((current) => ({ ...current, page }));
    panel.current?.scrollIntoView({ block: "start" });
  };
  // Keeps the filters and page in the address bar so a filtered view can be linked and restored.
  useEffect(() => {
    if (!syncUrl) return;
    const url = academyGalleryUrl(query, window.location);
    const { pathname, search, hash } = window.location;
    if (url !== `${pathname}${search}${hash}`)
      window.history.replaceState(window.history.state, "", url);
  }, [query, syncUrl]);
  const matching = useMemo(
    () => filterAcademyLessons(lessons, query),
    [query, lessons]
  );
  const shown = pageAcademyLessons(matching, query.page);
  const strategyCount = useMemo(
    () => lessons.filter((lesson) => lesson.kind === "strategy").length,
    [lessons]
  );
  const conceptCount = lessons.length - strategyCount;
  const kindPills = useMemo(
    () => [
      { label: "All Types", value: "" },
      ...options.kind.map((kind) => ({
        count: kind === "strategy" ? strategyCount : conceptCount,
        label: kind === "strategy" ? "Strategies" : "Concepts",
        value: kind,
      })),
    ],
    [options.kind, strategyCount, conceptCount]
  );

  return (
    <>
      <section
        aria-labelledby={`${prefix}-lessons-title`}
        className="min-w-0 scroll-mt-20 space-y-4"
        data-academy-course={course.id}
        id={`course-${course.id}`}
        ref={panel}
      >
        <header className="space-y-0.5">
          <h2
            className="font-semibold text-base leading-snug"
            id={`${prefix}-lessons-title`}
          >
            {title}
          </h2>
          <p className="text-muted-foreground text-sm">
            {courseDescription(course, lessons, sourceCount)}
          </p>
        </header>
        <div
          aria-label="Filter lessons"
          className="space-y-3 border-border border-b pb-4"
          role="search"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <SegmentedPills
              ariaLabel="Lesson type"
              groupDataAttrs={{ "data-academy-kind": query.kind }}
              onChange={set("kind")}
              options={kindPills}
              size="default"
              value={query.kind}
            />
            <label
              className="relative min-w-52 flex-1 sm:max-w-xs"
              htmlFor={`${prefix}-search`}
            >
              <span className="sr-only">Search lessons</span>
              <Search
                aria-hidden="true"
                className="pointer-events-none absolute top-3.5 left-2.5 size-4 text-muted-foreground"
              />
              <input
                className="min-h-11 w-full rounded-md border border-border-strong bg-card pr-3 pl-9 text-foreground text-sm focus-visible:outline-2 focus-visible:outline-ring"
                id={`${prefix}-search`}
                onChange={(event) => set("search")(event.target.value)}
                placeholder="Covered call, gamma, IV..."
                type="search"
                value={query.search}
              />
            </label>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <TerminalSelect
              ariaLabel="Market regime"
              className="min-w-40 flex-1 sm:flex-none"
              id={`${prefix}-regime`}
              onChange={set("regime")}
              options={toSelectOptions(options.regime)}
              prefix="Regime"
              value={query.regime}
            />
            <TerminalSelect
              ariaLabel="Instrument"
              className="min-w-40 flex-1 sm:flex-none"
              id={`${prefix}-instrument`}
              onChange={set("instrument")}
              options={toSelectOptions(options.instrument)}
              prefix="Instrument"
              value={query.instrument}
            />
            <TerminalSelect
              ariaLabel="Timeframe"
              className="min-w-36 flex-1 sm:flex-none"
              id={`${prefix}-timeframe`}
              onChange={set("timeframe")}
              options={toSelectOptions(options.timeframe)}
              prefix="Timeframe"
              value={query.timeframe}
            />
            <TerminalSelect
              ariaLabel="Chart"
              className="min-w-36 flex-1 sm:flex-none"
              id={`${prefix}-scene`}
              onChange={set("scene")}
              options={toSelectOptions(options.scene)}
              prefix="Chart"
              value={query.scene}
            />
            <button
              className={BUTTON}
              onClick={() => setQuery(DEFAULT_ACADEMY_QUERY)}
              type="button"
            >
              Clear
            </button>
          </div>
        </div>
        <div className="flex flex-col gap-4">
          <p aria-live="polite" className="text-muted-foreground text-sm">
            Showing {matching.length} of {lessons.length} lessons
            {shown.pageCount > 1
              ? ` · ${shown.from}–${shown.to} on this page`
              : ""}
          </p>
          <ul
            className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3"
            data-academy-cards
          >
            {shown.items.map((lesson) => {
              const entry = media[lesson.slug];
              return (
                <li key={lesson.slug}>
                  <Link
                    className="group flex h-full flex-col overflow-hidden rounded-lg border border-border bg-card transition-colors hover:border-[var(--vx-viz-gold-accent)]/70 focus-visible:outline-2 focus-visible:outline-ring"
                    data-lesson-card={lesson.slug}
                    href={`/academy/${lesson.slug}`}
                    prefetch={false}
                  >
                    <span className="relative block aspect-video w-full border-border border-b bg-[var(--vx-viz-canvas)]">
                      <AcademyLessonThumbnail
                        kind={lesson.kind}
                        sceneType={lesson.sceneType}
                        slug={lesson.slug}
                      />
                      <span
                        className={cn(
                          "absolute top-2.5 left-2.5 rounded-full border px-2.5 py-0.5 font-medium text-xs",
                          lesson.kind === "strategy"
                            ? "border-[var(--vx-viz-gold-accent)]/60 bg-[var(--vx-viz-gold-accent)]/15 text-[var(--vx-viz-gold)]"
                            : "border-[var(--vx-viz-cyan)]/50 bg-[var(--vx-viz-cyan)]/15 text-[var(--vx-viz-cyan)]"
                        )}
                      >
                        {lesson.kind === "strategy" ? "Strategy" : "Concept"}
                      </span>
                      {entry === undefined ? null : (
                        <span className="absolute top-2.5 right-2.5 rounded-full border border-border bg-card/85 px-2 py-0.5 font-mono text-foreground text-xs tabular-nums">
                          {Math.round(entry.durationSeconds)}s
                        </span>
                      )}
                    </span>
                    <span className="flex flex-1 flex-col gap-2 p-3.5">
                      <span className="font-heading font-semibold text-base leading-snug group-hover:underline">
                        {lesson.title}
                      </span>
                      <span className="line-clamp-3 text-muted-foreground text-sm">
                        {lesson.summary}
                      </span>
                      <span className="mt-auto pt-1 text-muted-foreground text-xs">
                        {[
                          ...lesson.tags.regime,
                          ...lesson.tags.instruments.slice(0, 3),
                          lesson.tags.timeframe,
                        ]
                          .map(labelOf)
                          .join(" · ")}
                      </span>
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
          {matching.length === 0 ? (
            <p className="text-muted-foreground text-sm">
              No lesson matches these filters.
            </p>
          ) : null}
        </div>
        {shown.pageCount > 1 ? (
          <nav
            aria-label="Lesson pages"
            className="flex flex-wrap items-center justify-between gap-3 border-border border-t pt-4 text-sm"
            data-academy-pager
          >
            <button
              className={BUTTON}
              disabled={shown.page === 1}
              onClick={() => goTo(shown.page - 1)}
              type="button"
            >
              <ChevronLeft aria-hidden className="size-4" /> Previous
            </button>
            <span className="text-muted-foreground tabular-nums">
              Page {shown.page} of {shown.pageCount}
            </span>
            <button
              className={BUTTON}
              disabled={shown.page === shown.pageCount}
              onClick={() => goTo(shown.page + 1)}
              type="button"
            >
              Next <ChevronRight aria-hidden className="size-4" />
            </button>
          </nav>
        ) : null}
      </section>
      <p className="text-muted-foreground text-xs">{course.disclaimer}</p>
    </>
  );
};

export type AcademyCourseListing = Readonly<{
  course: CourseId;
  lessons: readonly LessonSummary[];
  sourceCount: number;
  /** The course's lessons could not be read: when, and the cause the server named. */
  readFailed?: Readonly<{ at: string; cause: string }>;
}>;

const utcTime = (iso: string): string => `${iso.slice(11, 16)} UTC`;

/** Why a course has no lesson cards, or null when it has some. */
const emptyCourseNotice = (
  listing: AcademyCourseListing
): Readonly<{ state: string; text: string }> | null => {
  const course = COURSES[listing.course];
  if (listing.readFailed !== undefined)
    return {
      state: "read-failed",
      text: `Lesson read failed at ${utcTime(listing.readFailed.at)}: ${listing.readFailed.cause} The other courses are not affected. Reload to retry.`,
    };
  if (listing.lessons.length > 0) return null;
  if (course.store === "database")
    return {
      state: "not-imported",
      text: "Course content not imported yet: run bun run vertex:academy:import on this deployment.",
    };
  return {
    state: "no-lessons",
    text: `No lessons yet: ${listing.sourceCount} ${course.creator} videos are in the knowledge base.`,
  };
};

/** One course's gallery: /academy/c/<course> (the default course also lists on /academy). */
export const AcademyGallery = ({
  lessons,
  media,
  sourceCount,
  initialQuery = DEFAULT_ACADEMY_QUERY,
  course: courseId = DEFAULT_COURSE_ID,
}: AcademyGalleryProps) => {
  const course = COURSES[courseId];
  const notice = emptyCourseNotice({ course: courseId, lessons, sourceCount });
  return (
    <AcademyThemeScope>
      <div className="flex flex-col gap-6" data-academy-gallery={course.id}>
        <PageHeader
          description={course.tagline}
          status={
            <StatusBadge data-academy-count status="neutral">
              {lessons.length} lessons
            </StatusBadge>
          }
          title="Academy"
        />
        {notice === null ? (
          <CourseLessons
            course={course}
            initialQuery={initialQuery}
            lessons={lessons}
            media={media}
            sourceCount={sourceCount}
            syncUrl
            title="Lessons"
          />
        ) : (
          <p
            className="text-muted-foreground text-sm"
            data-course-empty={notice.state}
          >
            {notice.text}
          </p>
        )}
      </div>
    </AcademyThemeScope>
  );
};

export type AcademyCatalogProps = Readonly<{
  courses: readonly AcademyCourseListing[];
  media: Media;
  /** URL filters of the default course's gallery (old /academy?q=... links keep working). */
  initialQuery?: AcademyGalleryQuery;
}>;

/** /academy: clean course switcher pill bar + active course gallery (0 stacked duplicate filters). */
export const AcademyCatalog = ({
  courses,
  media,
  initialQuery = DEFAULT_ACADEMY_QUERY,
}: AcademyCatalogProps) => {
  const firstCourseId = courses[0]?.course ?? DEFAULT_COURSE_ID;
  const [activeCourseId, setActiveCourseId] = useState<CourseId>(firstCourseId);
  const activeListing =
    courses.find((listing) => listing.course === activeCourseId) ?? courses[0];
  const activeCourse =
    activeListing === undefined ? null : COURSES[activeListing.course];
  const activeNotice =
    activeListing === undefined ? null : emptyCourseNotice(activeListing);

  const courseOptions = useMemo(
    () =>
      courses.map((listing) => ({
        ...(listing.readFailed === undefined
          ? { count: listing.lessons.length }
          : { badge: "Unavailable" }),
        label: COURSES[listing.course].title,
        value: listing.course,
      })),
    [courses]
  );

  return (
    <AcademyThemeScope>
      <div
        className="flex flex-col gap-5"
        data-academy-catalog
        data-academy-gallery
      >
        <PageHeader
          description={`Lessons from ${courses.length} creator courses: chart, interactive example, transcript`}
          status={
            <StatusBadge data-academy-count status="neutral">
              {courses.reduce(
                (total, listing) => total + listing.lessons.length,
                0
              )}{" "}
              lessons
            </StatusBadge>
          }
          title="Academy"
        />
        <section
          aria-labelledby="academy-courses-title"
          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-card px-3.5 py-2.5"
        >
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="sr-only" id="academy-courses-title">
              Courses
            </h2>
            <SegmentedPills
              ariaLabel="Select course"
              groupDataAttrs={{ "data-academy-courses": "" }}
              onChange={setActiveCourseId}
              options={courseOptions}
              size="default"
              value={activeCourseId}
            />
          </div>
          {activeListing === undefined || activeCourse === null ? null : (
            <div
              className="flex flex-wrap items-center gap-x-4 gap-y-1 text-muted-foreground text-xs"
              data-course-card={activeCourse.id}
            >
              <span>
                {activeListing.readFailed === undefined
                  ? `${activeListing.lessons.length} lessons · ${activeListing.sourceCount} ${activeCourse.creator} videos`
                  : `Lessons failed to load at ${utcTime(activeListing.readFailed.at)} · reload to retry`}{" "}
                ·{" "}
                {activeCourse.narrated
                  ? "narrated chart videos"
                  : "live animations"}
              </span>
              <Link
                className="inline-flex min-h-11 items-center font-medium text-foreground underline underline-offset-4"
                href={`/academy/c/${activeCourse.id}`}
                prefetch={false}
              >
                Course page
              </Link>
              <a
                className="inline-flex min-h-11 items-center gap-1 font-medium text-foreground underline underline-offset-4"
                href={activeCourse.profileUrl}
                rel="noreferrer"
                target="_blank"
              >
                {activeCourse.creator} on Instagram{" "}
                <ExternalLink aria-hidden className="size-3" />
              </a>
            </div>
          )}
        </section>
        {activeListing === undefined ||
        activeCourse === null ? null : activeNotice === null ? (
          <CourseLessons
            course={activeCourse}
            initialQuery={
              activeCourse.id === DEFAULT_COURSE_ID
                ? initialQuery
                : DEFAULT_ACADEMY_QUERY
            }
            key={activeCourse.id}
            lessons={activeListing.lessons}
            media={media}
            sourceCount={activeListing.sourceCount}
            syncUrl={activeCourse.id === DEFAULT_COURSE_ID}
            title={activeCourse.title}
          />
        ) : (
          <Panel
            data-academy-course={activeCourse.id}
            description={
              activeListing.readFailed === undefined
                ? courseDescription(
                    activeCourse,
                    activeListing.lessons,
                    activeListing.sourceCount
                  )
                : activeCourse.tagline
            }
            headingId={`academy-${activeCourse.id}-lessons-title`}
            id={`course-${activeCourse.id}`}
            title={activeCourse.title}
          >
            <p
              className="text-muted-foreground text-sm"
              data-course-empty={activeNotice.state}
            >
              {activeNotice.text}
            </p>
          </Panel>
        )}
      </div>
    </AcademyThemeScope>
  );
};

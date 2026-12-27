import {
  DatabasePersistenceError,
  type FinvizRepository,
} from "@darkfactory/db/server";
import { implement } from "@orpc/server";

import { appContract } from "../contract.ts";
import {
  FINVIZ_FRESH_HOURS,
  type FinvizStockDetail,
  FinvizStockDetailSchema,
} from "../contracts/finviz.ts";
import {
  FINVIZ_LIST_FRESH_HOURS,
  FinvizIndustriesDetailSchema,
  FinvizListDetailSchema,
} from "../contracts/finviz-lists.ts";
import { finvizTicker } from "../finviz/finviz-page.ts";
import type { ApiContext } from "./context.ts";
import {
  type FinvizAnswer,
  type FinvizDocument,
  HOUR_MS,
  readFinvizDocument,
} from "./finviz-read.ts";
import {
  createFinvizPageSource,
  FINVIZ_INDUSTRIES_URL,
  finvizListUrl,
  finvizStockUrl,
} from "./finviz-source.ts";
import { requireOperator } from "./operator-access.ts";
import { storageNotConfiguredMessage } from "./storage-not-configured.ts";

// finviz.stock, finviz.list, finviz.industries: public Finviz pages for research. Operator sessions
// and the read-only agent viewer only (personal-use data): guests and API keys never reach them. All
// three share one gate, one day count and one pause (finviz-read.ts). Research only: no order path.
// See: docs/vertex-rebuild/designs/finviz-source/design.md and finviz-lists/design.md.

const api = implement(appContract).$context<ApiContext>();

/** Reads per New York day. Page checks by an agent viewer stop earlier, so they never use up the owner's reads. */
export const FINVIZ_DAY_LIMIT = 200;
export const FINVIZ_VIEWER_DAY_LIMIT = 50;

type Failure = (options?: { message?: string }) => Error;
type Failures = Readonly<{
  BUSY: Failure;
  STORAGE_ERROR: Failure;
  UNAVAILABLE: Failure;
}>;

const pageSource = createFinvizPageSource();

const repositoryOf = (
  context: ApiContext,
  errors: unknown
): FinvizRepository => {
  const repository = context.repositories.finviz;
  if (repository === undefined)
    throw (errors as Failures).STORAGE_ERROR({
      message: storageNotConfiguredMessage("Finviz"),
    });
  return repository;
};

/** Reads one document for the caller. BUSY and storage failures are thrown here. */
const readFor = async <T>(
  context: ApiContext,
  errors: unknown,
  documentOf: (repository: FinvizRepository) => FinvizDocument<T>
): Promise<Exclude<FinvizAnswer<T>, Readonly<{ type: "busy" }>>> => {
  const failures = errors as Failures;
  const repository = repositoryOf(context, errors);
  try {
    const answer = await readFinvizDocument({
      dayLimit:
        context.callerIsAgentViewer === true
          ? FINVIZ_VIEWER_DAY_LIMIT
          : FINVIZ_DAY_LIMIT,
      document: documentOf(repository),
      repository,
      source: pageSource,
    });
    if (answer.type === "busy") throw failures.BUSY();
    return answer;
  } catch (error) {
    if (error instanceof DatabasePersistenceError)
      throw failures.STORAGE_ERROR();
    throw error;
  }
};

/** The fields that every Finviz answer has. */
const output = <T>(
  answer: Extract<FinvizAnswer<T>, Readonly<{ type: "detail" }>>,
  url: string
) => ({
  detail: answer.detail,
  fetchedAt: answer.fetchedAt.toISOString(),
  sourceLabel: pageSource.label,
  staleReason: answer.staleReason,
  url,
});

const stock = api.finviz.stock
  .use(requireOperator)
  .handler(async ({ context, input, errors }) => {
    // Missing storage is the answer for every symbol, also for one that Finviz cannot have.
    repositoryOf(context, errors);
    const ticker = finvizTicker(input.symbol);
    if (ticker === null) throw errors.NOT_FOUND();
    const answer = await readFor<FinvizStockDetail>(
      context,
      errors,
      (repository) => ({
        find: () => repository.find(ticker),
        freshMs: FINVIZ_FRESH_HOURS * HOUR_MS,
        problemText: {
          not_covered: "Finviz has no page for this symbol now",
          unreadable: "The Finviz page of this symbol is not in the known form",
        },
        read: () => pageSource.read(ticker),
        save: (read) => repository.saveDetail({ ...read, ticker }),
        saveProblem: (read) => repository.saveProblem({ ...read, ticker }),
        schema: FinvizStockDetailSchema,
      })
    );
    if (answer.type === "not_covered") throw errors.NOT_FOUND();
    if (answer.type === "refused")
      throw errors.UNAVAILABLE({ message: answer.reason });
    return { ...output(answer, finvizStockUrl(ticker)), symbol: input.symbol };
  });

/** A document in finviz_page_snapshots. */
const pageDocument = <T>(
  repository: FinvizRepository,
  page: string,
  document: Pick<FinvizDocument<T>, "freshMs" | "read" | "schema">
): FinvizDocument<T> => ({
  ...document,
  find: () => repository.findPage(page),
  problemText: {
    not_covered: "Finviz does not have this page now",
    unreadable: "This Finviz page is not in the known form",
  },
  save: (read) => repository.savePage({ ...read, page }),
  saveProblem: (read) => repository.savePageProblem({ ...read, page }),
});

const list = api.finviz.list
  .use(requireOperator)
  .handler(async ({ context, input, errors }) => {
    const answer = await readFor(context, errors, (repository) =>
      pageDocument(repository, `list/${input.list}`, {
        freshMs: FINVIZ_LIST_FRESH_HOURS * HOUR_MS,
        read: () => pageSource.readList(input.list),
        schema: FinvizListDetailSchema,
      })
    );
    if (answer.type !== "detail")
      throw errors.UNAVAILABLE({ message: answer.reason });
    return { ...output(answer, finvizListUrl(input.list)), list: input.list };
  });

const industries = api.finviz.industries
  .use(requireOperator)
  .handler(async ({ context, errors }) => {
    const answer = await readFor(context, errors, (repository) =>
      pageDocument(repository, "groups/industry", {
        freshMs: FINVIZ_FRESH_HOURS * HOUR_MS,
        read: () => pageSource.readIndustries(),
        schema: FinvizIndustriesDetailSchema,
      })
    );
    if (answer.type !== "detail")
      throw errors.UNAVAILABLE({ message: answer.reason });
    return output(answer, FINVIZ_INDUSTRIES_URL);
  });

export const finvizRouter = { industries, list, stock };

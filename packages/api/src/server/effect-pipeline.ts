// What: Composable Effect-TS infrastructure primitives for upstream HTTP adapters and bounded pipelines.
// Workerd-safe: uses only Web standard APIs (AbortController, TextDecoder, Response) and Effect.
// Used by: packages/api/src/server/options-chain-yahoo.ts,
//          packages/api/src/server/quantdata-client.ts,
//          packages/api/src/server/flow-collect.ts.
import { Data, Effect, Exit } from "effect";
export class PipelineTimeoutError extends Data.TaggedError(
  "PipelineTimeoutError"
)<{
  readonly message: string;
}> {}

export class PipelineTransportError extends Data.TaggedError(
  "PipelineTransportError"
)<{
  readonly cause?: unknown;
  readonly message: string;
}> {}

export class PipelineResponseTooLargeError extends Data.TaggedError(
  "PipelineResponseTooLargeError"
)<{
  readonly maxBytes: number;
}> {}

export class PipelineInvalidJsonError extends Data.TaggedError(
  "PipelineInvalidJsonError"
)<{
  readonly message: string;
}> {}

export type PipelineFetch = (
  url: string,
  init: RequestInit
) => Promise<Response>;

/**
 * Runs an Effect under a scoped AbortController timeout, guaranteeing timer cleanup
 * via `Effect.acquireUseRelease` on every exit and aborting in-flight work on failure or interruption.
 */
export const withAbortTimeoutEffect = <A, E>(
  timeoutMs: number,
  use: (signal: AbortSignal) => Effect.Effect<A, E>
): Effect.Effect<A, E> =>
  Effect.acquireUseRelease(
    Effect.sync(() => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      return { controller, timer };
    }),
    ({ controller }) => use(controller.signal),
    ({ controller, timer }, exit) =>
      Effect.sync(() => {
        clearTimeout(timer);
        if (Exit.isFailure(exit)) controller.abort();
      })
  );
/**
 * Executes an HTTP fetch with an existing AbortSignal, mapping abort into
 * `PipelineTimeoutError` and any other rejection into `PipelineTransportError`.
 */
export const fetchWithSignalEffect = (
  doFetch: PipelineFetch,
  url: string,
  init: Omit<RequestInit, "signal">,
  signal: AbortSignal
): Effect.Effect<Response, PipelineTimeoutError | PipelineTransportError> =>
  Effect.tryPromise({
    catch: (cause) =>
      signal.aborted
        ? new PipelineTimeoutError({ message: "request timed out" })
        : new PipelineTransportError({ cause, message: "request failed" }),
    try: () => doFetch(url, { ...init, signal }),
  });

/**
 * Streams a Response body up to `maxBytes` UTF-8 bytes. Cancels the reader and fails with
 * `PipelineResponseTooLargeError` when the cap is exceeded.
 */
export const readCappedBodyEffect = (
  response: Response,
  maxBytes: number,
  signal?: AbortSignal
): Effect.Effect<
  string,
  PipelineResponseTooLargeError | PipelineTimeoutError | PipelineTransportError
> =>
  Effect.gen(function* () {
    const reader = yield* Effect.try({
      catch: (cause) =>
        new PipelineTransportError({
          cause,
          message: "response could not be read",
        }),
      try: () => response.body?.getReader(),
    });
    if (reader === undefined) return "";
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const step = yield* Effect.tryPromise({
        catch: (cause) =>
          signal?.aborted
            ? new PipelineTimeoutError({ message: "response read timed out" })
            : new PipelineTransportError({
                cause,
                message: "response could not be read",
              }),
        try: () => reader.read(),
      });
      if (step.done) break;
      size += step.value.byteLength;
      if (size > maxBytes) {
        yield* Effect.tryPromise({
          catch: () => new PipelineResponseTooLargeError({ maxBytes }),
          try: () => reader.cancel(),
        });
        return yield* Effect.fail(
          new PipelineResponseTooLargeError({ maxBytes })
        );
      }
      chunks.push(step.value);
    }
    const merged = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return new TextDecoder().decode(merged);
  });

/** Parses JSON text into `unknown` or fails with `PipelineInvalidJsonError`. */
export const parseJsonEffect = (
  text: string
): Effect.Effect<unknown, PipelineInvalidJsonError> =>
  Effect.try({
    catch: () => new PipelineInvalidJsonError({ message: "invalid JSON" }),
    try: () => JSON.parse(text) as unknown,
  });

/**
 * Runs an isolated async pipeline step inside Effect, catching any rejection into a
 * domain fallback value so one failing step never aborts an enclosing batch.
 */
export const isolateStepEffect = <A>(
  step: () => Promise<A>,
  onFailure: (error: unknown) => A
): Effect.Effect<A> =>
  Effect.tryPromise({
    catch: (error) => error,
    try: step,
  }).pipe(Effect.catch((error) => Effect.succeed(onFailure(error))));

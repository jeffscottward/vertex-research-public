import type { ResearchReadScope } from "./read-scope.tsx";
import {
  classifyVertexFailure,
  type VertexFailure,
  VertexReadError,
} from "./vertex-client.ts";

export type ReadState<Value> =
  | Readonly<{ type: "idle" }>
  | Readonly<{ type: "loading" }>
  | Readonly<{ type: "ready"; value: Value }>
  | Readonly<{ type: "error"; failure: VertexFailure }>;

export interface ReadResource<Input, Value> {
  readonly clear: () => void;
  readonly getSnapshot: () => ReadState<Value>;
  readonly load: (input: Input) => Promise<void>;
  readonly subscribe: (listener: () => void) => () => void;
}

// Request-local, memory-only state. No artifact is retained when a new read begins,
// when its input changes, or after an authorization/transport failure.
export const createReadResource = <Input, Value>(
  read: (input: Input, signal: AbortSignal) => Promise<Value>,
  timeoutMs = 12_000,
  scope?: ResearchReadScope
): ReadResource<Input, Value> => {
  let state: ReadState<Value> = { type: "idle" };
  let stateScopeRevision = scope?.getRevision();
  const suspended: ReadState<Value> = {
    failure: classifyVertexFailure(new VertexReadError("suspended")),
    type: "error",
  };
  let sequence = 0;
  let controller: AbortController | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const listeners = new Set<() => void>();
  const publish = (next: ReadState<Value>): void => {
    state = next;
    stateScopeRevision = scope?.getRevision();
    for (const listener of listeners) listener();
  };
  const cancel = (): void => {
    sequence += 1;
    controller?.abort();
    controller = undefined;
    clearTimeout(timer);
    timer = undefined;
  };
  return {
    clear: () => {
      cancel();
      return publish({ type: "idle" });
    },
    getSnapshot: () =>
      scope?.isCurrent() === false ||
      scope?.getRevision() !== stateScopeRevision
        ? suspended
        : state,
    load: async (input) => {
      cancel();
      if (scope?.isCurrent() === false) {
        publish(suspended);
        return;
      }
      const request = sequence;
      const scopeRevision = scope?.getRevision();
      const active = new AbortController();
      controller = active;
      timer = setTimeout(() => {
        cancel();
        return publish({
          failure: classifyVertexFailure(
            new VertexReadError("timed-out", {
              at: Date.now(),
              seconds: timeoutMs / 1000,
            })
          ),
          type: "error",
        });
      }, timeoutMs);
      try {
        publish({ type: "loading" });
        if (request !== sequence) return;
        const value = await read(input, active.signal);
        if (
          request !== sequence ||
          active.signal.aborted ||
          scope?.isCurrent() === false ||
          scope?.getRevision() !== scopeRevision
        )
          return;
        return publish({ type: "ready", value });
      } catch (error) {
        if (
          request !== sequence ||
          active.signal.aborted ||
          scope?.isCurrent() === false ||
          scope?.getRevision() !== scopeRevision
        )
          return;
        const failure = classifyVertexFailure(error);
        if (failure.kind === "unauthorized") scope?.invalidate();
        return publish({ failure, type: "error" });
      } finally {
        if (request === sequence) {
          clearTimeout(timer);
          timer = undefined;
          controller = undefined;
        }
      }
    },
    subscribe: (listener) => {
      listeners.add(listener);
      const unsubscribeScope = scope?.subscribe(() => {
        cancel();
        return publish(suspended);
      });
      return () => {
        unsubscribeScope?.();
        return listeners.delete(listener);
      };
    },
  };
};

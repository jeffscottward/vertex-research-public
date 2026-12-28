// What: ends a server event stream that stopped delivering without an error, so the caller's normal
// retry path runs. The limit covers the request and each event. Every connection gets its own abort
// signal, linked to the caller's signal, so closing one connection does not stop the retry loop.
// Used by: apps/web/src/components/portal/flow/flow-live-dom-panel.tsx.

const withLimit = <T>(work: Promise<T>, limitMs: number): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`No stream event for ${limitMs / 1000} s`)),
      limitMs
    );
    const settle =
      <V>(done: (value: V) => void) =>
      (value: V): void => {
        clearTimeout(timer);
        done(value);
      };
    work.then(settle(resolve), settle(reject));
  });

/** Yields the stream's events; throws when none arrives for `limitMs`. */
export async function* withSilenceLimit<T>(
  open: (signal: AbortSignal) => Promise<AsyncIterable<T>>,
  limitMs: number,
  signal: AbortSignal
): AsyncGenerator<T, void, undefined> {
  const connection = new AbortController();
  const close = () => connection.abort();
  signal.addEventListener("abort", close, { once: true });
  try {
    const stream = await withLimit(open(connection.signal), limitMs);
    const events = stream[Symbol.asyncIterator]();
    let next = await withLimit(events.next(), limitMs);
    while (!next.done) {
      yield next.value;
      next = await withLimit(events.next(), limitMs);
    }
  } finally {
    signal.removeEventListener("abort", close);
    close();
  }
}

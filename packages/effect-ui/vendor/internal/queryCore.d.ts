/** A span's ids: `Command.SpanContext`, and what the cache keeps of a span. */
export interface SpanContext {
    readonly traceId: string;
    readonly spanId: string;
    readonly sampled: boolean;
}
/** Copies a span's ids, so a stored context doesn't keep the span alive. */
export declare const spanContextOf: (span: SpanContext) => SpanContext;
/** Adds a listener to a set. Returns its removal. */
export declare const addListener: <A>(listeners: Set<A>, listener: A) => () => void;
//# sourceMappingURL=queryCore.d.ts.map
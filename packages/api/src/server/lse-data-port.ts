// Narrow read-only port for London Strategic Edge (LSE) Data 3.0 HTTP upstream.
// Domain/service procedures depend on this port; vendor HTTP/fetch/cache/rate-limit logic
// lives exclusively in lse-data-client.ts.

export type LseDataConfig = Readonly<{
  baseUrl: string;
  apiKey: string;
}>;

export type LseDataFailureKind =
  | "auth_failed"
  | "forbidden"
  | "not_found"
  | "bad_request"
  | "rate_limited"
  | "timeout"
  | "response_too_large"
  | "invalid_response"
  | "transport"
  | "http";

export type LseDataResult<T> =
  | Readonly<{
      ok: true;
      data: T;
      cached: boolean;
    }>
  | Readonly<{
      ok: false;
      kind: LseDataFailureKind;
      status: number | null;
      code: string | null;
      message: string;
      retryAfterSeconds: number | null;
    }>;

export type LseQueryParams = Readonly<
  Record<string, string | number | boolean | undefined>
>;

export interface LseDataPort {
  cooldownSeconds: () => number;
  getCsv: (
    path: string,
    params?: LseQueryParams,
    ttlMs?: number
  ) => Promise<LseDataResult<string>>;
  getJson: (
    path: string,
    params?: LseQueryParams,
    ttlMs?: number
  ) => Promise<LseDataResult<unknown>>;
}

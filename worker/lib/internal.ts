import type { ApiErrorBody, UpstreamCall } from "../../shared/contract";
import { SourceError, type Upstream } from "./upstream";

/**
 * Internal routes (`/api/internal/...`): pieces of a source's work that run as their own Worker request, fetched
 * back through the cached `Api` entrypoint (`SourceContext.internal`). Each piece gets its own CPU budget (the free
 * plan allows 10 ms per request) and its own Workers Cache entry. The front Worker never forwards these paths.
 */
export interface InternalAnswer {
  status: number;
  body: unknown;
  cacheControl: string;
}

/** What a successful piece looks like on the wire. */
export interface InternalBody<T> {
  /** When the piece was produced; tells a cached answer from a fresh one. */
  fetchedAt: string;
  data: T;
  upstream: UpstreamCall[];
}

/**
 * Run one piece. Success is cached for `maxAge` seconds unless one of its upstream calls failed (partial);
 * errors are HTTP 502 and never cached.
 */
export async function answerInternal<T>(source: string, upstream: Upstream, maxAge: number, load: () => Promise<T>): Promise<InternalAnswer> {
  const fetchedAt = new Date().toISOString();
  try {
    const data = await load();
    const body: InternalBody<T> = { fetchedAt, data, upstream: upstream.calls };
    return { status: 200, body, cacheControl: upstream.calls.every((c) => c.ok) ? `public, max-age=${maxAge}` : "no-store" };
  } catch (err) {
    const e = err instanceof SourceError ? err : new SourceError("internal", String((err as Error)?.message ?? err));
    const body: ApiErrorBody = { source, fetchedAt, error: { kind: e.kind, message: e.message }, upstream: upstream.calls };
    return { status: 502, body, cacheControl: "no-store" };
  }
}

/** Clock slack when deciding whether an answer was produced for this request. */
const FRESH_SLACK_MS = 2000;

/**
 * Fetch a piece. Its upstream calls join `upstream` (so the panel's "Details" lists them) only if they were made
 * now: a cached piece sent no requests. A failure is thrown as a SourceError and always leaves a failed call in
 * `upstream`, so the caller's answer counts as partial and isn't cached.
 */
export async function viaInternal<T>(internal: (path: string) => Promise<Response>, upstream: Upstream, name: string, path: string): Promise<T> {
  const started = Date.now();
  let status: number | null = null;
  let body: Partial<InternalBody<T> & ApiErrorBody> | null = null;
  let thrown: unknown = null;
  try {
    const res = await internal(path);
    status = res.status;
    body = (await res.json()) as Partial<InternalBody<T> & ApiErrorBody>;
  } catch (err) {
    thrown = err;
  }
  const calls = Array.isArray(body?.upstream) ? body.upstream : [];
  if (status === 200 && body && body.data !== undefined) {
    if (Date.parse(body.fetchedAt ?? "") >= started - FRESH_SLACK_MS) upstream.calls.push(...calls);
    return body.data;
  }
  upstream.calls.push(...calls);
  if (calls.every((c) => c.ok)) upstream.calls.push({ name, url: path.split("?")[0]!, ok: false, status, ms: Date.now() - started });
  if (body?.error) throw new SourceError(body.error.kind, body.error.message);
  throw new SourceError("internal", `${name}: ${thrown ? String((thrown as Error)?.message ?? thrown) : `unexpected internal answer (HTTP ${status})`}`);
}

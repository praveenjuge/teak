import { Effect, Result } from "effect";
import { fetchRemoteAsset, parseFetcherRequest } from "./fetchAsset";
import { fetchLinkPage, parseFetcherPageRequest } from "./fetchPage";
import {
  HOP_LIMITS,
  parseFetcherHopRequest,
  performHop,
  performStreamedHop,
} from "./hop";
import {
  type JobDeps,
  parseArchiveJob,
  parseArticleJob,
  runArchiveJob,
  runArticleJob,
} from "./jobs";
import {
  FETCHER_ARCHIVE_HEADERS,
  FETCHER_ARCHIVE_PATH,
  FETCHER_ARTICLE_PATH,
  FETCHER_BUSY_STATUS,
  FETCHER_HEADERS,
  FETCHER_HOP_PATH,
  FETCHER_HOP_RESPONSE_HEADERS,
  FETCHER_JOB_HEADER,
  FETCHER_JOB_MAX_BYTES,
  FETCHER_MAX_IN_FLIGHT,
  FETCHER_MAX_JOBS,
  FETCHER_MAX_STREAMS,
  FETCHER_PAGE_PATH,
  FETCHER_PATH,
  FETCHER_PROTOCOL,
  FETCHER_STREAM_PATH,
} from "./protocol";

export const MAX_REQUEST_BYTES = 16 * 1024;
/** The largest body any path takes: a job's page. */
export const MAX_BODY_BYTES = FETCHER_JOB_MAX_BYTES;

const readJob = (request: Request): unknown =>
  Result.try((): unknown =>
    JSON.parse(request.headers.get(FETCHER_JOB_HEADER) ?? "")
  ).pipe(Result.getOrElse(() => null));

const json = (status: number, body: unknown): Response =>
  Response.json(body, { status });

const hopHeaders = (
  facts: {
    contentLength: string | null;
    contentType: string | null;
    location: string | null;
    status: number;
  },
  base: Record<string, string>
): Headers => {
  const headers = new Headers({
    ...base,
    "content-type": "application/octet-stream",
    [FETCHER_HOP_RESPONSE_HEADERS.status]: String(facts.status),
  });
  for (const [name, value] of [
    [FETCHER_HOP_RESPONSE_HEADERS.contentLength, facts.contentLength],
    [FETCHER_HOP_RESPONSE_HEADERS.contentType, facts.contentType],
    [FETCHER_HOP_RESPONSE_HEADERS.location, facts.location],
  ] as const) {
    if (value !== null) {
      headers.set(name, value);
    }
  }
  return headers;
};

export const makeFetcher = (deps: JobDeps) => {
  let inFlight = 0;
  let streams = 0;
  let jobs = 0;
  /**
   * An archive or an article: the page is the body and the job is in
   * FETCHER_JOB_HEADER. Each takes a download slot and a job slot.
   */
  const handleJob = Effect.fn("handleJob")(function* (
    pathname: string,
    request: Request
  ) {
    const raw = readJob(request);
    const archiveJob =
      pathname === FETCHER_ARCHIVE_PATH ? parseArchiveJob(raw) : null;
    const articleJob =
      pathname === FETCHER_ARTICLE_PATH ? parseArticleJob(raw) : null;
    if (!(archiveJob || articleJob)) {
      return json(400, { error: "invalid_request" });
    }
    if (inFlight >= FETCHER_MAX_IN_FLIGHT || jobs >= FETCHER_MAX_JOBS) {
      return json(FETCHER_BUSY_STATUS, { error: "busy" });
    }
    inFlight += 1;
    jobs += 1;
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        inFlight -= 1;
        jobs -= 1;
      })
    );
    const body = new Uint8Array(
      yield* Effect.promise(() => request.arrayBuffer())
    );
    if (body.byteLength > MAX_BODY_BYTES) {
      return json(422, { error: "skipped", reason: "too_large" });
    }
    if (articleJob) {
      return json(200, yield* runArticleJob(articleJob, body));
    }
    const outcome = yield* runArchiveJob(
      archiveJob as NonNullable<typeof archiveJob>,
      body,
      deps,
      request.signal
    );
    if (!outcome.ok) {
      return json(422, { error: "skipped", reason: outcome.reason });
    }
    return new Response(outcome.value.html, {
      headers: {
        "content-type": "text/html; charset=utf-8",
        [FETCHER_ARCHIVE_HEADERS.baseUrl]: outcome.value.baseUrl,
        [FETCHER_ARCHIVE_HEADERS.kind]: outcome.value.kind,
      },
      status: 200,
    });
  }, Effect.scoped);
  const release = () =>
    Effect.sync(() => {
      inFlight -= 1;
    });
  return Effect.fn("fetcher")(function* (request: Request) {
    const { pathname } = new URL(request.url);
    if (request.method === "GET" && pathname === "/health") {
      return json(200, {
        inFlight,
        jobs,
        ok: true,
        protocol: FETCHER_PROTOCOL,
      });
    }
    if (
      request.method === "POST" &&
      (pathname === FETCHER_ARCHIVE_PATH || pathname === FETCHER_ARTICLE_PATH)
    ) {
      return yield* handleJob(pathname, request);
    }
    if (
      request.method !== "POST" ||
      !(
        pathname === FETCHER_PATH ||
        pathname === FETCHER_PAGE_PATH ||
        pathname === FETCHER_HOP_PATH ||
        pathname === FETCHER_STREAM_PATH
      )
    ) {
      return json(404, { error: "not_found" });
    }
    const body = yield* Effect.promise(() => request.text());
    if (body.length > MAX_REQUEST_BYTES) {
      return json(400, { error: "invalid_request" });
    }
    const parsedResult = Result.try((): unknown => JSON.parse(body));
    if (Result.isFailure(parsedResult)) {
      return json(400, { error: "invalid_request" });
    }
    const parsed = parsedResult.success;
    if (pathname === FETCHER_HOP_PATH) {
      const hopRequest = parseFetcherHopRequest(parsed);
      if (!hopRequest) {
        return json(400, { error: "invalid_request" });
      }
      if (inFlight >= FETCHER_MAX_IN_FLIGHT) {
        return json(FETCHER_BUSY_STATUS, { error: "busy" });
      }
      inFlight += 1;
      yield* Effect.addFinalizer(release);
      const outcome = yield* performHop(hopRequest, deps, request.signal);
      if (!outcome.ok) {
        return json(422, { error: "skipped", reason: outcome.reason });
      }
      return new Response(new Uint8Array(outcome.body), {
        headers: hopHeaders(outcome, {
          "content-length": String(outcome.body.byteLength),
        }),
        status: 200,
      });
    }
    if (pathname === FETCHER_STREAM_PATH) {
      const hopRequest = parseFetcherHopRequest(parsed, HOP_LIMITS.streamed);
      if (!hopRequest) {
        return json(400, { error: "invalid_request" });
      }
      if (inFlight >= FETCHER_MAX_IN_FLIGHT || streams >= FETCHER_MAX_STREAMS) {
        return json(FETCHER_BUSY_STATUS, { error: "busy" });
      }
      inFlight += 1;
      streams += 1;
      let released = false;
      const finish = () => {
        if (released) {
          return;
        }
        released = true;
        inFlight -= 1;
        streams -= 1;
      };
      const outcome = yield* performStreamedHop(
        hopRequest,
        deps,
        request.signal,
        finish
      ).pipe(Effect.onError(() => Effect.sync(finish)));
      if (!outcome.ok) {
        return json(422, { error: "skipped", reason: outcome.reason });
      }
      return new Response(outcome.body, {
        headers: hopHeaders(outcome, {}),
        status: 200,
      });
    }
    if (pathname === FETCHER_PAGE_PATH) {
      const pageRequest = parseFetcherPageRequest(parsed);
      if (!pageRequest) {
        return json(400, { error: "invalid_request" });
      }
      if (inFlight >= FETCHER_MAX_IN_FLIGHT) {
        return json(FETCHER_BUSY_STATUS, { error: "busy" });
      }
      inFlight += 1;
      yield* Effect.addFinalizer(release);
      const { ok, ...outcome } = yield* fetchLinkPage(
        pageRequest,
        deps,
        request.signal
      );
      return ok
        ? json(200, outcome)
        : json(422, { error: "skipped", ...outcome });
    }
    const fetcherRequest = parseFetcherRequest(parsed);
    if (!fetcherRequest) {
      return json(400, { error: "invalid_request" });
    }
    if (inFlight >= FETCHER_MAX_IN_FLIGHT) {
      return json(FETCHER_BUSY_STATUS, { error: "busy" });
    }
    inFlight += 1;
    yield* Effect.addFinalizer(release);
    const outcome = yield* fetchRemoteAsset(
      fetcherRequest,
      deps,
      request.signal
    );
    if (!outcome.ok) {
      return json(422, {
        error: "skipped",
        reason: outcome.reason,
        ...(outcome.status === undefined ? {} : { status: outcome.status }),
      });
    }
    const headers = new Headers({
      "content-length": String(outcome.bytes.byteLength),
      "content-type": "application/octet-stream",
      [FETCHER_HEADERS.contentType]: outcome.contentType,
    });
    if (outcome.width && outcome.height) {
      headers.set(FETCHER_HEADERS.width, String(outcome.width));
      headers.set(FETCHER_HEADERS.height, String(outcome.height));
    }
    return new Response(new Uint8Array(outcome.bytes), {
      headers,
      status: 200,
    });
  }, Effect.scoped);
};

// Worker tests supply the same Promise-returning fetch interface as a Container stub.
export const createFetcherHandler = (deps: JobDeps) => {
  const handle = makeFetcher(deps);
  return (request: Request) =>
    Effect.runPromise(handle(request), { signal: request.signal });
};

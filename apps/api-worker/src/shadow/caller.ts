// The account a shadow read runs as. It travels with the request object the
// ShadowReads entrypoint (or the admin-only `/internal/shadow/reads`) builds,
// never through the environment or a header, so neither deployment config
// nor a public request can name one.

const callers = new WeakMap<Request, string>();

/** Marks a request teak-api builds itself as a shadow read for `teakUserId`. */
export const asShadowRead = (request: Request, teakUserId: string): Request => {
  callers.set(request, teakUserId);
  return request;
};

/** The account a request runs as when it is a shadow read, else null. */
export const shadowCallerOf = (request: Request): string | null =>
  callers.get(request) ?? null;

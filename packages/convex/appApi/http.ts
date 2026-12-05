import { makeFunctionReference } from "convex/server";
import {
  ConvexError,
  convexToJson,
  type JSONValue,
  jsonToConvex,
  type Value,
} from "convex/values";
import { type ActionCtx, httpAction } from "../_generated/server";
import { rememberAppApiSession } from "../appApiSessions";
import { convexFailureKind } from "../convexFailures";
import { UPDATE_REQUIRED_CODE } from "../movedAccount";
import {
  buildRateLimitHeaders,
  CONVEX_ERROR_STATUS,
  errorResponse,
  json,
  SERVICE_BUSY_ERROR,
} from "../publicApi/http/shared";
import { getCallerSessionId } from "../securitySessions";
import {
  type AppApiFunction,
  type AppApiFunctionName,
  appApiFunctionFor,
} from "../shared/appApiContract";
import { PUBLIC_API_CORS_HEADERS } from "../shared/publicApiHeaders";

const ALLOWED_METHODS = "POST, OPTIONS";

const withAppHeaders = (response: Response): Response => {
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(PUBLIC_API_CORS_HEADERS)) {
    headers.set(key, value);
  }
  headers.set("Access-Control-Allow-Methods", ALLOWED_METHODS);
  if (!headers.has("X-Request-Id")) {
    headers.set("X-Request-Id", crypto.randomUUID());
  }
  return new Response(response.body, { status: response.status, headers });
};

const errorMessage = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

const invalidInput = (message: string) =>
  errorResponse(400, "INVALID_INPUT", message);

/** The request body as the function's arguments: a JSON object, `{}` when empty. */
const isArgsObject = (value: unknown): value is Record<string, Value> =>
  Object.prototype.toString.call(value) === "[object Object]";

const readArgs = async (
  request: Request
): Promise<Record<string, Value> | Response> => {
  const text = await request.text();
  if (!text.trim()) {
    return {};
  }
  let args: unknown;
  try {
    args = jsonToConvex(JSON.parse(text) as JSONValue);
  } catch (error) {
    return invalidInput(
      error instanceof SyntaxError
        ? "The request body must be JSON"
        : `The request body is invalid: ${errorMessage(error)}`
    );
  }
  // Checked once decoded: `{"$integer": …}` is a JSON object but a number.
  return isArgsObject(args)
    ? args
    : invalidInput("The request body must be a JSON object");
};

const run = (
  ctx: ActionCtx,
  { kind, name }: AppApiFunction,
  args: Record<string, Value>
): Promise<unknown> => {
  switch (kind) {
    case "query":
      return ctx.runQuery(makeFunctionReference<"query">(name), args);
    case "mutation":
      return ctx.runMutation(makeFunctionReference<"mutation">(name), args);
    default:
      return ctx.runAction(makeFunctionReference<"action">(name), args);
  }
};

// The public API's statuses, and the codes only the apps' functions throw.
const APP_ERROR_STATUS = new Map<string, number>([
  ...(Object.entries(CONVEX_ERROR_STATUS) as [string, number][]),
  ["RATE_LIMITED", 429],
  ["UNAUTHENTICATED", 401],
  [UPDATE_REQUIRED_CODE, 403],
]);

/**
 * A function's ConvexError keeps its data, so an app reads the same code and
 * fields it reads from the Convex client today.
 */
const convexErrorResponse = (error: ConvexError<Value>): Response => {
  const { data } = error;
  const fields =
    data && typeof data === "object" && !Array.isArray(data)
      ? (data as Record<string, Value>)
      : {};
  const code = typeof fields.code === "string" ? fields.code : "BAD_REQUEST";
  let message = error.message;
  if (typeof fields.message === "string") {
    message = fields.message;
  } else if (typeof data === "string") {
    message = data;
  }
  const retryAt =
    typeof fields.retryAt === "number" && Number.isFinite(fields.retryAt)
      ? fields.retryAt
      : undefined;
  return json(
    APP_ERROR_STATUS.get(code) ?? 400,
    { code, error: message, data: convexToJson(data ?? null) },
    code === "RATE_LIMITED" ? buildRateLimitHeaders(retryAt) : undefined
  );
};

const failureResponse = (name: AppApiFunctionName, error: unknown) => {
  const kind = convexFailureKind(error);
  // Convex names a bad cursor with a ConvexError of its own. Its own code
  // lets an app start the list again from the top.
  if (kind === "invalidCursor") {
    return json(400, {
      code: "INVALID_CURSOR",
      error: "The pagination cursor is invalid",
    });
  }
  if (error instanceof ConvexError) {
    return convexErrorResponse(error);
  }
  switch (kind) {
    case "invalidArguments":
      // Usually the request's own arguments; logged, since a validator a
      // function calls inside itself fails the same way.
      // Only the reason: Convex's message goes on to quote the arguments.
      console.warn("[appApi] arguments refused", {
        function: name,
        error: errorMessage(error).split("\n")[0],
      });
      return invalidInput(errorMessage(error));
    case "rateLimitContention":
    case "writeConflict":
      return SERVICE_BUSY_ERROR();
    default:
      console.error("[appApi] function failed", {
        function: name,
        error: errorMessage(error),
      });
      return errorResponse(500, "INTERNAL_ERROR", "Something went wrong");
  }
};

const answer = async (ctx: ActionCtx, request: Request): Promise<Response> => {
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204 });
  }
  const fn = appApiFunctionFor(new URL(request.url).pathname);
  if (!fn) {
    return errorResponse(404, "NOT_FOUND", "Not found");
  }
  if (request.method !== "POST") {
    return errorResponse(405, "METHOD_NOT_ALLOWED", "Use POST", undefined, {
      Allow: ALLOWED_METHODS,
    });
  }
  const args = await readArgs(request);
  if (args instanceof Response) {
    return args;
  }
  try {
    // Before the call: with OLD_BUILDS_MUST_UPDATE on, a session the app API
    // never served is an old build's.
    await rememberAppApiSession(ctx, () => getCallerSessionId(ctx));
    // Convex returns null for a function that returns nothing.
    const result = (await run(ctx, fn, args)) ?? null;
    return json(200, convexToJson(result as Value));
  } catch (error) {
    return failureResponse(fn.name, error);
  }
};

/**
 * `POST /app/<module>/<name>`: runs that app function as the request's
 * AuthKit session (its `Authorization: Bearer` token), which Convex reads for
 * the function exactly as it does for the Convex client.
 */
export const handleAppApiRequest = async (
  ctx: ActionCtx,
  request: Request
): Promise<Response> => withAppHeaders(await answer(ctx, request));

export const appApiV1 = httpAction(handleAppApiRequest);

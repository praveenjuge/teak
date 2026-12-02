import { makeFunctionReference } from "convex/server";
import {
  ConvexError,
  convexToJson,
  type JSONValue,
  jsonToConvex,
  type Value,
} from "convex/values";
import { type ActionCtx, httpAction } from "../_generated/server";
import { convexFailureKind } from "../convexFailures";
import {
  CONVEX_ERROR_STATUS,
  errorResponse,
  json,
  SERVICE_BUSY_ERROR,
} from "../publicApi/http/shared";
import {
  APP_API_FUNCTIONS,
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

const invalidInput = (message: string) =>
  errorResponse(400, "INVALID_INPUT", message);

/** The request body as the function's arguments: a JSON object, `{}` when empty. */
const readArgs = async (
  request: Request
): Promise<Record<string, Value> | Response> => {
  const text = await request.text();
  if (!text.trim()) {
    return {};
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return invalidInput("The request body must be JSON");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return invalidInput("The request body must be a JSON object");
  }
  try {
    return jsonToConvex(parsed as JSONValue) as Record<string, Value>;
  } catch (error) {
    return invalidInput(
      error instanceof Error ? error.message : "The request body is invalid"
    );
  }
};

const run = (
  ctx: ActionCtx,
  name: AppApiFunctionName,
  args: Record<string, Value>
): Promise<unknown> => {
  switch (APP_API_FUNCTIONS[name]) {
    case "query":
      return ctx.runQuery(makeFunctionReference<"query">(name), args);
    case "mutation":
      return ctx.runMutation(makeFunctionReference<"mutation">(name), args);
    default:
      return ctx.runAction(makeFunctionReference<"action">(name), args);
  }
};

// The codes the apps' functions throw that the public API never does.
const APP_ERROR_STATUS: Partial<Record<string, number>> = {
  ...CONVEX_ERROR_STATUS,
  RATE_LIMITED: 429,
  UNAUTHENTICATED: 401,
};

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
  return json(APP_ERROR_STATUS[code] ?? 400, {
    code,
    error: message,
    data: convexToJson(data ?? null),
  });
};

const failureResponse = (name: AppApiFunctionName, error: unknown) => {
  if (error instanceof ConvexError) {
    return convexErrorResponse(error);
  }
  switch (convexFailureKind(error)) {
    case "invalidArguments":
      return invalidInput(
        error instanceof Error ? error.message : "Invalid arguments"
      );
    case "invalidCursor":
      return invalidInput("The pagination cursor is invalid");
    case "rateLimitContention":
    case "writeConflict":
      return SERVICE_BUSY_ERROR();
    default:
      console.error("[appApi] function failed", {
        function: name,
        error: error instanceof Error ? error.message : String(error),
      });
      return errorResponse(500, "INTERNAL_ERROR", "Something went wrong");
  }
};

const answer = async (ctx: ActionCtx, request: Request): Promise<Response> => {
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204 });
  }
  const name = appApiFunctionFor(new URL(request.url).pathname);
  if (!name) {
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
    // Convex returns null for a function that returns nothing.
    const result = (await run(ctx, name, args)) ?? null;
    return json(200, convexToJson(result as Value));
  } catch (error) {
    return failureResponse(name, error);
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

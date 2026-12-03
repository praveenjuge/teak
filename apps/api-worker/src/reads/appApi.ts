import type { AppApiFunctionName } from "@teak/convex/shared/appApiContract";
import { PUBLIC_API_CORS_HEADERS } from "@teak/convex/shared/publicApiHeaders";
import {
  convexToJson,
  type JSONValue,
  jsonToConvex,
  type Value,
} from "convex/values";
import { z } from "zod";
import type { ReadContext } from "./context";

// The app API's envelope on teak-api, as `packages/convex/appApi/http.ts`
// answers it: `POST /app/<module>/<name>` with the function's arguments as
// the JSON body, answered with its result as Convex JSON, or `{ code,
// error, data }` with the status Convex gives that code. Each read is
// registered with a zod schema for its arguments (strict, as Convex's
// validators are) and a function that runs it.

export interface AppRead<A = unknown> {
  args: z.ZodType<A>;
  run: (ctx: ReadContext, args: A) => unknown;
}

/** A read with typed arguments. */
export const appRead = <S extends z.ZodType>(
  args: S,
  run: (ctx: ReadContext, args: z.infer<S>) => unknown
): AppRead => ({ args, run: run as AppRead["run"] });

export type AppReads = Partial<Record<AppApiFunctionName, AppRead>>;

/**
 * A ConvexError a read throws on Convex: its data (usually `{ code,
 * message }`) reaches the app as the error's code, message and data.
 */
export class ReadError extends Error {
  readonly data: Value;

  constructor(data: Value) {
    const fields =
      data && typeof data === "object" && !Array.isArray(data)
        ? (data as Record<string, Value>)
        : {};
    super(typeof fields.message === "string" ? fields.message : String(data));
    this.name = "ReadError";
    this.data = data;
  }
}

/** A pagination cursor the read can't continue from. */
export class InvalidCursorError extends Error {
  constructor() {
    super("The pagination cursor is invalid");
    this.name = "InvalidCursorError";
  }
}

// The public API's statuses (`CONVEX_ERROR_STATUS`), and the codes only
// the apps' functions throw.
export const APP_ERROR_STATUS = new Map<string, number>([
  ["CONFLICT", 409],
  ["FOLDER_LIMIT", 409],
  ["HIGHLIGHT_LIMIT", 409],
  ["NO_ARTICLE", 409],
  ["QUOTE_NOT_FOUND", 422],
  ["LIMIT_REACHED", 409],
  ["NOT_FOUND", 404],
  ["NOT_IN_TRASH", 409],
  ["PAGE_SNAPSHOT_TOO_LARGE", 413],
  ["RULE_LIMIT", 409],
  ["SMART_FOLDER", 409],
  ["TAG_EXISTS", 409],
  ["TAG_OPERATION_RUNNING", 409],
  ["RATE_LIMITED", 429],
  ["UNAUTHENTICATED", 401],
]);

/** An answer as it crosses back out of the Durable Object. */
export interface ReadResponse {
  body: string;
  headers: string[][];
  status: number;
}

/** The headers every app API answer carries (`withAppHeaders`). */
export const appApiHeaders = (): [string, string][] => [
  ...Object.entries({
    ...PUBLIC_API_CORS_HEADERS,
    "Access-Control-Allow-Methods": "POST, OPTIONS",
  }),
  ["X-Request-Id", crypto.randomUUID()],
];

/** A JSON answer with the app API's headers. */
export const appAnswer = (status: number, body: unknown): ReadResponse => ({
  status,
  body: JSON.stringify(body),
  headers: [
    ...appApiHeaders(),
    ["Cache-Control", "no-store"],
    ["Content-Type", "application/json; charset=utf-8"],
  ],
});

const invalidInput = (error: string) =>
  appAnswer(400, { code: "INVALID_INPUT", error });

const isPlainObject = (value: unknown): value is Record<string, Value> =>
  Object.prototype.toString.call(value) === "[object Object]";

/** A zod issue as the first line of Convex's ArgumentValidationError. */
const argumentError = (error: z.ZodError): string => {
  const [issue] = error.issues;
  let reason = "Value does not match validator.";
  if (issue?.code === "unrecognized_keys") {
    reason = `Object contains extra field \`${issue.keys[0]}\` that is not in the validator.`;
  } else if (
    issue?.code === "invalid_type" &&
    issue.input === undefined &&
    issue.path.length > 0
  ) {
    reason = `Object is missing the required field \`${String(issue.path.at(-1))}\`. Consider wrapping the field validator in \`v.optional(...)\` if this is expected.`;
  }
  const path = issue?.path.length ? `.${issue.path.join(".")}` : ".";
  return `ArgumentValidationError: ${reason}\n\nPath: ${path}`;
};

/**
 * A request body checked against a function's arguments, as Convex checks
 * them before the function runs: the arguments, or the 400 that refuses them.
 */
export const parseAppArgs = <A>(
  schema: z.ZodType<A>,
  body: string
): { args: A } | { answer: ReadResponse } => {
  let args: Value = {};
  if (body.trim()) {
    try {
      args = jsonToConvex(JSON.parse(body) as JSONValue);
    } catch (error) {
      return {
        answer: invalidInput(
          error instanceof SyntaxError
            ? "The request body must be JSON"
            : `The request body is invalid: ${(error as Error).message}`
        ),
      };
    }
  }
  if (!isPlainObject(args)) {
    return { answer: invalidInput("The request body must be a JSON object") };
  }
  // With the input on each issue, a present value of the wrong type isn't
  // reported as a missing field.
  const parsed = schema.safeParse(args, { reportInput: true });
  return parsed.success
    ? { args: parsed.data }
    : { answer: invalidInput(argumentError(parsed.error)) };
};

// RateLimit-Reset and Retry-After are delta-seconds, as the app API sends
// them with a RATE_LIMITED refusal (`buildRateLimitHeaders`).
const rateLimitHeaders = (retryAt: unknown): string[][] => {
  if (!(typeof retryAt === "number" && Number.isFinite(retryAt))) {
    return [];
  }
  const seconds = String(Math.max(1, Math.ceil((retryAt - Date.now()) / 1000)));
  return [
    ["RateLimit-Remaining", "0"],
    ["RateLimit-Reset", seconds],
    ["Retry-After", seconds],
  ];
};

/** What the app API answers for a function that threw. */
export const appFailure = (error: unknown, kind: string): ReadResponse => {
  if (error instanceof InvalidCursorError) {
    return appAnswer(400, {
      code: "INVALID_CURSOR",
      error: "The pagination cursor is invalid",
    });
  }
  if (error instanceof ReadError) {
    const fields = isPlainObject(error.data) ? error.data : {};
    const code = typeof fields.code === "string" ? fields.code : "BAD_REQUEST";
    const answer = appAnswer(APP_ERROR_STATUS.get(code) ?? 400, {
      code,
      error: error.message,
      data: convexToJson(error.data),
    });
    return code === "RATE_LIMITED"
      ? {
          ...answer,
          headers: [...answer.headers, ...rateLimitHeaders(fields.retryAt)],
        }
      : answer;
  }
  console.error(`[appApi] ${kind} failed`, {
    error: error instanceof Error ? error.message : String(error),
  });
  return appAnswer(500, {
    code: "INTERNAL_ERROR",
    error: "Something went wrong",
  });
};

/** Runs one app read on its request body, answered as the app API answers. */
export const runAppRead = async (
  read: AppRead,
  ctx: ReadContext,
  body: string
): Promise<ReadResponse> => {
  const parsed = parseAppArgs(read.args, body);
  if ("answer" in parsed) {
    return parsed.answer;
  }
  try {
    const result = (await read.run(ctx, parsed.args)) ?? null;
    return appAnswer(200, convexToJson(result as Value));
  } catch (error) {
    return appFailure(error, "read");
  }
};

/**
 * Convex's `v.id(table)`: a string shaped as a Convex ID, which teak-api
 * keeps as text. Convex refuses one that doesn't decode; teak-api can't
 * check the table or checksum an ID encodes, so a well-shaped ID of another
 * table reads as a missing row.
 */
export const convexId = () => z.string().regex(/^[0-9a-z]{31,37}$/u);

/** `paginationOptsValidator`. */
export const paginationOpts = z.strictObject({
  numItems: z.number(),
  cursor: z.string().nullable(),
  endCursor: z.string().nullable().optional(),
  id: z.number().optional(),
  maximumRowsRead: z.number().optional(),
  maximumBytesRead: z.number().optional(),
});

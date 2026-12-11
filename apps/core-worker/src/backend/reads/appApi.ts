import type { AppApiFunctionName } from "@teak/shared/appApiContract";
import { PUBLIC_API_CORS_HEADERS } from "@teak/shared/publicApiHeaders";
import {
  fromWireJson,
  type JSONValue,
  toWireJson,
  type Value,
} from "@teak/shared/wireValue";
import { Effect } from "effect";
import { z } from "zod";
import { log } from "../../services/logging";
import type { ReadContext } from "./context";

// The app API's envelope in the backend: `POST /app/<module>/<name>` with the
// function's arguments as the JSON body, answered with its result in the
// app's wire format (`toWireJson`), or `{ code, error, data }` with the
// status `APP_ERROR_STATUS` gives that code. Each read is registered with a
// strict zod schema for its arguments and a function that runs it.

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
 * An expected failure a read or write throws: its data (usually `{ code,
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

// The public API's statuses (`V1_ERROR_STATUS`), and the codes only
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

/** A zod issue as the first line of the argument error the app reads. */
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
 * A request body checked against a function's arguments before the
 * function runs: the arguments, or the 400 that refuses them.
 */
export const parseAppArgs = <A>(
  schema: z.ZodType<A>,
  body: string
): { args: A } | { answer: ReadResponse } => {
  let args: Value = {};
  if (body.trim()) {
    try {
      args = fromWireJson(JSON.parse(body) as JSONValue);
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

/**
 * What the app API answers for a function that threw, and whether that was
 * an internal failure (logged by the caller).
 */
const failureAnswer = (
  error: unknown
): { answer: ReadResponse; internal: boolean } => {
  if (error instanceof InvalidCursorError) {
    return {
      answer: appAnswer(400, {
        code: "INVALID_CURSOR",
        error: "The pagination cursor is invalid",
      }),
      internal: false,
    };
  }
  if (error instanceof ReadError) {
    const fields = isPlainObject(error.data) ? error.data : {};
    const code = typeof fields.code === "string" ? fields.code : "BAD_REQUEST";
    const answer = appAnswer(APP_ERROR_STATUS.get(code) ?? 400, {
      code,
      error: error.message,
      data: toWireJson(error.data),
    });
    return {
      answer:
        code === "RATE_LIMITED"
          ? {
              ...answer,
              headers: [...answer.headers, ...rateLimitHeaders(fields.retryAt)],
            }
          : answer,
      internal: false,
    };
  }
  return {
    answer: appAnswer(500, {
      code: "INTERNAL_ERROR",
      error: "Something went wrong",
    }),
    internal: true,
  };
};

const errorMessage = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/** What the app API answers for a function that threw (logs an internal one). */
export const appFailure = (error: unknown, kind: string): ReadResponse => {
  const { answer, internal } = failureAnswer(error);
  if (internal) {
    log.error(`[appApi] ${kind} failed`, { error: errorMessage(error) });
  }
  return answer;
};

/** `appFailure` as an Effect: an internal failure is logged through Effect. */
export const appFailureAnswer = (error: unknown, kind: string) => {
  const { answer, internal } = failureAnswer(error);
  return internal
    ? Effect.as(
        Effect.logError(`[appApi] ${kind} failed`, {
          error: errorMessage(error),
        }),
        answer
      )
    : Effect.succeed(answer);
};

/**
 * Runs an app function's code, which may throw or reject: what it throws
 * is the failure the app API answers.
 */
export const appAttempt = <A>(run: () => A | PromiseLike<A>) =>
  Effect.tryPromise({
    try: () => Promise.resolve().then(run),
    catch: (error): unknown => error,
  });

/** One app read on its request body, answered as the app API answers. */
export const appReadAnswer = Effect.fn("appReadAnswer")(function* (
  read: AppRead,
  ctx: ReadContext,
  body: string
) {
  const parsed = parseAppArgs(read.args, body);
  if ("answer" in parsed) {
    return parsed.answer;
  }
  return yield* appAttempt(() => read.run(ctx, parsed.args)).pipe(
    Effect.map((result) =>
      appAnswer(200, toWireJson((result ?? null) as Value))
    ),
    Effect.catch((error) => appFailureAnswer(error, "read"))
  );
});

/** `appReadAnswer` as a Promise. */
export const runAppRead = (
  read: AppRead,
  ctx: ReadContext,
  body: string
): Promise<ReadResponse> => Effect.runPromise(appReadAnswer(read, ctx, body));

/**
 * A document ID argument: 31 to 37 lowercase letters and digits, kept as
 * text. The backend checks only the shape, so a well-shaped ID of another table
 * reads as a missing row.
 */
export const documentId = () => z.string().regex(/^[0-9a-z]{31,37}$/u);

/** `paginationOptsValidator`. */
export const paginationOpts = z.strictObject({
  numItems: z.number(),
  cursor: z.string().nullable(),
  endCursor: z.string().nullable().optional(),
  id: z.number().optional(),
  maximumRowsRead: z.number().optional(),
  maximumBytesRead: z.number().optional(),
});

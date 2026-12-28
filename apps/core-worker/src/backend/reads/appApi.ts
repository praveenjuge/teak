import type { Value } from "@teak/api/appApi/value";
import { Cause, Effect, Schema } from "effect";
import { tryCall } from "../../boundary/call";
import { thrownBy } from "../background/causeMessage";
import type { ReadContext } from "./context";

// What the backend's reads and writes share: a read with a strict schema
// for its arguments, the errors they fail with, and a document ID's shape.

export type AppArgs<A = unknown> = Schema.Decoder<A>;

export interface AppRead<A = unknown> {
  args: AppArgs<A>;
  run: (ctx: ReadContext, args: A) => Effect.Effect<unknown, unknown>;
}

export const appRead = <S extends AppArgs<unknown>>(
  args: S,
  run: (ctx: ReadContext, args: S["Type"]) => Effect.Effect<unknown, unknown>
): AppRead => ({ args, run: run as AppRead["run"] });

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

export interface ReadResponse {
  body: string;
  headers: string[][];
  /** Set when the caller's request limit is spent: when it has room again. */
  limitedUntil?: number;
  status: number;
}

/**
 * Runs a handler's code, which may throw or reject: what it throws is the
 * failure answered.
 */
const appAttempt = <A>(run: () => A | PromiseLike<A>) =>
  tryCall({
    try: run,
    catch: (error): unknown => error,
  });

export const appOutcome = (
  run: () => unknown
): Effect.Effect<unknown, unknown> =>
  Effect.suspend(() => {
    const outcome = run();
    return Effect.isEffect(outcome)
      ? (outcome as Effect.Effect<unknown, unknown>)
      : appAttempt(() => outcome);
  }).pipe(
    Effect.mapError((error) => thrownBy(Cause.fail(error))),
    Effect.catchDefect((defect) => Effect.fail(defect))
  );

export const DocumentId = Schema.String.check(
  Schema.isPattern(/^[0-9a-z]{31,37}$/u)
);

export const isDocumentId = Schema.is(DocumentId);

export const paginationOpts = Schema.Struct({
  numItems: Schema.Finite,
  cursor: Schema.NullOr(Schema.String),
  endCursor: Schema.optional(Schema.NullOr(Schema.String)),
  id: Schema.optional(Schema.Finite),
  maximumRowsRead: Schema.optional(Schema.Finite),
  maximumBytesRead: Schema.optional(Schema.Finite),
});

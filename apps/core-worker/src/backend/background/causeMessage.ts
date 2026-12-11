import { Cause } from "effect";

/** What failed, as one line for a log: the error's message or the value. */
export const causeMessage = (cause: Cause.Cause<unknown>): string => {
  const error = Cause.squash(cause);
  return error instanceof Error ? error.message : String(error);
};

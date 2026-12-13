import { Result } from "effect";
import { errorMessage } from "../errors";
import {
  WORKFLOW_RPC_ERROR_CODES,
  type WorkflowRpcErrorCode,
} from "../protocol";

// A NonRetryableError thrown inside a step reaches the workflow as a plain
// Error whose message starts with "NonRetryableError: " (engine.test.ts).
const ERROR_NAME_PREFIX = /^[A-Za-z]*Error:\s*/u;

const messageOf = (error: unknown): string =>
  errorMessage(error).replace(ERROR_NAME_PREFIX, "");

export const supersededReason = (
  error: unknown
): WorkflowRpcErrorCode | null => {
  const message = messageOf(error);
  return (
    WORKFLOW_RPC_ERROR_CODES.find((code) => message.startsWith(code)) ?? null
  );
};

export const isSuperseded = (error: unknown): boolean =>
  supersededReason(error) !== null;

/** For a step whose failure is otherwise kept: a superseded run still ends. */
export const rethrowSuperseded = (error: unknown): void => {
  if (isSuperseded(error)) {
    throw error;
  }
};

export const encodeStepError = (prefix: string, facts: object): Error =>
  new Error(`${prefix}${JSON.stringify(facts)}`);

export const decodeStepError = <T extends { type: string }>(
  prefix: string,
  error: unknown
): T | null => {
  const message = messageOf(error);
  if (!message.startsWith(prefix)) {
    return null;
  }
  return Result.try(() => {
    const facts = JSON.parse(message.slice(prefix.length)) as T | null;
    return facts && typeof facts.type === "string" ? facts : null;
  }).pipe(Result.getOrElse(() => null));
};

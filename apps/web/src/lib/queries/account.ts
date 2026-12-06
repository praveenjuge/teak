import { type SkipToken, skipToken } from "@tanstack/react-query";
import { AppError } from "@teak/shared/appError";
import type { V1Result } from "@teak/shared/publicApiOperations";
import { v1Pages, v1Query, v1QueryOrNull } from "../appQueries";

/** How many connected apps a page of Settings shows. */
export const CONNECTIONS_PAGE_SIZE = 25;

/** The signed-in account, as `GET /v1/me` answers it. */
export type Me = V1Result<"getMe">["data"];

const errorData = (error: unknown) =>
  error instanceof AppError &&
  typeof error.data === "object" &&
  error.data !== null &&
  !Array.isArray(error.data)
    ? error.data
    : null;

const errorCode = (error: unknown) => errorData(error)?.code;

// A signed-in person whose account isn't made yet: the app bootstraps it.
const noAccountYet = (error: unknown) =>
  errorCode(error) === "ACCOUNT_UNAVAILABLE" &&
  errorData(error)?.reason === "missing_mapping";

const selectMe = (answer: V1Result<"getMe"> | null): Me | null =>
  answer?.data ?? null;

/** Reads of the signed-in account, its plan and its settings. */
export const accountQueries = {
  /**
   * The signed-in account: profile, plan, card allowance and language;
   * `null` while a new account waits to be made.
   */
  me: (input: Record<string, never> | SkipToken = {}) => ({
    ...v1QueryOrNull(
      "getMe",
      input === skipToken ? skipToken : {},
      noAccountYet
    ),
    select: selectMe,
  }),
  billing: (input: Record<string, never> | SkipToken = {}) =>
    v1Query("getBilling", input === skipToken ? skipToken : {}),
  apiKeys: (input: Record<string, never> | SkipToken = {}) => ({
    ...v1Query("listApiKeys", input === skipToken ? skipToken : {}),
    select: (answer: V1Result<"listApiKeys">) => answer.items,
  }),
  /** Save by email's settings; `null` for an account that has none. */
  emailSaving: (input: Record<string, never> | SkipToken = {}) =>
    v1QueryOrNull(
      "getEmailSaving",
      input === skipToken ? skipToken : {},
      (error) => errorCode(error) === "NOT_FOUND"
    ),
  /** The apps connected to Teak, a page at a time. */
  connections: (query: { retryKey?: string } = {}) =>
    v1Pages(
      "listConnections",
      query.retryKey ? { retryKey: query.retryKey } : {},
      CONNECTIONS_PAGE_SIZE
    ),
};

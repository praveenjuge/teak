import type { V1Result } from "@teak/api/operations";
import { type SkipToken, skipToken } from "@/lib/appStore";
import { PAGE_FRESH_MS, v1Pages, v1Query, v1QueryOrNull } from "../appQueries";
import type { V1Refusal } from "../v1Errors";

/** How many connected apps a page of Settings shows. */
export const CONNECTIONS_PAGE_SIZE = 25;

/** The signed-in account, as `GET /v1/me` answers it. */
export type Me = V1Result<"getMe">["data"];

// A signed-in person whose account isn't made yet: the app bootstraps it.
const noAccountYet = ({ code, details }: V1Refusal) =>
  code === "ACCOUNT_UNAVAILABLE" && details.reason === "missing_mapping";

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
    staleTimeMs: PAGE_FRESH_MS,
  }),
  billing: (input: Record<string, never> | SkipToken = {}) =>
    v1Query("getBilling", input === skipToken ? skipToken : {}),
  apiKeys: (input: Record<string, never> | SkipToken = {}) => ({
    ...v1Query("listApiKeys", input === skipToken ? skipToken : {}),
    staleTimeMs: PAGE_FRESH_MS,
    select: (answer: V1Result<"listApiKeys">) => answer.items,
  }),
  /** Save by email's settings; `null` for an account that has none. */
  emailSaving: (input: Record<string, never> | SkipToken = {}) => ({
    staleTimeMs: PAGE_FRESH_MS,
    ...v1QueryOrNull(
      "getEmailSaving",
      input === skipToken ? skipToken : {},
      ({ code }) => code === "NOT_FOUND"
    ),
  }),
  /** The apps connected to Teak, a page at a time. */
  connections: (query: { retryKey?: string } = {}) =>
    v1Pages(
      "listConnections",
      query.retryKey ? { retryKey: query.retryKey } : {},
      CONNECTIONS_PAGE_SIZE
    ),
};

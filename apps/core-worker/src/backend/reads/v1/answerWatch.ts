import type { PublicApiOperationId } from "@teak/shared/publicApiContract";
import type { ReadResponse } from "../appApi";

// Every `/v1` answer the vault gives passes here on its way out. Nothing
// watches in the Worker; the test suite's preload (`src/test/v1Answers.ts`)
// holds each answer to the contract the typed clients decode it with.

type Watcher = (
  operationId: PublicApiOperationId,
  answer: ReadResponse
) => void;

let watcher: Watcher | null = null;

/** Sets (or clears) what sees each `/v1` answer. */
export const watchV1Answers = (next: Watcher | null) => {
  watcher = next;
};

/** The answer, after the watcher has seen it. */
export const seenV1Answer = (
  operationId: PublicApiOperationId,
  answer: ReadResponse
): ReadResponse => {
  watcher?.(operationId, answer);
  return answer;
};

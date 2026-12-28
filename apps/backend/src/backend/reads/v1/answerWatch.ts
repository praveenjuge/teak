import type { PublicApiOperationId } from "@teak/api/contract";
import type { ReadResponse } from "../appApi";

type Watcher = (
  operationId: PublicApiOperationId,
  answer: ReadResponse
) => void;

let watcher: Watcher | null = null;

export const watchV1Answers = (next: Watcher | null) => {
  watcher = next;
};

export const seenV1Answer = (
  operationId: PublicApiOperationId,
  answer: ReadResponse
): ReadResponse => {
  watcher?.(operationId, answer);
  return answer;
};

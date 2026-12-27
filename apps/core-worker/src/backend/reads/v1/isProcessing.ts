// `isProcessing` on a `/v1` answer: true while Teak is still working on the
// card or job, so reading it again can bring something new. The apps poll on
// this one field instead of knowing every status.

const RUNNING_STATUSES: ReadonlySet<string> = new Set([
  "importing",
  "parsing",
  "pending",
  "queued",
  "running",
  "undoing",
  "uploading",
]);

const RUNNING_STAGES: ReadonlySet<unknown> = new Set([
  "pending",
  "in_progress",
]);

/** Whether a job with this status (an import, a tag change) is under way. */
export const isJobProcessing = (status: string): boolean =>
  RUNNING_STATUSES.has(status);

/** Whether any stage of a card's processing, its saved copy included, is. */
export const isCardProcessing = (card: {
  processingStatus?: unknown;
}): boolean =>
  Object.values(
    (card.processingStatus ?? {}) as Record<
      string,
      { status?: unknown } | null | undefined
    >
  ).some((stage) => RUNNING_STAGES.has(stage?.status));

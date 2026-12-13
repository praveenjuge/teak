/**
 * Every stage, in run order. `archive` (the link's saved copy) and
 * `article` (the article taken from it) never fail the card: a run with
 * nothing to archive leaves them as they were.
 */
export const CARD_PROCESSING_STAGES = [
  "classify",
  "categorize",
  "metadata",
  "renderables",
  "screenshot",
  "archive",
  "article",
] as const;
export type ProcessingStageKey = (typeof CARD_PROCESSING_STAGES)[number];

export const CARD_RUN_STAGES = [
  "classify",
  "categorize",
  "metadata",
  "renderables",
  "screenshot",
] as const satisfies readonly ProcessingStageKey[];
export type CardRunStage = (typeof CARD_RUN_STAGES)[number];

export const AI_PIPELINE_STAGES = [
  "classify",
  "categorize",
  "metadata",
  "renderables",
] as const satisfies readonly ProcessingStageKey[];

export const PROCESSING_STAGE_STATUSES = [
  "pending",
  "in_progress",
  "completed",
  "failed",
] as const;
export type ProcessingStageState = (typeof PROCESSING_STAGE_STATUSES)[number];

export interface ProcessingStageStatus {
  completedAt?: number;
  confidence?: number;
  error?: string;
  startedAt?: number;
  status: ProcessingStageState;
}

export type ProcessingStatus = Partial<
  Record<ProcessingStageKey, ProcessingStageStatus>
>;

const RENDERABLE_CARD_TYPES: readonly string[] = ["image", "video", "document"];

export const cardTypeStages = (
  cardType: string
): { archive: boolean; categorize: boolean; renderables: boolean } => ({
  archive: cardType === "link",
  categorize: cardType === "link",
  renderables: RENDERABLE_CARD_TYPES.includes(cardType),
});

export interface CardProcessingParams {
  archiveOnly?: true;
  articleOnly?: true;
  cardId: string;
  metadataOnly?: true;
  refresh?: true;
  rev: number;
}

/**
 * The message a workflow reports when Cloudflare has no instance for its
 * id, so the backend starts it again.
 */
export const WORKFLOW_INSTANCE_MISSING = "instance_missing";

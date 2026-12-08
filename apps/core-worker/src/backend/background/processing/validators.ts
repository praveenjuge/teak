import { cardTypes } from "@teak/shared/constants";
import {
  CARD_PROCESSING_STAGES,
  PROCESSING_STAGE_STATUSES,
} from "@teak/shared/files/cardProcessing";
import { z } from "zod";

// The card validators card processing's functions take
// (`schema/validators/cards.ts`), as strict zod schemas.

/** `cardTypeValidator`. */
export const cardType = z.enum(cardTypes as unknown as [string, ...string[]]);

const stageStatus = z.strictObject({
  status: z.enum(PROCESSING_STAGE_STATUSES),
  startedAt: z.number().optional(),
  completedAt: z.number().optional(),
  confidence: z.number().optional(),
  error: z.string().optional(),
});

/** `processingStatusObjectValidator`: an optional status per stage. */
export const processingStatusObject = z.strictObject(
  Object.fromEntries(
    CARD_PROCESSING_STAGES.map((stage) => [stage, stageStatus.optional()])
  ) as Record<
    (typeof CARD_PROCESSING_STAGES)[number],
    z.ZodOptional<typeof stageStatus>
  >
);

/** `colorValidator`. */
export const color = z.strictObject({
  hex: z.string(),
  name: z.string().optional(),
  rgb: z
    .strictObject({ r: z.number(), g: z.number(), b: z.number() })
    .optional(),
  hsl: z
    .strictObject({ h: z.number(), s: z.number(), l: z.number() })
    .optional(),
});

/** `pageArchiveValidator`. */
export const pageArchive = z.strictObject({
  storageKey: z.string(),
  bytes: z.number(),
  kind: z.enum(["full", "text_only"]),
  source: z.enum(["server", "extension"]),
  capturedAt: z.number(),
  sourceUrl: z.string(),
});

/** `filePreviewFactsValidator`. */
export const filePreviewFacts = z.strictObject({
  animated: z.boolean().optional(),
  archiveDirectoryCount: z.number().optional(),
  archiveFileCount: z.number().optional(),
  characterCount: z.number().optional(),
  colorVariableCount: z.number().optional(),
  compressedBytes: z.number().optional(),
  headingCount: z.number().optional(),
  inspectedEntryCount: z.number().optional(),
  lineCount: z.number().optional(),
  slideCount: z.number().optional(),
  uncompressedBytes: z.number().optional(),
  wordCount: z.number().optional(),
});

/** `imageExifValidator`. */
export const imageExif = z.strictObject({
  exposureTime: z.number().optional(),
  fNumber: z.number().optional(),
  focalLength: z.number().optional(),
  iso: z.number().optional(),
  latitude: z.number().optional(),
  longitude: z.number().optional(),
  make: z.string().optional(),
  model: z.string().optional(),
  takenAtClock: z.number().optional(),
  takenAtOffset: z.number().optional(),
});

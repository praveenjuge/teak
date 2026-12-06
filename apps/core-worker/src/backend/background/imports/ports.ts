import { cardTypes } from "@teak/shared/constants";
import { z } from "zod";
import { documentId } from "../../reads/appApi";
import { port } from "../ports";
import {
  bindSourceVersion,
  finishImportJob,
  getFailureReportRows,
  getWorkflowJob,
  setPhase,
} from "./jobs";
import {
  createBatch,
  type ImportItem,
  recordFailures,
  recordPage,
} from "./staging";

// The vault functions the import Workflow calls, each with a strict schema
// for its arguments.

/** `colorValidator`. */
const color = z.strictObject({
  hex: z.string(),
  name: z.string().optional(),
  rgb: z
    .strictObject({ r: z.number(), g: z.number(), b: z.number() })
    .optional(),
  hsl: z
    .strictObject({ h: z.number(), s: z.number(), l: z.number() })
    .optional(),
});

/** `importItemFields`. */
const importItemFields = {
  sourceIndex: z.number(),
  type: z.enum(cardTypes as unknown as [string, ...string[]]),
  content: z.string(),
  url: z.string().optional(),
  tags: z.array(z.string()).optional(),
  notes: z.string().optional(),
  isFavorited: z.boolean().optional(),
  isArchived: z.boolean().optional(),
  metadataTitle: z.string().optional(),
  folders: z.array(z.string()).optional(),
  highlights: z
    .array(z.strictObject({ quote: z.string(), note: z.string().optional() }))
    .optional(),
  colors: z.array(color).optional(),
  importedCreatedAt: z.number().optional(),
  importedSavedAt: z.number().optional(),
  importedCompletedAt: z.number().optional(),
  importedPinPosition: z.number().optional(),
  filePath: z.string().optional(),
  fileName: z.string().optional(),
  fileSize: z.number().optional(),
  mimeType: z.string().optional(),
  duration: z.number().optional(),
  width: z.number().optional(),
  height: z.number().optional(),
  failureCode: z.string().optional(),
  failureReason: z.string().optional(),
};

const failedItem = z.strictObject({
  ...importItemFields,
  failureCode: z.string(),
  failureReason: z.string(),
});

const stagedItem = z.strictObject({
  ...importItemFields,
  extractedFileKey: z.string().optional(),
});

export const IMPORT_PORTS = {
  finishImportJob: port.mutation(
    z.strictObject({
      jobId: documentId(),
      status: z.enum(["completed", "failed", "canceled"]),
      reportKey: z.string().optional(),
      failureClass: z.string().optional(),
    }),
    (ctx, args) => {
      finishImportJob(ctx, args);
      return null;
    }
  ),
  getFailureReportRows: port.query(
    z.strictObject({
      jobId: documentId(),
      cursor: z.string().nullable(),
      limit: z.number(),
    }),
    getFailureReportRows
  ),
  getImportJob: port.query(
    z.strictObject({ jobId: documentId() }),
    (ctx, { jobId }) => getWorkflowJob(ctx, jobId)
  ),
  setImportPhase: port.mutation(
    z.strictObject({
      jobId: documentId(),
      status: z.enum(["parsing", "importing"]),
      phase: z.string(),
    }),
    setPhase
  ),
  bindImportSource: port.mutation(
    z.strictObject({ jobId: documentId(), sourceEtag: z.string() }),
    bindSourceVersion
  ),
  recordImportFailures: port.mutation(
    z.strictObject({ jobId: documentId(), items: z.array(failedItem) }),
    (ctx, args) =>
      recordFailures(ctx, {
        ...args,
        items: args.items as (ImportItem & {
          failureCode: string;
          failureReason: string;
        })[],
      })
  ),
  recordImportPage: port.mutation(
    z.strictObject({
      jobId: documentId(),
      page: z.number(),
      cursor: z.number(),
      nextCursor: z.number().nullable(),
      parts: z.number(),
      parsed: z.number(),
      skipped: z.number(),
      failed: z.number(),
    }),
    recordPage
  ),
  createImportBatch: port.mutation(
    z.strictObject({
      jobId: documentId(),
      from: z.strictObject({ part: z.number(), offset: z.number() }),
      part: z.number(),
      offset: z.number(),
      items: z.array(stagedItem),
    }),
    (ctx, args) =>
      createBatch(ctx, {
        ...args,
        items: args.items as (ImportItem & { extractedFileKey?: string })[],
      })
  ),
};

import type { PublicApiOperationId } from "@teak/convex/shared/publicApiContract";
import type { AccountWrites } from "../../writes/account/context";
import type { AppWrites } from "../../writes/appWrite";
import type { VaultTasks } from "../../writes/taskTypes";
import type { V1Write } from "../../writes/v1/cards";
import { UPLOAD_CARD_V1_WRITES, UPLOAD_CARD_WRITES } from "./cards";
import {
  LINKED_PDF_V1_FAILURE_MESSAGES,
  LINKED_PDF_V1_WRITES,
  LINKED_PDF_WRITES,
} from "./linkedPdf";
import { MULTIPART_ACCOUNT_WRITES, MULTIPART_APP_WRITES } from "./multipart";
import {
  THUMBNAIL_ACCOUNT_WRITES,
  THUMBNAIL_APP_WRITES,
  THUMBNAIL_TASKS,
  THUMBNAIL_V1_FAILURE_MESSAGES,
  THUMBNAIL_V1_WRITES,
} from "./thumbnails";

// Every upload function teak-api serves: files into cards (direct and in
// parts), a link's own image, Save PDF and the extension's page snapshots.
// src/writes/app.ts, src/writes/account/registry.ts, src/writes/v1/serve.ts
// and src/writes/tasks.ts each add one of these maps.

export const UPLOAD_APP_WRITES: AppWrites = {
  ...MULTIPART_APP_WRITES,
  ...THUMBNAIL_APP_WRITES,
};

export const UPLOAD_ACCOUNT_WRITES: AccountWrites = {
  ...UPLOAD_CARD_WRITES,
  ...MULTIPART_ACCOUNT_WRITES,
  ...THUMBNAIL_ACCOUNT_WRITES,
  ...LINKED_PDF_WRITES,
};

export const UPLOAD_V1_WRITES: Partial<Record<PublicApiOperationId, V1Write>> =
  {
    ...UPLOAD_CARD_V1_WRITES,
    ...THUMBNAIL_V1_WRITES,
    ...LINKED_PDF_V1_WRITES,
  };

export const UPLOAD_V1_FAILURE_MESSAGES: Partial<
  Record<PublicApiOperationId, string>
> = {
  ...THUMBNAIL_V1_FAILURE_MESSAGES,
  ...LINKED_PDF_V1_FAILURE_MESSAGES,
};

export const UPLOAD_TASKS: VaultTasks = { ...THUMBNAIL_TASKS };

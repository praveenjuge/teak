import type { PublicApiOperationId } from "@teak/api/contract";
import type { V1Write } from "../cards/v1/writes";
import type { VaultTasks } from "../writes/taskTypes";
import { UPLOAD_CARD_V1_WRITES } from "./cards";
import {
  LINKED_PDF_V1_FAILURE_MESSAGES,
  LINKED_PDF_V1_WRITES,
} from "./linkedPdf";
import { MULTIPART_V1_WRITES } from "./multipart";
import {
  THUMBNAIL_TASKS,
  THUMBNAIL_V1_FAILURE_MESSAGES,
  THUMBNAIL_V1_WRITES,
} from "./thumbnails";

export const UPLOAD_V1_WRITES: Partial<Record<PublicApiOperationId, V1Write>> =
  {
    ...UPLOAD_CARD_V1_WRITES,
    ...MULTIPART_V1_WRITES,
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

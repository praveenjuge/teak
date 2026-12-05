import type { GatewayFunctions } from "../gateway";
import { AI_METADATA_GATEWAY } from "./aiMetadata";
import { ARTICLE_TEXT_GATEWAY } from "./articleText";
import { BACKFILL_GATEWAY } from "./backfill";
import { DOCUMENT_TEXT_GATEWAY } from "./documentText";
import { LINK_METADATA_GATEWAY } from "./linkMetadata";
import { OWNERSHIP_GATEWAY } from "./ownership";
import { PROCESSING_RPC_GATEWAY } from "./processingRpc";
import { RENDERABLES_GATEWAY } from "./renderables";
import { STEPS_GATEWAY } from "./steps";

// Every function a card-processing run (and the AI backfill) calls through
// teak-api's gateway, by its Convex name.
export const PROCESSING_GATEWAY: GatewayFunctions = {
  ...PROCESSING_RPC_GATEWAY,
  ...LINK_METADATA_GATEWAY,
  ...AI_METADATA_GATEWAY,
  ...ARTICLE_TEXT_GATEWAY,
  ...DOCUMENT_TEXT_GATEWAY,
  ...STEPS_GATEWAY,
  ...RENDERABLES_GATEWAY,
  ...OWNERSHIP_GATEWAY,
  ...BACKFILL_GATEWAY,
};

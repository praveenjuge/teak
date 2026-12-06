import { AI_METADATA_PORTS } from "./aiMetadata";
import { ARTICLE_TEXT_PORTS } from "./articleText";
import { BACKFILL_PORTS } from "./backfill";
import { DOCUMENT_TEXT_PORTS } from "./documentText";
import { LINK_METADATA_PORTS } from "./linkMetadata";
import { OWNERSHIP_PORTS } from "./ownership";
import { PROCESSING_RPC_PORTS } from "./processingRpc";
import { RENDERABLES_PORTS } from "./renderables";
import { STEPS_PORTS } from "./steps";

// Every vault function a card-processing run (and the AI backfill) calls.
export const PROCESSING_PORTS = {
  ...PROCESSING_RPC_PORTS,
  ...LINK_METADATA_PORTS,
  ...AI_METADATA_PORTS,
  ...ARTICLE_TEXT_PORTS,
  ...DOCUMENT_TEXT_PORTS,
  ...STEPS_PORTS,
  ...RENDERABLES_PORTS,
  ...OWNERSHIP_PORTS,
  ...BACKFILL_PORTS,
};

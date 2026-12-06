import { DISPATCH_PORTS } from "./dispatch";
import { EXPORT_PORTS } from "./exports/ports";
import { IMPORT_PORTS } from "./imports/ports";
import "./kinds";
import type { Ports } from "./ports";
import { PROCESSING_PORTS } from "./processing/ports";

// Every vault function a Workflow calls (`UserVault.workflowCall`), by name.
// Each domain keeps its ports beside its code and adds its map here; a name
// not here is refused. The Workflow side takes its call types from this map
// (src/workflows/backend.ts).
export const WORKFLOW_PORTS = {
  ...DISPATCH_PORTS,
  ...PROCESSING_PORTS,
  ...EXPORT_PORTS,
  ...IMPORT_PORTS,
} satisfies Ports;

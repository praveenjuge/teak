import { DISPATCH_GATEWAY } from "./dispatch";
import { EXPORT_GATEWAY } from "./exports/gateway";
import type { GatewayFunctions } from "./gateway";
import { IMPORT_GATEWAY } from "./imports/gateway";
import "./kinds";
import { PROCESSING_GATEWAY } from "./processing/gateway";

// Every function a Workflow calls through teak-api's gateway, by its Convex
// name (`WORKFLOW_RPC_FUNCTIONS` in packages/convex/workflows/rpcAllowlist.ts
// lists Convex's). Each domain keeps its ports beside its code and adds its
// map here; a name not here is refused.
export const GATEWAY_FUNCTIONS: GatewayFunctions = {
  ...DISPATCH_GATEWAY,
  ...PROCESSING_GATEWAY,
  ...EXPORT_GATEWAY,
  ...IMPORT_GATEWAY,
};

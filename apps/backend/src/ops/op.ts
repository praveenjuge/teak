import type { Effect } from "effect";
import type { AiGatewayEnv, WorkersAiBinding } from "../ai/aiGateway";
import type { ObjectGates } from "../deletionGate/deletionGate";
import type { QuickActions } from "../media/browserRender";
import type { OpFailure, OpInternal } from "./opFailure";
import type { RawOpParams } from "./opParams";
import type { VaultCallsEnv } from "../workflows/backend";
import type { WorkflowBindingsEnv } from "../workflows/dispatch";

export interface FilesOpsEnv
  extends AiGatewayEnv, VaultCallsEnv, WorkflowBindingsEnv {
  AI?: WorkersAiBinding;
  /** `true` pauses every AI step (see `ai/aiGate.ts`). A secret. */
  AI_PAUSED?: string;
  ASSETS?: Fetcher;
  BROWSER?: QuickActions;
  BUCKET: R2Bucket;
  CARD_VECTORS_0?: Vectorize;
  FILES_BASE?: string;
  FILES_SIGNING_SECRET: string;
  IMAGES?: ImagesBinding;
  /** `true` stops fetching link pages for previews. A secret. */
  LINK_FETCH_PAUSED?: string;
  LINK_FETCHER?: DurableObjectNamespace;
  LINK_FETCHER_INSTANCES?: string;
  LINK_PAGE_CACHE?: KVNamespace;
  MEDIA_RENDERER?: DurableObjectNamespace;
  MEDIA_RENDERER_INSTANCES?: string;
  OBJECT_GATES?: ObjectGates;
  POSTHOG_PROJECT_TOKEN?: string;
}

export interface OpContext {
  ctx?: Pick<ExecutionContext, "waitUntil">;
  env: FilesOpsEnv;
  /**
   * The Worker's own origin, for its signed image URLs. Fails without one
   * (an in-process call on a Worker without FILES_BASE).
   */
  readonly origin: Effect.Effect<string, OpFailure | OpInternal>;
  requestId: string;
}

/** Reads one op's params, refusing what it can't take, and runs the op. */
export type OpHandler<Result> = (
  params: RawOpParams,
  context: OpContext
) => Effect.Effect<Result, OpFailure | { readonly cause: unknown }>;

export interface OpDefinition<Params, Result> {
  readonly run: OpHandler<Result>;
  /** Never set: carries the op's params type. */
  readonly types?: (params: Params) => Result;
}

export const op = <Params, Result>(
  run: OpHandler<Result>
): OpDefinition<Params, Result> => ({ run });

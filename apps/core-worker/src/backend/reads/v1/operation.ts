import {
  PUBLIC_API_OPERATIONS,
  type PublicApiOperationId,
  type PublicApiOperationSpec,
} from "@teak/shared/publicApiContract";
import { Effect } from "effect";
import {
  runThrowingCause,
  type VaultCallFailed,
  Vaults,
} from "../../../services";
import type { V1Caller } from "../../auth/v1Caller";
import type { Env } from "../../env";
import { servesV1Write } from "../../writes/v1/serve";
import type { ReadResponse } from "../appApi";
import { notServedBody } from "../serve";
import { respond } from "./envelope";

// One `/v1` operation for a caller already authorized, run in its vault:
// the `/v1` routes' (./http.ts) and the MCP server's (src/mcp) way in.

/** A {@link ReadResponse} as the Worker answers it. */
export const fromReadResponse = (response: ReadResponse) =>
  new Response(response.status === 204 ? null : response.body, {
    status: response.status,
    headers: response.headers as [string, string][],
  });

/** A JSON answer with the public API gateway's headers. */
export const v1Answer = (
  status: number,
  body: unknown,
  headers: Record<string, string> = {}
) => fromReadResponse(respond({ status, body, headers }));

/** One `/v1` operation, as a route or an MCP tool call asks for it. */
export interface V1OperationCall {
  /** The request's JSON body, `""` for a GET. */
  body: string;
  idempotencyKey: string | null;
  method: string;
  operationId: PublicApiOperationId;
  params: Record<string, string>;
  url: string;
}

/** Whether the backend answers the operation: every read, and the writes it has ported. */
export const servesV1Operation = (
  call: Pick<V1OperationCall, "method" | "operationId">
): boolean => call.method === "GET" || servesV1Write(call.operationId);

/**
 * Whether the operation runs as a write: every one but a GET, and the GETs
 * an account write answers (signed-in devices, which WorkOS lists).
 */
const runsAsWrite = (call: V1OperationCall): boolean =>
  call.method !== "GET" || servesV1Write(call.operationId);

/**
 * Runs one `/v1` operation for a caller already authorized, in its vault:
 * the `/v1` routes' and the MCP server's tool calls' (src/mcp) way in.
 */
export const v1Operation = (
  caller: V1Caller,
  call: V1OperationCall
): Effect.Effect<Response, VaultCallFailed, Vaults> => {
  if (!servesV1Operation(call)) {
    return Effect.succeed(v1Answer(501, notServedBody(call.operationId)));
  }
  if (
    (PUBLIC_API_OPERATIONS[call.operationId] as PublicApiOperationSpec)
      .access === "session" &&
    !caller.session
  ) {
    return Effect.succeed(
      v1Answer(403, {
        code: "SESSION_REQUIRED",
        error:
          "Sign in to a Teak app to do this; API keys and connected apps can't",
      })
    );
  }
  const { teakUserId } = caller;
  return Vaults.use((vaults) =>
    vaults.call(teakUserId, (vault, trace) =>
      runsAsWrite(call)
        ? vault.serveWrite(
            {
              kind: "v1",
              body: call.body,
              cardSource: caller.cardSource,
              idempotencyKey: call.idempotencyKey,
              operationId: call.operationId,
              params: call.params,
              session: caller.session,
              teakUserId,
              url: call.url,
            },
            trace
          )
        : vault.serveRead(
            {
              kind: "v1",
              operationId: call.operationId,
              params: call.params,
              session: caller.session,
              teakUserId,
              url: call.url,
            },
            trace
          )
    )
  ).pipe(Effect.map(fromReadResponse));
};

/** {@link v1Operation} as a Promise that rejects as the vault threw. */
export const serveV1Operation = (
  env: Env,
  caller: V1Caller,
  call: V1OperationCall
): Promise<Response> =>
  runThrowingCause(Vaults.layer(env.USER_VAULT), v1Operation(caller, call));

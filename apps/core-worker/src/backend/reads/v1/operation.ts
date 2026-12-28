import type { PublicApiOperationId } from "@teak/api/contract";
import { v1Security } from "@teak/api/httpApi";
import { decodeV1Request } from "@teak/api/requestCheck";
import { Clock, Effect } from "effect";
import {
  runThrowingCause,
  type VaultCallFailed,
  Vaults,
} from "../../../services";
import {
  ApiRequestLimited,
  chargeRequest,
  requestBucket,
} from "../../auth/rateLimits";
import type { V1Caller } from "../../auth/v1Caller";
import type { Env } from "../../env";
import { servesV1Write } from "../../writes/v1/serve";
import type { ReadResponse } from "../appApi";
import { notServedBody } from "../serve";
import { respond } from "./envelope";

// One `/v1` operation for a caller already authorized, run in its vault:
// the `/v1` routes' (./http.ts) and the MCP server's (src/mcp) way in.

export const fromReadResponse = (response: ReadResponse) =>
  new Response(response.status === 204 ? null : response.body, {
    status: response.status,
    headers: response.headers as [string, string][],
  });

export const v1Answer = (
  status: number,
  body: unknown,
  headers: Record<string, string> = {}
) => fromReadResponse(respond({ status, body, headers }));

/** The 429 for a caller whose request limit is spent. */
export const limitedAnswer = (limited: ApiRequestLimited) =>
  Effect.map(Clock.currentTimeMillis, (now) => {
    const { body, headers, status } = limited.refusal(now);
    return v1Answer(status, body, headers);
  });

/** One `/v1` operation, as a route or an MCP tool call asks for it. */
export interface V1OperationCall {
  body: string;
  idempotencyKey: string | null;
  method: string;
  operationId: PublicApiOperationId;
  params: Record<string, string>;
  url: string;
}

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
 * An answer the Worker gives without the vault. It counts towards the
 * caller's request limit like any other, and gives way to it.
 */
const chargedAnswer = (
  caller: V1Caller,
  answer: Response
): Effect.Effect<Response, ApiRequestLimited | VaultCallFailed, Vaults> =>
  caller.session
    ? Effect.succeed(answer)
    : Effect.as(chargeRequest(caller), answer);

/**
 * Runs one `/v1` operation for a caller already authorized, in its vault:
 * the `/v1` routes' and the MCP server's tool calls' (src/mcp) way in. The
 * contract decodes the request here, once: a request it refuses never
 * reaches the vault, and one it takes arrives there as checked values. The
 * same call charges a key's or Connect client's request limit, and does
 * nothing once that is spent. A Teak app's own calls are limited as the app
 * API's are, by the vault's write limits.
 */
export const v1Operation = (
  caller: V1Caller,
  call: V1OperationCall
): Effect.Effect<Response, ApiRequestLimited | VaultCallFailed, Vaults> => {
  if (!servesV1Operation(call)) {
    return chargedAnswer(
      caller,
      v1Answer(501, notServedBody(call.operationId))
    );
  }
  if (v1Security(call.operationId) === "session" && !caller.session) {
    return chargedAnswer(
      caller,
      v1Answer(403, {
        code: "SESSION_REQUIRED",
        error:
          "Sign in to a Teak app to do this; API keys and connected apps can't",
      })
    );
  }
  const decoded = decodeV1Request(call.operationId, {
    body: call.body,
    params: call.params,
    query: new URL(call.url).searchParams,
  });
  if ("refusal" in decoded) {
    return chargedAnswer(caller, v1Answer(400, decoded.refusal));
  }
  const { input } = decoded;
  const { teakUserId } = caller;
  const charge = caller.session ? {} : { chargeTo: requestBucket(caller) };
  return Vaults.use((vaults) =>
    vaults.call(teakUserId, (vault, trace) =>
      runsAsWrite(call)
        ? vault.serveWrite(
            {
              ...charge,
              kind: "v1",
              body: call.body,
              cardSource: caller.cardSource,
              idempotencyKey: call.idempotencyKey,
              input,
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
              ...charge,
              kind: "v1",
              input,
              operationId: call.operationId,
              params: call.params,
              session: caller.session,
              teakUserId,
              url: call.url,
            },
            trace
          )
    )
  ).pipe(
    Effect.flatMap((answer) =>
      answer.limitedUntil === undefined
        ? Effect.succeed(fromReadResponse(answer))
        : Effect.fail(new ApiRequestLimited({ retryAt: answer.limitedUntil }))
    )
  );
};

/** {@link v1Operation} as a Promise that rejects as the vault threw. */
export const serveV1Operation = (
  env: Env,
  caller: V1Caller,
  call: V1OperationCall
): Promise<Response> =>
  runThrowingCause(
    Vaults.layer(env.USER_VAULT),
    v1Operation(caller, call).pipe(
      Effect.catchTag("ApiRequestLimited", limitedAnswer)
    )
  );

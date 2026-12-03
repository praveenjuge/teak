import { appApiV1 } from "@teak/convex/appApi/http";
import { withPublicApiGatewayHeaders } from "@teak/convex/publicApi/http/meta";
import { executePublicApiOperation } from "@teak/convex/publicApi/http/router";
import type { TeakUserId } from "@teak/convex/securitySessions";
import {
  matchPublicApiOperation,
  type PublicApiOperationCall,
} from "@teak/convex/shared/publicApiContract";
import { httpActionGeneric as httpAction } from "convex/server";

type ActionCtx = Parameters<typeof executePublicApiOperation>[0];

import type { UserIdentity } from "convex/server";
import type { Homes, SqlRunner } from "../convex/query";
import { runHttpAction } from "../convex/runtime";
import type { Row, SqlValue } from "../copy/codec";

// A read, run inside the caller's vault (the UserVault Durable Object) so
// every query its Convex functions make reads the vault's SQLite in place,
// and D1 for the global tables. The app API runs Convex's own HTTP action
// (`appApi/http.ts`); a `/v1` read runs the public API's own operation
// handler for an already authorized caller. Both answer exactly what their
// Convex counterparts answer, headers aside.

/** A request, as it crosses into the Durable Object. */
export interface ReadRequest {
  body: string | null;
  headers: string[][];
  method: string;
  url: string;
}

export interface ReadResponse {
  body: string;
  headers: string[][];
  status: number;
}

export type ReadCall =
  | { identity: UserIdentity; kind: "app"; request: ReadRequest }
  | { kind: "v1"; request: ReadRequest; teakUserId: string };

export const toReadRequest = async (
  request: Request
): Promise<ReadRequest> => ({
  method: request.method,
  url: request.url,
  headers: [...request.headers],
  body:
    request.method === "GET" || request.method === "HEAD"
      ? null
      : await request.text(),
});

const fromReadRequest = (request: ReadRequest) =>
  new Request(request.url, {
    method: request.method,
    headers: request.headers as [string, string][],
    body: request.body,
  });

export const fromReadResponse = (response: ReadResponse) =>
  new Response(response.body, {
    status: response.status,
    headers: response.headers as [string, string][],
  });

export const sqliteRunner = (sql: SqlStorage): SqlRunner => {
  const allSync = (query: string, params: SqlValue[]) =>
    sql.exec(query, ...params).toArray() as Row[];
  return { allSync, all: async (query, params) => allSync(query, params) };
};

export const d1Runner = (db: D1Database): SqlRunner => ({
  all: async (query, params) =>
    (
      await db
        .prepare(query)
        .bind(...params)
        .all<Row>()
    ).results,
});

/** A `/v1` request as the operation call the public API's handlers take. */
const publicApiCall = (request: Request): PublicApiOperationCall | null => {
  const url = new URL(request.url);
  const match = matchPublicApiOperation(request.method, url.pathname);
  if (!match) {
    return null;
  }
  const query: Record<string, string | string[]> = {};
  for (const key of new Set(url.searchParams.keys())) {
    const values = url.searchParams.getAll(key);
    query[key] = values.length === 1 ? (values[0] ?? "") : values;
  }
  return {
    operationId: match.operationId,
    params: match.params,
    query,
    headers: Object.fromEntries(request.headers),
  } as PublicApiOperationCall;
};

/** The public API's answer to one `/v1` read by an authorized user. */
const publicApiRead = (teakUserId: string) =>
  httpAction(async (ctx, request) => {
    const call = publicApiCall(request);
    if (!call) {
      return new Response(
        JSON.stringify({ code: "NOT_FOUND", error: "Not found" }),
        { status: 404, headers: { "Content-Type": "application/json" } }
      );
    }
    const origin = new URL(request.url).origin;
    return withPublicApiGatewayHeaders(
      await executePublicApiOperation(ctx as unknown as ActionCtx, call, {
        authorized: {
          chargeEachCall: false,
          validated: {
            access: "full_access",
            keyId: "teak-api",
            rateLimitKey: `user:${teakUserId}`,
            userId: teakUserId as TeakUserId,
          },
        },
        origin,
        resource: "api",
      })
    );
  });

/** Runs one read with the vault's storage and D1. */
export const serveRead = async (
  homes: Homes,
  call: ReadCall
): Promise<ReadResponse> => {
  const request = fromReadRequest(call.request);
  const response =
    call.kind === "app"
      ? await runHttpAction(
          { homes, identity: call.identity },
          appApiV1,
          request
        )
      : await runHttpAction(
          { homes, identity: null },
          publicApiRead(call.teakUserId),
          request
        );
  return {
    status: response.status,
    headers: [...response.headers],
    body: await response.text(),
  };
};

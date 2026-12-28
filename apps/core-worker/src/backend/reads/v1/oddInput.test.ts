import { PUBLIC_API_BODIES } from "@teak/api/bodies";
import {
  PUBLIC_API_OPERATIONS,
  type PublicApiOperationId,
} from "@teak/api/contract";
import { API_OPERATIONS } from "@teak/api/openapi/document";
import { describe, expect, it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { authorizedCaller, type V1Caller } from "../../auth/v1Caller";
import type { Env } from "../../env";
import { authKit, CLIENT_ID } from "../../test/authKit";
import {
  doc,
  type Scenario,
  scenario,
  userDoc,
} from "../../test/vaultScenario";
import { serveWrite, type WriteCall } from "../../writes/serve";
import { type ReadCall, serveRead } from "../serve";
import { serveV1Operation } from "./operation";

// The contract decodes a `/v1` request, and the vault trusts what it took.
// Every operation with a query or a body is sent good and odd values for
// each field: whatever the contract takes, its handler has to cope with.

let world: Scenario;
const card = doc("cards", {
  type: "text",
  content: "A note",
  createdAt: 1,
  updatedAt: 1,
  savedAt: 1,
});
const folder = doc("folders", {
  kind: "manual",
  name: "Reading",
  nameKey: "reading",
  createdAt: 1,
  updatedAt: 1,
});

const env = () =>
  ({
    WORKOS_CLIENT_ID: CLIENT_ID,
    GLOBAL_DB: world.d1,
    USER_VAULT: {
      getByName: () => ({
        serveRead: (call: ReadCall) =>
          serveRead(world.stores, world.env, structuredClone(call)),
        serveWrite: (call: WriteCall) =>
          serveWrite(world.writeStores, world.env, structuredClone(call)),
      }),
    },
  }) as unknown as Env;

const QUERY_VALUES = [
  "",
  " ",
  "abc",
  "-1",
  "0",
  "1",
  "101",
  "1.5",
  "true",
  "false",
  "TRUE",
  "x".repeat(70),
  "a,b",
];
const BODY_VALUES: unknown[] = [
  null,
  5,
  "",
  "x",
  [],
  {},
  true,
  ["x"],
  1.5,
  -1,
  " x ",
];
const BODIES = ["", "not json", "[]", "null", "5", "{}", '{"unknown":1}'];

const paramsOf = (id: PublicApiOperationId) =>
  Object.fromEntries(
    [...PUBLIC_API_OPERATIONS[id].path.matchAll(/\{(\w+)\}/g)].map(
      ([, name]) => {
        const known: Record<string, string> = {
          cardId: card.id,
          folderId: folder.id,
        };
        return [name as string, known[name as string] ?? "abc"];
      }
    )
  );

interface Probe {
  body?: string;
  query: string;
}

const fieldsOf = (schema: unknown) =>
  Object.keys((schema as { fields?: object } | undefined)?.fields ?? {});

const probesFor = (id: PublicApiOperationId): Probe[] => {
  const operation = API_OPERATIONS[id] as { body?: unknown; query?: unknown };
  const body = (PUBLIC_API_BODIES as Record<string, unknown>)[id];
  const query = fieldsOf(operation.query);
  const probes: Probe[] = query.flatMap((field) => [
    ...QUERY_VALUES.map((value) => ({
      query: `${field}=${encodeURIComponent(value)}`,
    })),
    { query: `${field}=1&${field}=2` },
  ]);
  if (query.length > 0) {
    probes.push({ query: "unknown=1" });
    probes.push(
      ...["abc", "-1", "1.5", " "].map((value) => ({
        query: query
          .map((field) => `${field}=${encodeURIComponent(value)}`)
          .join("&"),
      }))
    );
  }
  if (body ?? operation.body) {
    probes.push(
      ...BODIES.map((text) => ({ body: text, query: "" })),
      ...fieldsOf(body ?? operation.body).flatMap((field) =>
        BODY_VALUES.map((value) => ({
          body: JSON.stringify({ [field]: value }),
          query: "",
        }))
      )
    );
  }
  return probes;
};

/** Operations that call WorkOS, Polar or R2, which are absent here. */
const NEEDS_A_SERVICE = new Set<PublicApiOperationId>([
  "bootstrapAccount",
  "createCheckout",
  "createPageSnapshotUpload",
  "listConnections",
  "listSessions",
]);

const brokenBy = Effect.fnUntraced(function* (id: PublicApiOperationId) {
  world = yield* scenario();
  yield* world.put("users", [userDoc()]);
  yield* world.put("cards", [card]);
  yield* world.put("folders", [folder]);
  const token = yield* authKit.sign();
  const caller = (yield* authorizedCaller(
    env(),
    new Request("https://teak-api.test/v1/me", {
      headers: { Authorization: `Bearer ${token}` },
    }),
    "api",
    { keySet: authKit.keySet }
  )) as V1Caller;
  const broken: string[] = [];
  for (const { body = "", query } of probesFor(id)) {
    const response = yield* Effect.promise(() =>
      serveV1Operation(env(), caller, {
        body,
        idempotencyKey: null,
        method: PUBLIC_API_OPERATIONS[id].method,
        operationId: id,
        params: paramsOf(id),
        url: `https://teak-api.test/v1?${query}`,
      })
    );
    if (response.status === 500) {
      broken.push(query || body);
    }
  }
  return broken;
});

describe("odd input never breaks an operation", () => {
  for (const id of Object.keys(API_OPERATIONS) as PublicApiOperationId[]) {
    if (NEEDS_A_SERVICE.has(id) || probesFor(id).length === 0) {
      continue;
    }
    it.live(id, () =>
      Effect.gen(function* () {
        expect(yield* brokenBy(id)).toEqual([]);
      })
    );
  }
});

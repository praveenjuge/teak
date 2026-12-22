import { PUBLIC_API_BODIES } from "@teak/api/bodies";
import {
  PUBLIC_API_OPERATIONS,
  type PublicApiOperationId,
} from "@teak/api/contract";
import { API_OPERATIONS } from "@teak/api/openapi/document";
import { checkV1Body, checkV1Query } from "@teak/api/requestCheck";
import { describe, expect, it } from "@teak/effect-test";
import { Effect } from "effect";
import { authorizedCaller, type V1Caller } from "../../auth/v1Caller";
import type { Env } from "../../env";
import { CLIENT_ID, fakeAuthKit } from "../../test/authKit";
import {
  doc,
  type Scenario,
  scenario,
  userDoc,
} from "../../test/vaultScenario";
import { serveWrite, type WriteCall } from "../../writes/serve";
import { type ReadCall, serveRead } from "../serve";
import { CONTRACT_DECODES } from "./http";
import { serveV1Operation } from "./operation";

// The `/v1` contract against the vault: every operation's query parameters
// and JSON body, probed with good and bad values, through the contract's
// decoding (`@teak/api/requestCheck`) and through the vault alone. Where
// the contract decodes an operation (`CONTRACT_DECODES`), it must never
// refuse what the vault takes, and must refuse as the vault does: the same
// code, and the same message for one bad value (with several, each side
// may name a different one first).

const authKit = await Effect.runPromise(fakeAuthKit());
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
        serveRead: (call: ReadCall) => serveRead(world.stores, world.env, call),
        serveWrite: (call: WriteCall) =>
          serveWrite(world.writeStores, world.env, call),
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
  "5",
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

const pathFor = (id: PublicApiOperationId) =>
  PUBLIC_API_OPERATIONS[id].path.replace(/\{(\w+)\}/g, (_, name: string) => {
    if (name === "cardId") {
      return card._id;
    }
    return name === "folderId" ? folder._id : "abc";
  });

interface Probe {
  body?: string;
  query: string;
  several?: boolean;
}

const probesFor = (id: PublicApiOperationId): Probe[] => {
  const probes: Probe[] = [];
  const operation = API_OPERATIONS[id] as {
    body?: { fields?: object };
    query?: { fields: object };
  };
  const queryFields = Object.keys(operation.query?.fields ?? {});
  for (const field of queryFields) {
    for (const value of QUERY_VALUES) {
      probes.push({ query: `${field}=${encodeURIComponent(value)}` });
    }
    probes.push({ query: `${field}=1&${field}=2` });
  }
  if (queryFields.length > 0) {
    probes.push({ query: "unknown=1" });
  }
  // Several bad parameters at once: both must name the same one first.
  if (queryFields.length > 1) {
    for (const value of ["abc", "-1", "1.5", " "]) {
      probes.push({
        query: queryFields
          .map((field) => `${field}=${encodeURIComponent(value)}`)
          .join("&"),
        several: true,
      });
    }
  }
  const body = ((PUBLIC_API_BODIES as Record<string, { fields?: object }>)[
    id
  ] ?? operation.body) as { fields?: object } | undefined;
  if (body) {
    for (const text of BODIES) {
      probes.push({ query: "", body: text });
    }
    for (const field of Object.keys(body.fields ?? {})) {
      for (const value of BODY_VALUES) {
        probes.push({ query: "", body: JSON.stringify({ [field]: value }) });
      }
    }
  }
  return probes;
};

const disagreements = Effect.fnUntraced(function* (id: PublicApiOperationId) {
  yield* seed();
  const { method } = PUBLIC_API_OPERATIONS[id];
  const headers = {
    Authorization: `Bearer ${yield* Effect.promise(() => authKit.sign())}`,
  };
  const caller = (yield* authorizedCaller(
    env(),
    new Request("https://teak-api.test/v1/me", { headers }),
    "api",
    { keySet: authKit.keySet }
  )) as V1Caller;
  const found: string[] = [];
  for (const probe of probesFor(id)) {
    const url = new URL(
      `https://teak-api.test${pathFor(id)}${probe.query ? `?${probe.query}` : ""}`
    );
    const contract =
      checkV1Query(id, url) ??
      (probe.body === undefined ? null : checkV1Body(id, probe.body));
    const response = yield* Effect.promise(() =>
      serveV1Operation(env(), caller, {
        body: method === "GET" ? "" : (probe.body ?? ""),
        idempotencyKey: null,
        method,
        operationId: id,
        params: Object.fromEntries(
          [...PUBLIC_API_OPERATIONS[id].path.matchAll(/\{(\w+)\}/g)].map(
            ([, name]) => [
              name,
              pathFor(id).split("/")[
                PUBLIC_API_OPERATIONS[id].path.split("/").indexOf(`{${name}}`)
              ] as string,
            ]
          )
        ),
        url: url.href,
      })
    );
    if (!contract) {
      continue;
    }
    const label = probe.query || probe.body;
    const vault = (yield* Effect.promise(() =>
      response.json().catch(() => ({}))
    )) as {
      code?: string;
      error?: string;
    };
    if (response.status !== 400) {
      found.push(`${label}: contract refused, vault ${response.status}`);
    } else if (
      vault.code !== contract.code ||
      (vault.error !== contract.error && !probe.several)
    ) {
      found.push(
        `${label}: contract "${contract.error}", vault "${vault.error}"`
      );
    }
  }
  return found;
});

const seed = Effect.fnUntraced(function* () {
  world = yield* scenario();
  yield* world.put("users", [userDoc()]);
  yield* world.put("cards", [card]);
  yield* world.put("folders", [folder]);
});

describe("the /v1 contract decodes as the vault does", () => {
  for (const id of [...CONTRACT_DECODES].sort()) {
    it.live(id, () =>
      Effect.gen(function* () {
        expect(yield* disagreements(id)).toEqual([]);
      })
    );
  }
});

// `PARITY_REPORT=1 bun test contractParity` lists what still differs for the
// operations the vault judges alone.
describe.skipIf(!process.env.PARITY_REPORT)("not decoded yet", () => {
  it.live(
    "report",
    () =>
      Effect.gen(function* () {
        for (const id of Object.keys(
          API_OPERATIONS
        ) as PublicApiOperationId[]) {
          if (CONTRACT_DECODES.has(id) || id === "bootstrapAccount") {
            continue;
          }
          const found = yield* disagreements(id);
          if (found.length > 0) {
            console.log(`\n## ${id} (${found.length})\n${found.join("\n")}`);
          }
        }
      }),
    600_000
  );
});

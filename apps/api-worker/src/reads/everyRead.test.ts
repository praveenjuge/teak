import { describe, expect, test } from "bun:test";
import {
  APP_API_FUNCTIONS,
  type AppApiFunctionName,
  appApiPath,
} from "@teak/convex/shared/appApiContract";
import {
  PUBLIC_API_OPERATIONS,
  type PublicApiOperationId,
} from "@teak/convex/shared/publicApiContract";
import { functionNamed } from "../convex/functions";
import { fakeAuthKit } from "../test/authKit";
import { doc, scenario, TEAK_USER, userDoc } from "../test/vaultScenario";
import { identityFromClaims } from "./routes";
import { serveRead } from "./serve";

// Every read teak-api serves runs on a vault with an account in it: each
// app API query with arguments built from its own validator, and each `/v1`
// GET. None may fail for a reason of teak-api's (a function, table or call
// it doesn't serve); what each answers is tested in reads.test.ts.

const authKit = await fakeAuthKit();
const claims = JSON.parse(atob((await authKit.sign()).split(".")[1] ?? ""));
const identity = identityFromClaims(claims);

const world = await scenario();
const ids: Partial<Record<string, string>> = {};
const seed = async (table: string, fields: Record<string, unknown>) => {
  const document = doc(table, fields);
  ids[table] ??= document._id;
  await world.put(table, [document]);
  return document;
};

await world.put("users", [userDoc()]);
const card = await seed("cards", {
  userId: TEAK_USER,
  content: "A note about sourdough bread",
  type: "text",
  tags: ["baking"],
  createdAt: 1_764_000_000_000,
  updatedAt: 1_764_000_000_000,
});
await seed("folders", {
  userId: TEAK_USER,
  name: "Recipes",
  createdAt: 1_764_000_000_000,
  updatedAt: 1_764_000_000_000,
});
await seed("highlights", { userId: TEAK_USER, cardId: card._id });

const appQueries = (
  Object.entries(APP_API_FUNCTIONS) as [AppApiFunctionName, string][]
).filter(([, kind]) => kind === "query");

interface FieldJson {
  fieldType: Record<string, unknown> & { type: string };
  optional: boolean;
}

/** A value for a validator: a seeded ID for `v.id`, else a plain sample. */
const sampleFor = (validator: FieldJson["fieldType"]): unknown => {
  switch (validator.type) {
    case "id":
      return ids[validator.tableName as string] ?? card._id;
    case "string":
      return "sourdough";
    case "number":
      return 10;
    case "boolean":
      return false;
    case "literal":
      return validator.value;
    case "union":
      return sampleFor(
        (validator.value as FieldJson["fieldType"][])[0] ?? { type: "null" }
      );
    case "array":
      return [];
    case "object":
      return requiredArgs(validator.value as Record<string, FieldJson>);
    case "null":
      return null;
    default:
      return null;
  }
};

const requiredArgs = (fields: Record<string, FieldJson>) => {
  const args: Record<string, unknown> = {};
  for (const [name, field] of Object.entries(fields)) {
    if (name === "paginationOpts") {
      args[name] = { numItems: 10, cursor: null };
    } else if (!field.optional) {
      args[name] = sampleFor(field.fieldType);
    }
  }
  return args;
};

const argsFor = (name: AppApiFunctionName) => {
  const exported = JSON.parse(functionNamed(name, "query").exportArgs()) as {
    value: Record<string, FieldJson>;
  };
  return requiredArgs(exported.value);
};

const TEAK_API_FAILURE = /teak-api doesn't|isn't served|not served/u;

/** Reads whose data reaches teak-api in a later phase (shadow skips them). */
const LATER: Partial<Record<AppApiFunctionName, string>> = {
  "apiKeys:listUserApiKeys": "apiKeys/queries/list",
};

describe("every app API query runs", () => {
  test.each(
    appQueries.filter(([name]) => !LATER[name]).map(([name]) => [name])
  )("%s", async (name) => {
    const response = await serveRead(world.homes, {
      kind: "app",
      identity,
      request: {
        method: "POST",
        url: `https://teak-api.test${appApiPath(name)}`,
        headers: [["content-type", "application/json"]],
        body: JSON.stringify(argsFor(name)),
      },
    });
    expect(response.body).not.toMatch(TEAK_API_FAILURE);
    expect({
      name,
      status: response.status,
      body: response.status >= 500 ? response.body : "",
    }).toEqual({
      name,
      status: response.status < 500 ? response.status : 200,
      body: "",
    });
  });
});

describe("reads that wait for a later phase", () => {
  test.each(Object.entries(LATER))("%s fails by name", async (name, call) => {
    const response = await serveRead(world.homes, {
      kind: "app",
      identity,
      request: {
        method: "POST",
        url: `https://teak-api.test${appApiPath(name as AppApiFunctionName)}`,
        headers: [["content-type", "application/json"]],
        body: "{}",
      },
    });
    expect(response.status).toBe(500);
    expect(call).toBeTruthy();
  });
});

const PATH_VALUES: Record<string, () => string> = {
  cardId: () => card._id,
  folderId: () => ids.folders ?? "",
  operationId: () => "k000000000000000000000000000zzzz",
  runId: () => "k000000000000000000000000000zzzy",
  highlightId: () => ids.highlights ?? "",
};

const v1Reads = (
  Object.entries(PUBLIC_API_OPERATIONS) as [
    PublicApiOperationId,
    { method: string; path: string },
  ][]
).filter(
  ([id, spec]) =>
    spec.method === "GET" && id !== "getHealth" && id !== "getApiDiscovery"
);

describe("every /v1 read runs", () => {
  test.each(v1Reads.map(([id, spec]) => [id, spec.path]))(
    "%s",
    async (_id, path) => {
      const url = path.replace(
        /\{(\w+)\}/gu,
        (_match, name: string) => PATH_VALUES[name]?.() ?? name
      );
      const query = url.endsWith("/duplicate")
        ? "?url=https://example.com"
        : "";
      const response = await serveRead(world.homes, {
        kind: "v1",
        teakUserId: TEAK_USER,
        request: {
          method: "GET",
          url: `https://teak-api.test${url}${query}`,
          headers: [],
          body: null,
        },
      });
      expect(response.body).not.toMatch(TEAK_API_FAILURE);
      expect(response.status).toBeLessThan(500);
    }
  );
});

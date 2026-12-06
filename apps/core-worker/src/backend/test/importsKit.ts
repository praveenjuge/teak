import { beforeEach, expect } from "bun:test";
import type { DispatchItem } from "@teak/files-protocol";
import type { AppApiFunctionName } from "@teak/shared/appApiContract";
import { toWireJson, type Value } from "@teak/shared/wireValue";
import { backgroundContext } from "../background/context";
import type { CoreBackground } from "../background/core";
import { serveGateway } from "../background/gateway";
import {
  IMPORT_ACCOUNT_WRITES,
  IMPORT_APP_WRITES,
} from "../background/imports/app";
import {
  IMPORT_PART_BYTES,
  importUserKeyPrefix,
} from "../background/imports/constants";
import { IMPORT_GATEWAY } from "../background/imports/gateway";
import { appAnswer, appFailure, parseAppArgs } from "../reads/appApi";
import type { ReadEnv } from "../reads/context";
import * as vault from "../vault/schema";
import type { AccountContext } from "../writes/account/context";
import type { WriteContext } from "../writes/context";
import { runWrite } from "../writes/run";
import {
  doc,
  type Scenario,
  scenario,
  TEAK_USER,
  userDoc,
} from "./vaultScenario";
import { documents, testSession } from "./writeCalls";
// Registers the `import` and `cleanupImport` outbox kinds.
import "../background/imports/runs";
import { coreOps } from "./coreOps";

// What the import tests (src/background/imports) share: a vault and D1 with the owner signed in, a
// fake Core Worker (its ops over `CORE`, its `dispatch` over
// `CORE_BACKGROUND`), and the app functions and gateway ports run as the
// routes and the gateway run them.

export const NOW = Date.now();

export interface ImportWorld {
  coreAnswers: Record<string, (params: Record<string, unknown>) => unknown>;
  coreCalls: { op: string; params: Record<string, unknown> }[];
  dispatched: DispatchItem[];
  world: Scenario;
}

export const kit = {} as ImportWorld;

/** Gives every test a fresh world; call it once at a test file's top. */
export const setUpImportWorld = (): ImportWorld => {
  beforeEach(async () => {
    kit.world = await scenario();
    await kit.world.put("users", [userDoc()]);
    kit.coreCalls = [];
    kit.dispatched = [];
    kit.coreAnswers = {
      "create-multipart": ({ key }) => ({ key, uploadId: "upload-1" }),
      "complete-multipart": ({ key, expectedSize }) => ({
        etag: "joined",
        key,
        size: expectedSize,
      }),
      "abort-multipart": () => ({ aborted: true }),
    };
  });
  return kit;
};

/** The Core Worker's ops over `CORE`, answering what each test sets. */
const fakeCore = coreOps({
  fetch: async (_url: string, init?: RequestInit) => {
    const { op, params } = JSON.parse(String(init?.body)) as {
      op: string;
      params: Record<string, unknown>;
    };
    kit.coreCalls.push({ op, params });
    const answer = kit.coreAnswers[op];
    if (!answer) {
      return Response.json(
        { ok: false, error: { code: "INTERNAL", message: "no fake" } },
        { status: 500 }
      );
    }
    return Response.json({ ok: true, data: await answer(params) });
  },
});

const fakeBackground: CoreBackground = {
  aiBackfill: () => Promise.resolve(),
  dispatch: (_vault, items) => {
    kit.dispatched.push(...items);
    return Promise.resolve({
      results: items.map((_, index) => ({ index, ok: true })),
    });
  },
  endings: () => Promise.resolve([]),
  events: (items) =>
    Promise.resolve({
      results: items.map((_, index) => ({ index, ok: true })),
    }),
};

export const env = () =>
  ({
    ...kit.world.env,
    CORE: fakeCore,
    CORE_BACKGROUND: fakeBackground,
  }) as unknown as ReadEnv & { CORE_BACKGROUND: CoreBackground };

const prepare = (now: number) => ({
  env: env(),
  global: kit.world.writeStores.global,
  now,
  teakUserId: TEAK_USER,
});

const answered = (run: () => Promise<unknown>) =>
  run().then(
    (result) => appAnswer(200, toWireJson((result ?? null) as Value)),
    (error: unknown) => appFailure(error, "write")
  );

const asResponse = (response: ReturnType<typeof appAnswer>) => ({
  status: response.status,
  body: JSON.parse(response.body) as any,
});

/** An import action, run as `runAccountWrite` runs it for the owner. */
export const action = async (
  name: AppApiFunctionName,
  args: unknown,
  now = NOW
) => {
  const write = IMPORT_ACCOUNT_WRITES[name];
  if (!write) {
    throw new Error(`no action ${name}`);
  }
  const parsed = parseAppArgs(write.args, JSON.stringify(args));
  if ("answer" in parsed) {
    return asResponse(parsed.answer);
  }
  const read = {
    env: env(),
    global: kit.world.writeStores.global,
    now,
    requestUrl: "https://api.teakvault.com/app",
    session: testSession(TEAK_USER),
    teakUserId: TEAK_USER,
  };
  const ctx: AccountContext = {
    ...read,
    read: { ...read, vault: kit.world.writeStores.vault },
    vault: (work) => runWrite(kit.world.writeStores, prepare(now), work),
  };
  return asResponse(await answered(() => write.run(ctx, parsed.args)));
};

/** `dataImport:recordImportPart`, run as `runAppWrite` runs it. */
export const recordPart = async (args: unknown, now = NOW) => {
  const write = IMPORT_APP_WRITES["dataImport:recordImportPart"];
  if (!write) {
    throw new Error("no recordImportPart");
  }
  const parsed = parseAppArgs(write.args, JSON.stringify(args));
  if ("answer" in parsed) {
    return asResponse(parsed.answer);
  }
  return asResponse(
    await answered(() =>
      runWrite(kit.world.writeStores, prepare(now), (ctx) =>
        write.run(ctx, parsed.args)
      )
    )
  );
};

export const background = (now = NOW) =>
  backgroundContext(kit.world.writeStores, env(), TEAK_USER, () => now);

/** A Workflow's call through the gateway, with wire JSON both ways. */
export const call = async (
  kind: "mutation" | "query",
  name: string,
  args: Record<string, unknown>,
  now = NOW
) => {
  const bg = background(now);
  return await serveGateway(
    IMPORT_GATEWAY,
    { background: bg, write: bg.write },
    { args: toWireJson(args as Value), kind, name }
  );
};

/** A gateway answer's value; throws its message when it was refused. */
export const value = <T = any>(answer: Awaited<ReturnType<typeof call>>): T => {
  if (!answer.ok) {
    throw new Error(answer.error.message);
  }
  return answer.value as T;
};

export const write = <T>(work: (ctx: WriteContext) => T, now = NOW) =>
  runWrite(kit.world.writeStores, prepare(now), work);

export const jobs = () => documents(kit.world, vault.importJobs);
export const items = () => documents(kit.world, vault.importJobItems);
export const cards = () => documents(kit.world, vault.cards);
export const outbox = () => documents(kit.world, vault.workflowDispatches);
export const deletedKeys = () =>
  outbox()
    .filter((row) => row.kind === "deleteObjects")
    .flatMap((row) => row.keys as string[]);

export const userPrefix = () => importUserKeyPrefix(kit.world.env, TEAK_USER);

export const ARCHIVE = {
  mode: "archive",
  fileName: "teak-export.zip",
  fileSize: IMPORT_PART_BYTES + 10,
  fileLastModified: 1_700_000_000_000,
};

export const startUpload = () =>
  action("importUpload:createImportUpload", ARCHIVE);

export const recordBothParts = async (jobId: string) => {
  expect(
    await recordPart({
      jobId,
      partNumber: 1,
      etag: '"first"',
      size: IMPORT_PART_BYTES,
    })
  ).toEqual({ status: 200, body: null });
  expect(
    (await recordPart({ jobId, partNumber: 2, etag: "second", size: 10 }))
      .status
  ).toBe(200);
};

/** A job the Workflow is running, staged as `markQueued` leaves it. */
export const stagedJob = async (fields: Record<string, unknown> = {}) => {
  const job = doc("importJobs", {
    userId: TEAK_USER,
    mode: "bookmarks",
    status: "importing",
    phase: "Importing",
    fileName: "bookmarks.html",
    fileSize: 100,
    fileLastModified: 1,
    sourceKey: `${userPrefix()}/pending/import-source/x-bookmarks.html`,
    cancelRequested: false,
    parsedCount: 0,
    processedCount: 0,
    createdCount: 0,
    skippedCount: 0,
    failedCount: 0,
    createdAt: 1,
    updatedAt: 1,
    stagedItems: { pages: 0, parts: 0, cursor: 0, part: 1, offset: 0 },
    ...fields,
  });
  await kit.world.put("importJobs", [job]);
  return job._id;
};

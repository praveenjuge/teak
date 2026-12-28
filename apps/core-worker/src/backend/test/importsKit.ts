import { beforeEach, expect, setSystemTime } from "bun:test";
import type { PublicApiOperationId } from "@teak/api/contract";
import { Cause, Effect } from "effect";
import { tryCall } from "../../boundary/call";
import {
  IMPORT_PART_BYTES,
  importUserKeyPrefix,
} from "../../workflows/import/vault/constants";
import { backgroundContext } from "../background/context";
import type { ReadEnv } from "../reads/context";
import * as vault from "../vault/schema";
import { type VaultWork, vaultWrite } from "../writes/run";
import { callVault, type Settled, settle } from "./fakeCore";
import {
  doc,
  type Scenario,
  scenario,
  TEAK_USER,
  userDoc,
} from "./vaultScenario";
import { asUser, documents } from "./writeCalls";
import "../../workflows/import/vault/runs";
import { fakeCoreBindings } from "./coreBindings";
import { coreOps } from "./coreOps";

// What the import tests (src/workflows/import/vault) share: a vault and D1 with the owner signed in, a
// fake Core Worker (its ops over `CORE`, its Workflows and queues from
// test/coreBindings.ts), and the `/v1` operations and the import Workflow's vault methods run as the
// routes and the vault run them.

export const NOW = Date.now();

export interface ImportWorld {
  bindings: ReturnType<typeof fakeCoreBindings>;
  coreAnswers: Record<string, (params: Record<string, unknown>) => unknown>;
  coreCalls: { op: string; params: Record<string, unknown> }[];
  world: Scenario;
}

export const kit = {} as ImportWorld;

export const setUpImportWorld = (): ImportWorld => {
  beforeEach(() =>
    Effect.runPromise(
      Effect.gen(function* () {
        kit.world = yield* scenario();
        yield* kit.world.put("users", [userDoc()]);
        kit.coreCalls = [];
        kit.bindings = fakeCoreBindings();
        kit.coreAnswers = {
          "create-multipart": ({ key }) => ({ key, uploadId: "upload-1" }),
          "complete-multipart": ({ key, expectedSize }) => ({
            etag: "joined",
            key,
            size: expectedSize,
          }),
          "abort-multipart": () => ({ aborted: true }),
        };
      })
    )
  );
  return kit;
};

const fakeCore = coreOps({
  fetch: (_url: string, init?: RequestInit) =>
    Effect.runPromise(
      Effect.gen(function* () {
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
        return Response.json({
          ok: true,
          data: yield* tryCall({
            try: () => answer(params),
            catch: (cause) => new Cause.UnknownError(cause),
          }).pipe(Effect.catch((error) => Effect.die(error.cause))),
        });
      })
    ),
});

export const env = () =>
  ({
    ...kit.world.env,
    ...kit.bindings.env,
    CORE: fakeCore,
  }) as unknown as ReadEnv;

const prepare = (now: number) => ({
  env: env(),
  global: kit.world.writeStores.global,
  now,
  teakUserId: TEAK_USER,
});

/** A Teak app's `/v1` call at `now`. */
export const action = (
  operationId: PublicApiOperationId,
  call: Parameters<typeof asUser>[2] = {},
  now = NOW
) => {
  setSystemTime(new Date(now));
  return asUser(kit.world, operationId, { env: env(), ...call }).pipe(
    Effect.ensuring(Effect.sync(() => setSystemTime()))
  );
};

export const background = (now = NOW) =>
  backgroundContext(kit.world.writeStores, env(), TEAK_USER, () => now);

export const call = (name: string, args: Record<string, unknown>, now = NOW) =>
  settle(() => callVault(background(now), { args, name }));

export const value = <T = any>(answer: Settled): T => {
  if (!answer.ok) {
    throw new Error(answer.error.message);
  }
  return answer.value as T;
};

export const write = <A, E>(work: VaultWork<A, E>, now = NOW) =>
  vaultWrite(kit.world.writeStores, prepare(now), work);

export const jobs = () => documents(kit.world, vault.importJobs);
export const sessions = () => documents(kit.world, vault.fileUploadSessions);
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

export const startUpload = () => action("createImport", { body: ARCHIVE });

export const recordPart = (
  importId: string,
  part: { etag: string; partNumber: number; size: number }
) => action("recordImportPart", { params: { importId }, body: part });

export const recordBothParts = (importId: string) =>
  Effect.gen(function* () {
    for (const part of [
      { partNumber: 1, etag: '"first"', size: IMPORT_PART_BYTES },
      { partNumber: 2, etag: "second", size: 10 },
    ]) {
      expect((yield* recordPart(importId, part)).status).toBe(204);
    }
  });

export const stagedJob = (fields: Record<string, unknown> = {}) =>
  Effect.gen(function* () {
    const job = doc("importJobs", {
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
    yield* kit.world.put("importJobs", [job]);
    return job._id;
  });

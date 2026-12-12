import { beforeEach, expect } from "bun:test";
import type { AppApiFunctionName } from "@teak/api/appApi/contract";
import { toWireJson, type Value } from "@teak/api/appApi/wireValue";
import { Cause, Effect } from "effect";
import { tryCall } from "../../boundary/call";
import {
  IMPORT_ACCOUNT_WRITES,
  IMPORT_APP_WRITES,
} from "../../workflows/import/vault/app";
import {
  IMPORT_PART_BYTES,
  importUserKeyPrefix,
} from "../../workflows/import/vault/constants";
import type { AccountContext } from "../account/context";
import { backgroundContext } from "../background/context";
import {
  appAnswer,
  appFailure,
  appOutcome,
  parseAppArgs,
} from "../reads/appApi";
import type { ReadEnv } from "../reads/context";
import * as vault from "../vault/schema";
import type { WriteContext } from "../writes/context";
import { runWrite, vaultWrite } from "../writes/run";
import { callVault, type Settled, settle } from "./fakeCore";
import {
  doc,
  type Scenario,
  scenario,
  TEAK_USER,
  userDoc,
} from "./vaultScenario";
import { documents, testSession } from "./writeCalls";
// Registers the `import` and `cleanupImport` outbox kinds.
import "../../workflows/import/vault/runs";
import { fakeCoreBindings } from "./coreBindings";
import { coreOps } from "./coreOps";

// What the import tests (src/workflows/import/vault) share: a vault and D1 with the owner signed in, a
// fake Core Worker (its ops over `CORE`, its Workflows and queues from
// test/coreBindings.ts), and the app functions and the import Workflow's vault methods run as the
// routes and the vault run them.

export const NOW = Date.now();

export interface ImportWorld {
  /** What the outbox handed the Core Worker (test/coreBindings.ts). */
  bindings: ReturnType<typeof fakeCoreBindings>;
  coreAnswers: Record<string, (params: Record<string, unknown>) => unknown>;
  coreCalls: { op: string; params: Record<string, unknown> }[];
  world: Scenario;
}

export const kit = {} as ImportWorld;

/** Gives every test a fresh world; call it once at a test file's top. */
export const setUpImportWorld = (): ImportWorld => {
  beforeEach(() =>
    Effect.runPromise(
      Effect.gen(function* () {
        kit.world = yield* Effect.promise(() => scenario());
        yield* Effect.promise(() => kit.world.put("users", [userDoc()]));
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

/** The Core Worker's ops over `CORE`, answering what each test sets. */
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

const answered = (run: () => unknown) =>
  appOutcome(run).pipe(
    Effect.match({
      onSuccess: (result) =>
        appAnswer(200, toWireJson((result ?? null) as Value)),
      onFailure: (error) => appFailure(error, "write"),
    })
  );

const asResponse = (response: ReturnType<typeof appAnswer>) => ({
  status: response.status,
  body: JSON.parse(response.body) as any,
});

/** An import action, run as `runAccountWrite` runs it for the owner. */
export const action = (name: AppApiFunctionName, args: unknown, now = NOW) =>
  Effect.runPromise(
    Effect.gen(function* () {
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
        writing: (work) =>
          vaultWrite(kit.world.writeStores, prepare(now), work),
      };
      return asResponse(yield* answered(() => write.run(ctx, parsed.args)));
    })
  );

/** `dataImport:recordImportPart`, run as `runAppWrite` runs it. */
export const recordPart = (args: unknown, now = NOW) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const write = IMPORT_APP_WRITES["dataImport:recordImportPart"];
      if (!write) {
        throw new Error("no recordImportPart");
      }
      const parsed = parseAppArgs(write.args, JSON.stringify(args));
      if ("answer" in parsed) {
        return asResponse(parsed.answer);
      }
      return asResponse(
        yield* answered(() =>
          runWrite(kit.world.writeStores, prepare(now), (ctx) =>
            write.run(ctx, parsed.args)
          )
        )
      );
    })
  );

export const background = (now = NOW) =>
  backgroundContext(kit.world.writeStores, env(), TEAK_USER, () => now);

/** The import Workflow's call to one of the vault's methods, settled. */
export const call = (name: string, args: Record<string, unknown>, now = NOW) =>
  settle(() => callVault(background(now), { args, name }));

/** A call's value; throws its message when it was refused. */
export const value = <T = any>(answer: Settled): T => {
  if (!answer.ok) {
    throw new Error(answer.error.message);
  }
  return answer.value as T;
};

export const write = <T>(work: (ctx: WriteContext) => T, now = NOW) =>
  runWrite(kit.world.writeStores, prepare(now), work);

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

export const startUpload = () =>
  action("importUpload:createImportUpload", ARCHIVE);

export const recordBothParts = (jobId: string) =>
  Effect.runPromise(
    Effect.gen(function* () {
      expect(
        yield* Effect.promise(() =>
          recordPart({
            jobId,
            partNumber: 1,
            etag: '"first"',
            size: IMPORT_PART_BYTES,
          })
        )
      ).toEqual({ status: 200, body: null });
      expect(
        (yield* Effect.promise(() =>
          recordPart({ jobId, partNumber: 2, etag: "second", size: 10 })
        )).status
      ).toBe(200);
    })
  );

/** A job the Workflow is running, staged as `markQueued` leaves it. */
export const stagedJob = (fields: Record<string, unknown> = {}) =>
  Effect.runPromise(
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
      yield* Effect.promise(() => kit.world.put("importJobs", [job]));
      return job._id;
    })
  );

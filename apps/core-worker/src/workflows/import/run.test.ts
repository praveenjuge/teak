import { describe, expect, it } from "@teak/effect-test";
import { CARD_ERROR_MESSAGES } from "@teak/shared/constants";
import { importStagedPartKey } from "@teak/shared/import/indexItems";
import { Effect } from "effect";
import { strToU8, zipSync } from "fflate";
import { runStep } from "../../test/cardProcessingKit";
import { createFakeQueue } from "../../test/fakeQueue";
import { createTestRun, type WrapVault } from "../../test/fakeRun";
import type { FakeHandler } from "../../test/fakeVault";
import { runImport } from "./run";

const USER_PREFIX = "users/0000abcd/cards";
const SOURCE_KEY = `${USER_PREFIX}/upload-pending-v2/import-source/source.zip`;

interface Item {
  _id: string;
  content: string;
  extractedFileKey?: string;
  failureCode?: string;
  failureReason?: string;
  fileName?: string;
  filePath?: string;
  mimeType?: string;
  sourceIndex: number;
  status: string;
  type: string;
  url?: string;
}

const importBackend = (job: Record<string, unknown> = {}) => {
  const state = {
    cancelRequested: false,
    createdCount: 0,
    failedCount: 0,
    fileSize: 0,
    mode: "archive",
    skippedCount: 0,
    sourceKey: SOURCE_KEY,
    status: "queued",
    userId: "u1",
    userKeyPrefix: USER_PREFIX,
    ...job,
  } as Record<string, unknown> & { failedCount: number };
  const items: Item[] = [];
  const owned: string[] = [];
  const created: string[] = [];
  const handlers: Record<string, FakeHandler> = {
    finishImportJob: (args) => {
      Object.assign(state, args);
      return null;
    },
    getFailureReportRows: () => ({
      continueCursor: "",
      isDone: true,
      page: items.filter((item) => item.status === "failed"),
    }),
    getImportJob: () => ({ ...state }),
    setImportPhase: ({ status }) => {
      if (state.cancelRequested) {
        return { canceled: true };
      }
      state.status = status;
      return { canceled: false };
    },
    bindImportSource: ({ sourceEtag }) => {
      state.sourceEtag = sourceEtag;
      return sourceEtag;
    },
    registerObject: ({ key }) => {
      owned.push(key as string);
      return true;
    },
  };
  return {
    created,
    handlers,
    items,
    owned,
    state,
  };
};

const setup = (
  backend: ReturnType<typeof importBackend>,
  source?: Uint8Array,
  wrapVault?: WrapVault
) => {
  const queue = createFakeQueue();
  const test = createTestRun(
    { jobId: "job-1" },
    {
      env: { OBJECT_DELETIONS: queue.queue as never },
      handlers: backend.handlers,
      instanceId: "import-job-1",
      wrapVault,
    }
  );
  if (source) {
    test.bucket.objects.set(SOURCE_KEY, { bytes: source });
    backend.state.fileSize = source.length;
  }
  const deletedKeys = () =>
    queue.sent.flatMap((message) => (message.body as { keys: string[] }).keys);
  return { ...test, deletedKeys };
};

const archive = (
  cards: unknown[],
  files: Record<string, Uint8Array> = {}
): Uint8Array =>
  zipSync(
    {
      "manifest.json": strToU8(JSON.stringify({ cards, version: 1 })),
      ...files,
    },
    { level: 0 }
  );

interface Staged {
  cursor: number | null;
  offset: number;
  pages: number;
  part: number;
  parts: number;
}

const stagedBackend = (job: Record<string, unknown> = {}) => {
  const backend = importBackend({
    parsedCount: 0,
    processedCount: 0,
    stagedItems: { cursor: 0, offset: 0, pages: 0, part: 1, parts: 0 },
    ...job,
  });
  const { handlers, items, state } = backend;
  const counts = state as unknown as Record<string, number>;
  let createStaged = (batch: Item[]) => ({
    consumed: batch.length,
    result: { limitReached: false } as Record<string, unknown>,
  });
  handlers.recordImportFailures = ({ items: failed }) => {
    for (const item of failed as Item[]) {
      if (!items.some((entry) => entry.sourceIndex === item.sourceIndex)) {
        items.push({
          ...item,
          _id: `item-${String(item.sourceIndex)}`,
          status: "failed",
        });
      }
    }
    return null;
  };
  handlers.recordImportPage = (args) => {
    const current = state.stagedItems as Staged;
    const page = args.page as number;
    if (current.pages >= page) {
      return null;
    }
    if (current.pages !== page - 1 || current.cursor !== args.cursor) {
      throw new Error("staged_page_out_of_order");
    }
    const skipped = args.skipped as number;
    const failed = args.failed as number;
    counts.parsedCount += args.parsed as number;
    counts.processedCount += skipped + failed;
    counts.skippedCount += skipped;
    counts.failedCount += failed;
    state.stagedItems = {
      ...current,
      cursor: args.nextCursor as number | null,
      pages: page,
      parts: current.parts + (args.parts as number),
    };
    return null;
  };
  handlers.createImportBatch = (args) => {
    const current = state.stagedItems as Staged;
    const from = args.from as { offset: number; part: number };
    if (
      state.cancelRequested ||
      current.part !== from.part ||
      current.offset !== from.offset
    ) {
      return { limitReached: false };
    }
    const batch = args.items as Item[];
    const { consumed, result } = createStaged(batch);
    for (const item of batch.slice(0, consumed)) {
      if (item.failureCode) {
        items.push({
          ...item,
          _id: `item-${String(item.sourceIndex)}`,
          status: "failed",
        });
        counts.failedCount += 1;
      } else {
        backend.created.push(item.content);
        counts.createdCount += 1;
      }
    }
    state.stagedItems = {
      ...current,
      offset: (args.offset as number) + consumed,
      part: args.part as number,
    };
    return result;
  };
  return {
    ...backend,
    setCreateStaged: (next: typeof createStaged) => {
      createStaged = next;
    },
  };
};

const loseResponseOnce =
  (name: string): WrapVault =>
  (binding) => {
    let lost = false;
    return {
      ...binding,
      call: (vault, called, args, guard) =>
        Effect.runPromise(
          Effect.gen(function* () {
            const answer = yield* Effect.promise(() =>
              binding.call(vault, called, args, guard)
            );
            if (!lost && called === name) {
              lost = true;
              throw new Error("the backend answer lost");
            }
            return answer;
          })
        ),
    };
  };

const partKey = (part: number) =>
  importStagedPartKey(USER_PREFIX, "job-1", part);

const writtenParts = (test: ReturnType<typeof setup>) =>
  test.bucket.puts
    .filter((put) => put.key.includes("/staged/"))
    .map((put) => ({
      contents: (
        JSON.parse(new TextDecoder().decode(put.bytes)) as { items: Item[] }
      ).items.map((item) => item.content),
      key: put.key,
    }));

const stageParts = (
  test: ReturnType<typeof setup>,
  parts: Omit<Item, "_id" | "status">[][]
) => {
  for (const [index, items] of parts.entries()) {
    test.bucket.objects.set(partKey(index + 1), {
      bytes: strToU8(JSON.stringify({ items })),
    });
  }
};

const note = (index: number) => ({
  content: `Note ${String(index)}`,
  sourceIndex: index,
  type: "text",
});

describe("runImport", () => {
  it.live(
    "an index page whose answer was lost counts its items once and writes the same part",
    () =>
      Effect.gen(function* () {
        const backend = stagedBackend();
        const test = setup(
          backend,
          archive([
            { content: "First", type: "text" },
            { content: "Broken", type: "not-a-type" },
            { content: "Second", type: "text" },
          ]),
          loseResponseOnce("recordImportPage")
        );

        expect(
          yield* Effect.promise(() =>
            runStep(runImport(test.run, { backend: test.backend }))
          )
        ).toEqual({
          status: "completed",
        });

        expect(
          test.steps.records.find((record) => record.name === "index page 1")
        ).toMatchObject({ attempts: 2, outcome: "ok" });
        expect(backend.state).toMatchObject({
          createdCount: 2,
          failedCount: 1,
          parsedCount: 3,
          stagedItems: { pages: 1, parts: 1 },
        });
        expect(backend.items).toHaveLength(1);
        expect(new Set(writtenParts(test).map((part) => part.key))).toEqual(
          new Set([partKey(1)])
        );
        expect(backend.created).toEqual(["First", "Second"]);
      })
  );

  it.live("a card batch whose answer was lost is not created twice", () =>
    Effect.gen(function* () {
      const backend = stagedBackend({
        stagedItems: { cursor: null, offset: 0, pages: 1, part: 1, parts: 1 },
        status: "importing",
      });
      const test = setup(
        backend,
        undefined,
        loseResponseOnce("createImportBatch")
      );
      stageParts(test, [Array.from({ length: 7 }, (_, index) => note(index))]);

      expect(
        yield* Effect.promise(() =>
          runStep(runImport(test.run, { backend: test.backend }))
        )
      ).toEqual({
        status: "completed",
      });

      expect(backend.created).toEqual(
        Array.from({ length: 7 }, (_, index) => `Note ${String(index)}`)
      );
    })
  );
  it.live(
    "a cancel between card batches finishes canceled and deletes the staged parts",
    () =>
      Effect.gen(function* () {
        const backend = stagedBackend({
          stagedItems: { cursor: null, offset: 0, pages: 1, part: 1, parts: 2 },
          status: "importing",
        });
        backend.setCreateStaged((batch) => {
          backend.state.cancelRequested = true;
          return { consumed: batch.length, result: { limitReached: false } };
        });
        const test = setup(backend);
        stageParts(test, [
          Array.from({ length: 8 }, (_, index) => note(index)),
          [note(8)],
        ]);

        expect(
          yield* Effect.promise(() =>
            runStep(runImport(test.run, { backend: test.backend }))
          )
        ).toEqual({
          status: "canceled",
        });

        expect(backend.created).toHaveLength(5);
        expect(backend.state).toMatchObject({
          stagedItems: { offset: 5, part: 1 },
          status: "canceled",
        });
        expect(test.deletedKeys()).toEqual([
          SOURCE_KEY,
          partKey(1),
          partKey(2),
        ]);
      })
  );

  it.live("stops at the card limit and fails the job with its message", () =>
    Effect.gen(function* () {
      const backend = stagedBackend({
        stagedItems: { cursor: null, offset: 0, pages: 1, part: 1, parts: 1 },
        status: "importing",
      });
      backend.setCreateStaged(() => ({
        consumed: 0,
        result: { limitReached: true },
      }));
      const test = setup(backend);
      stageParts(test, [[note(0), note(1)]]);

      expect(
        yield* Effect.promise(() =>
          runStep(runImport(test.run, { backend: test.backend }))
        )
      ).toEqual({
        status: "failed",
      });

      expect(backend.state).toMatchObject({
        failureClass: CARD_ERROR_MESSAGES.CARD_LIMIT_REACHED,
        status: "failed",
      });
    })
  );
});

import { setSystemTime } from "bun:test";
import {
  afterEach,
  describe,
  expect,
  it,
} from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { unzipSync } from "fflate";
import { runStep } from "../../test/cardProcessingKit";
import { createTestRun } from "../../test/fakeRun";
import type { createFakeStep } from "../../test/fakeStep";
import type { FakeHandler } from "../../test/fakeVault";
import { makePng } from "../../test/testsupport";
import { filesOp } from "../filesOps";
import { runExport } from "./run";

const ARTIFACT_KEY = "exports/0123456789abcdef/job-1-2026-10-16.zip";
const MANIFEST_KEY = `${ARTIFACT_KEY}.manifest.json`;

interface FakeCard {
  aiSummary?: string;
  aiTags?: string[];
  content: string;
  createdAt: number;
  fileKey?: string;
  fileMetadata?: { fileName: string; fileSize: number; mimeType?: string };
  folderIds?: string[];
  hasHighlights?: boolean;
  id: string;
  isDeleted?: boolean;
  isFavorited?: boolean;
  notes?: string;
  tags?: string[];
  type: string;
  updatedAt: number;
  url?: string;
}

const card = (id: string, fileName?: string): FakeCard => ({
  id,
  content: `card ${id}`,
  createdAt: 1,
  type: fileName ? "image" : "text",
  updatedAt: 1,
  ...(fileName
    ? {
        fileKey: `users/u1/cards/${id}/file/${fileName}`,
        fileMetadata: { fileName, fileSize: 10 },
      }
    : {}),
});

const exportBackend = (
  cards: FakeCard[],
  options: {
    cancelRequested?: boolean;
    folders?: Array<{ id: string; name: string }>;
    highlights?: Record<
      string,
      Array<{
        anchored: boolean;
        createdAt: number;
        note?: string;
        quote: string;
      }>
    >;
    pageSize?: number;
  } = {}
) => {
  const job: Record<string, unknown> = {
    cancelRequested: options.cancelRequested ?? false,
    status: "pending",
  };
  const owned: string[] = [];
  const active = (id: string) =>
    cards.find((entry) => entry.id === id && entry.isDeleted !== true);
  const pageOf = (cursor: unknown, numItems: unknown) => {
    const size = options.pageSize ?? (numItems as number);
    const start = Number(cursor ?? 0);
    const page = cards
      .slice(start, start + size)
      .filter((entry) => entry.isDeleted !== true);
    const isDone = start + size >= cards.length;
    return {
      addedBytes: page.reduce(
        (sum, entry) => sum + (entry.fileMetadata?.fileSize ?? 0),
        0
      ),
      cursor: isDone ? null : String(start + size),
      isDone,
      page,
    };
  };
  const handlers: Record<string, FakeHandler> = {
    completeExport: (args) => {
      Object.assign(job, args, { status: "ready" });
      return null;
    },
    failExport: ({ failureClass }) => {
      job.status = failureClass === "canceled" ? "canceled" : "failed";
      job.failureClass = failureClass;
      return null;
    },
    getExportCardsByIds: ({ cardIds }) =>
      (cardIds as string[]).flatMap((id) => {
        const found = active(id);
        return found ? [found] : [];
      }),
    getExportFolderNames: () => options.folders ?? [],
    getExportHighlights: ({ cardIds }) => {
      const [first] = cardIds as string[];
      const highlights = first ? options.highlights?.[first] : undefined;
      return {
        cards: highlights ? [{ cardId: first, highlights }] : [],
        read: first ? 1 : 0,
      };
    },
    getExportSnapshotPage: ({ cursor, numItems }) => {
      const { page, ...rest } = pageOf(cursor, numItems);
      return { ...rest, cardIds: page.map((entry) => entry.id) };
    },
    isCancelRequested: () => job.cancelRequested,
    markExportRunning: () => {
      if (job.cancelRequested) {
        return { canceled: true };
      }
      job.status = "running";
      return { artifactKey: ARTIFACT_KEY, canceled: false };
    },
    recordExportProgress: ({ processedCount, stage }) => {
      Object.assign(job, {
        ...(processedCount === undefined ? {} : { processedCount }),
        ...(stage === undefined ? {} : { stage }),
      });
      return null;
    },
    registerObject: ({ key }) => {
      owned.push(key as string);
      return true;
    },
  };
  return { cards, handlers, job, owned };
};

const setup = (
  backend: ReturnType<typeof exportBackend>,
  options: {
    handlers?: Record<string, FakeHandler>;
    step?: ReturnType<typeof createFakeStep>;
  } = {}
) =>
  createTestRun(
    { jobId: "job-1", userId: "u1" },
    {
      handlers: { ...backend.handlers, ...options.handlers },
      instanceId: "export-job-1",
      ...(options.step ? { step: options.step } : {}),
    }
  );

const archiveEntries = (bytes: Uint8Array) => unzipSync(bytes);

afterEach(() => {
  setSystemTime();
});

describe("runExport", () => {
  it.live("a library over the card cap fails the job before the archive", () =>
    Effect.gen(function* () {
      const backend = exportBackend([card("c1")]);
      const test = setup(backend, {
        handlers: {
          getExportSnapshotPage: () => ({
            addedBytes: 0,
            cardIds: Array.from({ length: 10_001 }, (_, index) => `c${index}`),
            cursor: null,
            isDone: true,
          }),
        },
      });

      expect(
        yield* Effect.promise(() =>
          runStep(runExport(test.run, { backend: test.backend }))
        )
      ).toEqual({
        status: "failed",
      });

      expect(backend.job).toMatchObject({
        failureClass: "cap_exceeded",
        status: "failed",
      });
      expect(test.bucket.objects.has(ARTIFACT_KEY)).toBe(false);
    })
  );

  it.live("the archive and its manifest are what the cards hold", () =>
    Effect.gen(function* () {
      const seeded = (): FakeCard[] => [
        {
          ...card("c5", "photo one.png"),
          aiSummary: "A tiny square",
          aiTags: ["square"],
          folderIds: ["f1", "f2"],
          isFavorited: true,
          notes: 'first, "quoted"',
          tags: ["design", "secret"],
        },
        { ...card("c4"), content: "Line one\nLine two", tags: ["a,b"] },
        { ...card("c3"), isDeleted: true },
        {
          ...card("c2"),
          content: "https://example.com/page",
          type: "link",
          url: "https://example.com/page",
        },
        { ...card("c1", "missing.pdf"), type: "document" },
      ];
      const folders = [
        { id: "f1", name: "Work" },
        { id: "f2", name: "Ideas" },
      ];
      const build = Effect.fnUntraced(function* () {
        setSystemTime(new Date("2026-10-16T12:00:00.000Z"));
        const backend = exportBackend(seeded(), { folders, pageSize: 2 });
        const test = setup(backend);
        test.bucket.objects.set("users/u1/cards/c5/file/photo one.png", {
          bytes: makePng(2, 2),
        });
        yield* Effect.promise(() =>
          runStep(runExport(test.run, { backend: test.backend }))
        );
        return {
          artifact: test.bucket.storedBytes(ARTIFACT_KEY) as Uint8Array,
          job: backend.job,
          manifests: test.bucket.puts
            .filter((put) => put.key === MANIFEST_KEY)
            .map((put) => new TextDecoder().decode(put.bytes)),
        };
      });

      const stepState = yield* build();
      const again = yield* build();

      expect(stepState.manifests).toHaveLength(2);
      expect(again.artifact).toEqual(stepState.artifact);
      const entries = archiveEntries(stepState.artifact);
      expect(Object.keys(entries)).toEqual([
        "manifest.json",
        "cards.json",
        "bookmarks.html",
        "cards.csv",
        "files/c5-photo-one.png",
      ]);
      expect(stepState.job).toMatchObject({
        cardCount: 4,
        filesIncluded: 1,
        filesOmitted: 1,
      });
    })
  );
  it.live(
    "a cancel that lands while the archive builds deletes the built archive",
    () =>
      Effect.gen(function* () {
        const backend = exportBackend([card("c1", "kept.png")]);
        const test = setup(backend);
        test.bucket.objects.set("users/u1/cards/c1/file/kept.png", {
          bytes: makePng(1, 1),
        });

        expect(
          yield* Effect.promise(() =>
            runStep(
              runExport(test.run, {
                backend: test.backend,
                ops: (spec) =>
                  filesOp(test.env, spec).pipe(
                    Effect.tap(() =>
                      Effect.sync(() => {
                        if (spec.op === "build-export") {
                          backend.job.cancelRequested = true;
                        }
                      })
                    )
                  ),
              })
            )
          )
        ).toEqual({ status: "canceled" });

        expect(backend.job.status).toBe("canceled");
        expect(
          [...test.bucket.objects.keys()].filter((key) =>
            key.startsWith(ARTIFACT_KEY)
          )
        ).toEqual([]);
      })
  );
});

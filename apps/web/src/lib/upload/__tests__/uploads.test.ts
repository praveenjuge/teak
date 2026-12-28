import { afterEach, beforeEach, describe, expect, mock } from "bun:test";
import type { UploadMultipleFilesResultItem } from "@teak/shared";
import { MAX_FILES_PER_UPLOAD } from "@teak/shared/constants";
import { it } from "@teak/shared/testing/effectTest";
import { Effect, Exit, Scope } from "effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { type AppServices, StoreService } from "@/lib/appStore/ui";
import type { EachUpload } from "../fileUploads";

const batches: Array<{ files: string[]; finish: () => void }> = [];
let crash = false;
mock.module("../fileUploads", () => ({
  fileUploads: Effect.succeed({
    uploadFiles: (files: readonly File[], _each: EachUpload) =>
      crash
        ? Effect.die(new Error("offline"))
        : Effect.callback<UploadMultipleFilesResultItem[]>((resume) => {
            batches.push({
              files: files.map((file) => file.name),
              finish: () =>
                resume(
                  Effect.succeed(
                    files.map((file) => ({
                      cardId: file.name,
                      file: file.name,
                      success: true,
                    }))
                  )
                ),
            });
          }),
  }),
}));
const toast = {
  dismiss: mock(),
  error: mock(),
  loading: mock(),
  success: mock(),
  warning: mock(),
};
mock.module("@/components/ui/toast", () => ({ toast }));

const { enqueueFiles, runUploads, uploadsAtom } = await import("../uploads");

const files = (...names: string[]) =>
  names.map((name) => new File([name], `${name}.txt`));
const settle = () => Effect.sleep(5);

let registry: AtomRegistry.AtomRegistry;
let scope: Scope.Closeable;
const run = <A>(effect: Effect.Effect<A, never, AppServices>) =>
  effect.pipe(
    Effect.provideService(AtomRegistry.AtomRegistry, registry),
    Effect.provideService(StoreService, {} as never)
  );
const finish = Effect.fnUntraced(function* (index: number) {
  batches[index]?.finish();
  yield* settle();
});

beforeEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      batches.length = 0;
      crash = false;
      for (const said of Object.values(toast)) {
        said.mockClear();
      }
      registry = AtomRegistry.make();
      scope = Effect.runSync(Scope.make());
      yield* run(Scope.provide(runUploads, scope));
    })
  )
);

afterEach(() => Effect.runPromise(Scope.close(scope, Exit.void)));

describe("the upload queue", () => {
  it.live(
    "uploads files added mid-upload in the next batch, then reports once",
    () =>
      Effect.gen(function* () {
        yield* run(enqueueFiles(files("a", "b")));
        yield* settle();
        expect(registry.get(uploadsAtom).isUploading).toBe(true);
        yield* run(enqueueFiles(files("c")));
        yield* settle();
        expect(batches).toHaveLength(1);

        yield* finish(0);
        expect(batches.map((batch) => batch.files)).toEqual([
          ["a.txt", "b.txt"],
          ["c.txt"],
        ]);
        expect(toast.success).not.toHaveBeenCalled();

        yield* finish(1);
        expect(toast.loading).toHaveBeenCalledTimes(1);
        expect(toast.success).toHaveBeenCalledTimes(1);
        expect(toast.success.mock.calls[0]?.[0]).toBe("Uploaded 3 files");
        expect(registry.get(uploadsAtom).isUploading).toBe(false);
      })
  );

  it.live("counts the files going up against the cap", () =>
    Effect.gen(function* () {
      const full = Array.from({ length: MAX_FILES_PER_UPLOAD }, (_, index) =>
        String(index)
      );
      yield* run(enqueueFiles(files(...full)));
      yield* settle();
      yield* run(enqueueFiles(files("late")));
      yield* finish(0);

      expect(batches).toHaveLength(1);
      expect(toast.warning.mock.calls[0]?.[0]).toContain("skipped");
    })
  );

  it.live("a crash still ends the run, so the next drop starts again", () =>
    Effect.gen(function* () {
      crash = true;
      yield* run(enqueueFiles(files("a")));
      yield* settle();
      expect(toast.error).toHaveBeenCalledTimes(1);
      expect(registry.get(uploadsAtom).isUploading).toBe(false);

      crash = false;
      yield* run(enqueueFiles(files("b")));
      yield* settle();
      yield* finish(0);
      expect(toast.success).toHaveBeenCalledTimes(1);
    })
  );
});

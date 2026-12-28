import { afterEach, beforeEach, expect, mock } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import type { Page } from "@/__tests__/helpers/page";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}

const shared = [new File(["a"], "a.png", { type: "image/png" })];
const enqueueFiles = mock((_files: File[]) => undefined);
const takes: Array<{ id: string; keep: boolean }> = [];
const discarded: string[] = [];
const prompts: Array<{
  message: string;
  options: { action: { onClick: () => void }; onDismiss: () => void };
}> = [];
mock.module("@/lib/upload/uploads", () => ({
  enqueueFiles: (files: File[]) => Effect.sync(() => enqueueFiles(files)),
}));
mock.module("@/lib/share/sharedFiles", () => ({
  discardSharedFiles: (_storage: unknown, id: string) =>
    Effect.sync(() => {
      discarded.push(id);
    }),
  takeSharedFiles: (
    _storage: unknown,
    id: string,
    { keep = false }: { keep?: boolean } = {}
  ) =>
    Effect.sync(() => {
      takes.push({ id, keep });
      return shared;
    }),
}));
mock.module("@/components/ui/toast", () => ({
  toast: Object.assign(
    (message: string, options: (typeof prompts)[number]["options"]) =>
      prompts.push({ message, options }),
    { error: () => undefined }
  ),
}));

const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();
const { act, openPage } = await import("@/__tests__/helpers/page");
const { takeSharedFilesFor } = await import("@/lib/share/offerSharedFiles");

let root: Page | undefined;
let standalone = false;

const share = Effect.fnUntraced(function* (id: string | null) {
  yield* act(() => root?.close());
  root = openPage(document.createElement("div"), transport.client);
  yield* act(() =>
    Effect.gen(function* () {
      root?.run(takeSharedFilesFor(id));
      yield* transport.settle();
    })
  );
});

beforeEach(() => {
  enqueueFiles.mockClear();
  takes.length = 0;
  discarded.length = 0;
  prompts.length = 0;
  window.sessionStorage.clear();
  window.matchMedia = ((query: string) => ({
    matches: query === "(display-mode: standalone)" && standalone,
  })) as unknown as typeof window.matchMedia;
});

afterEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* act(() => root?.close());
      root = undefined;
    })
  )
);

it.live("the installed app uploads files from the share sheet at once", () =>
  Effect.gen(function* () {
    standalone = true;
    yield* share("share_a");
    expect(takes).toEqual([{ id: "share_a", keep: false }]);
    expect(enqueueFiles).toHaveBeenCalledWith(shared);
    expect(prompts).toHaveLength(0);
    yield* share(null);
    expect(takes).toHaveLength(1);
  })
);

it.live("a browser tab asks before saving files another page posted", () =>
  Effect.gen(function* () {
    standalone = false;
    yield* share("share_b");
    expect(enqueueFiles).not.toHaveBeenCalled();
    expect(prompts.map((prompt) => prompt.message)).toEqual([
      "Save the shared file to Teak?",
    ]);
    prompts[0]?.options.action.onClick();
    expect(enqueueFiles).toHaveBeenCalledWith(shared);
    expect(discarded).toEqual(["share_b"]);
    yield* share(null);
    expect(prompts).toHaveLength(1);
  })
);

it.live(
  "a reload while asking asks again, and dismissing discards the files",
  () =>
    Effect.gen(function* () {
      standalone = false;
      yield* share("share_c");
      expect(takes).toEqual([{ id: "share_c", keep: true }]);
      expect(discarded).toEqual([]);

      yield* share(null);
      expect(takes).toEqual([
        { id: "share_c", keep: true },
        { id: "share_c", keep: true },
      ]);
      expect(prompts).toHaveLength(2);

      prompts[1]?.options.onDismiss();
      expect(enqueueFiles).not.toHaveBeenCalled();
      expect(discarded).toEqual(["share_c"]);
      yield* share(null);
      expect(prompts).toHaveLength(2);
    })
);

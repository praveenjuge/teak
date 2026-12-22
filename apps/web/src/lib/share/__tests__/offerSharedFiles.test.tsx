import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { Effect } from "effect";
import type { Root } from "react-dom/client";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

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
  discardSharedFiles: (_storage: unknown, id: string) => {
    discarded.push(id);
    return Effect.void;
  },
  takeSharedFiles: (
    _storage: unknown,
    id: string,
    { keep = false }: { keep?: boolean } = {}
  ) => {
    takes.push({ id, keep });
    return Effect.succeed(shared);
  },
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
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { Running } = await import("@/__tests__/helpers/Running");
const { takeSharedFilesFor } = await import("@/lib/share/offerSharedFiles");

let root: Root | undefined;
let standalone = false;

const share = async (id: string | null) => {
  await act(() => root?.unmount());
  root = createRoot(document.createElement("div"));
  await act(async () => {
    root?.render(
      <transport.Provider>
        <Running effect={takeSharedFilesFor(id)} />
      </transport.Provider>
    );
    await transport.settle();
  });
};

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

afterEach(async () => {
  await act(() => root?.unmount());
  root = undefined;
});

test("the installed app uploads files from the share sheet at once", async () => {
  standalone = true;
  await share("share_a");
  expect(takes).toEqual([{ id: "share_a", keep: false }]);
  expect(enqueueFiles).toHaveBeenCalledWith(shared);
  expect(prompts).toHaveLength(0);
  await share(null);
  expect(takes).toHaveLength(1);
});

test("a browser tab asks before saving files another page posted", async () => {
  standalone = false;
  await share("share_b");
  expect(enqueueFiles).not.toHaveBeenCalled();
  expect(prompts.map((prompt) => prompt.message)).toEqual([
    "Save the shared file to Teak?",
  ]);
  prompts[0]?.options.action.onClick();
  expect(enqueueFiles).toHaveBeenCalledWith(shared);
  expect(discarded).toEqual(["share_b"]);
  await share(null);
  expect(prompts).toHaveLength(1);
});

test("a reload while asking asks again, and dismissing discards the files", async () => {
  standalone = false;
  await share("share_c");
  expect(takes).toEqual([{ id: "share_c", keep: true }]);
  expect(discarded).toEqual([]);

  await share(null);
  expect(takes).toEqual([
    { id: "share_c", keep: true },
    { id: "share_c", keep: true },
  ]);
  expect(prompts).toHaveLength(2);

  prompts[1]?.options.onDismiss();
  expect(enqueueFiles).not.toHaveBeenCalled();
  expect(discarded).toEqual(["share_c"]);
  await share(null);
  expect(prompts).toHaveLength(2);
});

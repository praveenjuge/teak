import { afterAll, afterEach, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { Root } from "react-dom/client";

GlobalRegistrator.register({ url: "http://localhost:3000/" });
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const { TestRouter } = await import("@/__tests__/helpers/router");
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();
// The upload itself needs storage; what's under test is which of the
// backend calls `useFileUpload` hands it set the screen reading again.
type Calls = Parameters<
  typeof import("../useFileUploadCore")["useFileUploadCore"]
>[0];
let calls: Calls | undefined;
const realCore = await import("../useFileUploadCore");
mock.module("../useFileUploadCore", () => ({
  ...realCore,
  useFileUploadCore: (next: Calls) => {
    calls = next;
    return {};
  },
}));

const { api } = await import("@teak/convex");
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { useQuery } = await import("@/lib/queryHooks");
const { useFileUpload } = await import("../useFileUpload");

let root: Root | undefined;

afterEach(async () => {
  await act(() => root?.unmount());
  root = undefined;
  transport.reset();
});
afterAll(async () => {
  await GlobalRegistrator.unregister();
});

function Library() {
  useQuery(api.folders.listFolders, {});
  useFileUpload();
  return null;
}

const folderReads = () =>
  transport.requests.filter(({ path }) => path === "folders:listFolders")
    .length;

test("an upload's part bookkeeping reads nothing again; the card it ends in does", async () => {
  transport.seed("folders:listFolders", []);
  transport.onCall(async () => null);
  root = createRoot(document.createElement("div"));
  await act(() =>
    root?.render(
      <TestRouter>
        <transport.Provider>
          <Library />
        </transport.Provider>
      </TestRouter>
    )
  );
  await act(transport.settle);
  const reads = folderReads();

  await act(async () => {
    await calls?.prepareMultipartUpload?.({} as never);
    await calls?.recordMultipartPart?.({} as never);
    await calls?.completeMultipartUpload?.({} as never);
    await transport.settle();
  });
  expect(transport.calls.map(({ path }) => path)).toEqual([
    "fileUploads:prepareMultipartUpload",
    "fileUploads:recordMultipartPart",
    "fileUploads:completeMultipartUpload",
  ]);
  expect(folderReads()).toBe(reads);

  await act(async () => {
    await calls?.finalizeUploadedCard({ key: "upload_1" } as never);
    await transport.settle();
  });
  expect(transport.calls.at(-1)).toMatchObject({
    path: "cards:finalizeUploadedCard",
    args: { source: "web" },
  });
  expect(folderReads()).toBeGreaterThan(reads);
});

import { afterAll, afterEach, expect, jest, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { Root } from "react-dom/client";

GlobalRegistrator.register({ url: "http://localhost:3000/" });
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { useSearchSuggestionSources } = await import(
  "../useSearchSuggestionSources"
);

let root: Root | undefined;

afterEach(async () => {
  jest.useRealTimers();
  await act(() => root?.unmount());
  root = undefined;
  transport.reset();
});
afterAll(async () => {
  await GlobalRegistrator.unregister();
});

function Search() {
  useSearchSuggestionSources(true);
  return null;
}

const summaryRequests = () =>
  transport.calls.filter(({ path }) => path === "requestTagSummary");

test("someone without a tag summary asks for one, again later if it fails, three times at most", async () => {
  transport.seed("getTagSummary", { summary: null });
  transport.seed("listFolders", { items: [] });
  transport.seed("cards:listTopSites", []);
  transport.onCall(() => Promise.reject(new Error("Server Error")));
  jest.useFakeTimers();

  root = createRoot(document.createElement("div"));
  await act(() =>
    root?.render(
      <transport.Provider>
        <Search />
      </transport.Provider>
    )
  );
  await act(transport.settle);
  expect(summaryRequests()).toHaveLength(1);

  for (const expected of [2, 3, 3]) {
    await act(async () => {
      jest.advanceTimersByTime(30_000);
      await transport.settle();
    });
    expect(summaryRequests()).toHaveLength(expected);
  }
});

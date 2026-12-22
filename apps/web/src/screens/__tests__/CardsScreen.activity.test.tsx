import { afterAll, afterEach, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { Root } from "react-dom/client";

GlobalRegistrator.register({ url: "http://localhost:3000/" });
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const { TestRouter } = await import("@/__tests__/helpers/router");
const { act, Activity } = await import("react");
const { createRoot } = await import("react-dom/client");
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const { CardsScreen } = await import("../CardsScreen");
const { libraryUrlProps } = await import("./helpers/libraryUrl");
const { runComposer } = await import("../../components/forms/composerState");
const { Running } = await import("@/__tests__/helpers/Running");
const { parseSearchUrlState } = await import("../../lib/searchUrlState");
type SearchUrlState = import("../../lib/searchUrlState").SearchUrlState;

let root: Root | undefined;

afterEach(async () => {
  await act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});
afterAll(async () => {
  await GlobalRegistrator.unregister();
});

// A page can stay mounted in a hidden <Activity>. Opening a tag
// from Tags reveals the library again with the tag's URL; the library must
// show that URL, not write back the search it showed before it was hidden.
test("a library revealed on a new URL never writes its old search back", async () => {
  const transport = await createAppTransport();
  transport.seed("getVaultSetup", { status: "ready", startedAt: null });
  transport.seed("listFolders", { items: [] });
  transport.seed("getMe", {
    data: { id: "user_a", email: "a@example.com", canCreateCard: true },
  });
  const writes: SearchUrlState[] = [];
  const library = (mode: "hidden" | "visible", query: string) => (
    <transport.Provider>
      <Running effect={runComposer}>
        <Activity mode={mode}>
          <CardsScreen
            {...libraryUrlProps()}
            onCloseCard={() => undefined}
            onOpenCard={() => undefined}
            onSearchUrlStateChange={(update) =>
              writes.push(
                update(parseSearchUrlState(new URLSearchParams(query)))
              )
            }
            readSearchUrlState={() =>
              parseSearchUrlState(new URLSearchParams(query))
            }
            searchUrlState={parseSearchUrlState(new URLSearchParams(query))}
            selectedCardId={null}
            view="all"
          />
        </Activity>
      </Running>
    </transport.Provider>
  );

  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(() =>
    root?.render(<TestRouter>{library("visible", "q=poster")}</TestRouter>)
  );
  await act(() =>
    root?.render(<TestRouter>{library("hidden", "q=poster")}</TestRouter>)
  );
  writes.length = 0;

  await act(() =>
    root?.render(<TestRouter>{library("visible", "tag=design")}</TestRouter>)
  );

  expect(writes.filter((state) => state.q === "poster")).toEqual([]);
  const input = container.querySelector<HTMLInputElement>('input[name="q"]');
  expect(input?.value).toBe("");
  expect(
    container.querySelector('[aria-label="Remove tag filter design"]')
  ).not.toBeNull();
});

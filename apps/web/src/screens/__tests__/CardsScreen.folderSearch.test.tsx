import { afterAll, afterEach, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { Root } from "react-dom/client";

GlobalRegistrator.register({ url: "http://localhost:3000/" });
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const { TestRouter } = await import("@/__tests__/helpers/router");
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const { CardsScreen } = await import("../CardsScreen");
const { libraryUrlProps } = await import("./helpers/libraryUrl");
const { ComposerProvider } = await import(
  "../../components/forms/ComposerProvider"
);

let root: Root | undefined;

afterEach(async () => {
  await act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});
afterAll(async () => {
  await GlobalRegistrator.unregister();
});

test("a folder's search box never offers to search everything, even while the folder loads", async () => {
  const transport = await createAppTransport();
  transport.seed("card/vaultSetup:getVaultSetup", null);
  transport.seed("folders:listFolders", []);
  transport.seed("auth:getCardCreationStatus", { canCreateCard: true });

  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(() =>
    root?.render(
      <TestRouter>
        <transport.Provider>
          <ComposerProvider>
            <CardsScreen
              {...libraryUrlProps()}
              folderId="folder-1"
              onCloseCard={() => undefined}
              onOpenCard={() => undefined}
              selectedCardId={null}
              view="all"
            />
          </ComposerProvider>
        </transport.Provider>
      </TestRouter>
    )
  );
  const search = () =>
    container.querySelector<HTMLInputElement>("input[data-library-search]");

  expect(search()?.placeholder).toBe("Search this folder");
  expect(search()?.getAttribute("aria-label")).toBe("Search this folder");

  await act(() =>
    transport.reply("folders:getFolder", {
      _id: "folder-1",
      activeCardCount: 2,
      createdAt: 0,
      kind: "manual",
      name: "Reading",
      updatedAt: 0,
    })
  );

  expect(search()?.placeholder).toBe("Search Reading");
});

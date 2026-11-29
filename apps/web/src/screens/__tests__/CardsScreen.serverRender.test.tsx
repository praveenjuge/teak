import { afterAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register({ url: "http://localhost:3000/archive" });

const { TestRouter, testRouter } = await import("@/__tests__/helpers/router");
const { renderToString } = await import("react-dom/server");
const { ConvexProvider } = await import("convex/react");
const { ConvexQueryCacheProvider } = await import(
  "convex-helpers/react/cache/provider"
);
const { createConvexTransport } = await import(
  "../../components/settings/__tests__/helpers/convexTransport"
);
const { QuerySeedsProvider } = await import("../../lib/convexQueryHooks");
const { firstPageArgs, LIBRARY_PAGE_SIZE } = await import(
  "../../lib/firstLoadQueries"
);
const { CardsScreen } = await import("../CardsScreen");
const { libraryUrlProps } = await import("./helpers/libraryUrl");
const { ComposerProvider } = await import(
  "../../components/forms/ComposerProvider"
);

afterAll(async () => {
  await GlobalRegistrator.unregister();
});

// The server never knows Convex's auth state, so what it renders must come
// from the page's seeds alone, as the browser hydrates it.
test("server-renders an empty Archive's seeded page as empty, not loading", () => {
  const transport = createConvexTransport();
  const seeds = [
    { name: "card/vaultSetup:getVaultSetup", args: {}, value: null },
    { name: "folders:listFolders", args: {}, value: [] },
    {
      name: "cards:searchCardsPaginated",
      args: firstPageArgs({ showArchivedOnly: true }, LIBRARY_PAGE_SIZE),
      value: { continueCursor: "end", isDone: true, page: [] },
    },
  ];
  const rendered = renderToString(
    <TestRouter router={testRouter("/archive")}>
      <ConvexProvider client={transport.client}>
        <QuerySeedsProvider seeds={seeds as never}>
          <ConvexQueryCacheProvider>
            <ComposerProvider>
              <CardsScreen
                {...libraryUrlProps()}
                onCloseCard={() => undefined}
                onOpenCard={() => undefined}
                selectedCardId={null}
                view="archive"
              />
            </ComposerProvider>
          </ConvexQueryCacheProvider>
        </QuerySeedsProvider>
      </ConvexProvider>
    </TestRouter>
  );
  expect(rendered).toContain("Nothing archived.");
  expect(rendered).not.toContain('role="status"');
});

import { afterAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register({ url: "http://localhost:3000/archive" });

const { TestRouter, testRouter } = await import("@/__tests__/helpers/router");
const { renderToString } = await import("react-dom/server");
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const { firstLoadQueries, readsPages } = await import("@/lib/firstLoadQueries");
const { cardQueries } = await import("@/lib/queries/cards");
const { folderQueries } = await import("@/lib/queries/folders");
const { CardsScreen } = await import("../CardsScreen");
const { libraryUrlProps } = await import("./helpers/libraryUrl");
const { ComposerProvider } = await import(
  "../../components/forms/ComposerProvider"
);

afterAll(async () => {
  await GlobalRegistrator.unregister();
});

// The server never reads the app API itself, so what it renders must come
// from the page's seeds alone, as the browser hydrates it.
async function renderArchive(
  items: {
    id: string;
    type: string;
    content: string;
    createdAt: number;
    updatedAt: number;
    isArchived: boolean;
    tags: string[];
    aiTags: string[];
  }[]
) {
  const transport = await createAppTransport();
  const { client } = transport;
  client.setQueryData(cardQueries.vaultSetup().queryKey, {
    status: "ready",
    startedAt: null,
  });
  client.setQueryData(folderQueries.list().queryKey, []);
  // The Archive's first page, under the key the page loader prefetches.
  const archive = firstLoadQueries(new URL("https://app.example/archive")).find(
    readsPages
  );
  client.setQueryData(archive?.queryKey ?? [], {
    pageParams: [archive?.initialPageParam],
    pages: [{ items, pageInfo: { hasMore: false, nextCursor: null } }],
  });
  return renderToString(
    <TestRouter router={testRouter("/archive")}>
      <transport.Provider>
        <ComposerProvider>
          <CardsScreen
            {...libraryUrlProps()}
            onCloseCard={() => undefined}
            onOpenCard={() => undefined}
            selectedCardId={null}
            view="archive"
          />
        </ComposerProvider>
      </transport.Provider>
    </TestRouter>
  );
}

test("server-renders an empty Archive's seeded page as empty, not loading", async () => {
  const rendered = await renderArchive([]);
  expect(rendered).toContain("Nothing archived.");
  expect(rendered).not.toContain('role="status"');
});
test("the seeded archive has one addressable tile per card before hydration", async () => {
  const html = await renderArchive([
    {
      id: "example",
      type: "text",
      content: "Archive note",
      createdAt: 1,
      updatedAt: 2,
      isArchived: true,
      tags: [],
      aiTags: [],
    },
  ]);
  expect(html.match(/data-card-id="example"/g)).toHaveLength(1);
});

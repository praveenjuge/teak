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
const { runComposer } = await import("../../components/forms/composerState");
const { Running } = await import("@/__tests__/helpers/Running");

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
    thumbnailUrl?: string;
  }[]
) {
  const transport = await createAppTransport();
  const { client } = transport;
  client.setQueryData(cardQueries.vaultSetup().queryKey, {
    status: "ready",
    startedAt: null,
  });
  client.setQueryData(folderQueries.list().queryKey, []);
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
        <Running effect={runComposer}>
          <CardsScreen
            {...libraryUrlProps()}
            onCloseCard={() => undefined}
            onOpenCard={() => undefined}
            selectedCardId={null}
            view="archive"
          />
        </Running>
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

test("pictures after a run of notes load first in the server HTML", async () => {
  const card = (index: number, type: string) => ({
    id: `${type}-${String(index)}`,
    type,
    content: `${type} ${String(index)}`,
    createdAt: 100 - index,
    updatedAt: 100 - index,
    isArchived: true,
    tags: [],
    aiTags: [],
    ...(type === "image"
      ? { thumbnailUrl: `https://files.example/${String(index)}.webp` }
      : {}),
  });
  const html = await renderArchive([
    ...Array.from({ length: 10 }, (_, index) => card(index, "text")),
    ...Array.from({ length: 3 }, (_, index) => card(10 + index, "image")),
  ]);
  const pictures = html.match(/<img[^>]*files\.example[^>]*>/g) ?? [];
  expect(pictures).toHaveLength(3);
  for (const picture of pictures) {
    expect(picture).toContain('loading="eager"');
    expect(picture).toMatch(/fetchpriority="high"/i);
  }
});

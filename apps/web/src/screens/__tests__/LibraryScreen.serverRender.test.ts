import { afterAll, expect } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";

GlobalRegistrator.register({ url: "http://localhost:3000/archive" });

const { renderHtml } = await import("@/__tests__/helpers/page");
const { createLibrary } = await import("./helpers/library");
const { firstLoadQueries, readsPages } = await import("@/lib/firstLoadQueries");
const { cardQueries } = await import("@/lib/queries/cards");
const { folderQueries } = await import("@/lib/queries/folders");

afterAll(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* Effect.promise(() => GlobalRegistrator.unregister());
    })
  )
);

// The server never reads the app API itself, so what it renders must come
// from the page's seeds alone, as the browser hydrates it.
const renderArchive = Effect.fnUntraced(function* (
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
  const { library, transport } = yield* Effect.promise(() =>
    createLibrary("/archive")
  );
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
  return renderHtml(library("archive"), transport.client);
});

it.live(
  "server-renders an empty Archive's seeded page as empty, not loading",
  () =>
    Effect.gen(function* () {
      const rendered = yield* renderArchive([]);
      expect(rendered).toContain("Nothing archived.");
      expect(rendered).not.toContain('role="status"');
    })
);
it.live(
  "the seeded archive has one addressable tile per card before hydration",
  () =>
    Effect.gen(function* () {
      const html = yield* renderArchive([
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
    })
);

it.live("pictures after a run of notes load first in the server HTML", () =>
  Effect.gen(function* () {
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
    const html = yield* renderArchive([
      ...Array.from({ length: 10 }, (_, index) => card(index, "text")),
      ...Array.from({ length: 3 }, (_, index) => card(10 + index, "image")),
    ]);
    const pictures = html.match(/<img[^>]*files\.example[^>]*>/g) ?? [];
    expect(pictures).toHaveLength(3);
    for (const picture of pictures) {
      expect(picture).toContain('loading="eager"');
      expect(picture).toMatch(/fetchpriority="high"/i);
    }
  })
);

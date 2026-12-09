import { expect, mock, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { ClientCard } from "@/lib/cardTypes";

const realFolders = await import("../../../hooks/useFolders");
mock.module("../../../hooks/useFolders", () => ({
  ...realFolders,
  useFolders: () => [],
}));

const { CardMetadataPanel } = await import("../CardMetadataPanel");

const textCard = (extra: Partial<ClientCard> = {}) =>
  ({
    aiTags: [],
    id: "card_1",
    content: "A line worth keeping",
    createdAt: 0,
    tags: [],
    type: "text",
    updatedAt: 0,
    ...extra,
  }) as unknown as ClientCard;

const render = (card: ClientCard) =>
  renderToStaticMarkup(
    <CardMetadataPanel
      card={card}
      getCurrentValue={(field) => card[field as keyof ClientCard] as never}
      onCommit={() => undefined}
      onNotesChange={() => undefined}
      tags={{
        addTag: () => undefined,
        removeAiTag: () => undefined,
        removeTag: () => undefined,
        setInput: () => undefined,
        input: "",
      }}
    />
  );

test("a text card saved from a page links to it from a From row", () => {
  const markup = render(
    textCard({
      sourceTitle: "An essay on keeping things",
      sourceUrl: "https://www.example.com/essay",
    })
  );
  expect(markup).toContain(">From<");
  expect(markup).toContain('href="https://www.example.com/essay"');
  expect(markup).toContain(">example.com</a>");
  expect(markup).toContain("An essay on keeping things");
});

test("a card without a source, or with an unsafe one, has no From row", () => {
  expect(render(textCard())).not.toContain(">From<");
  expect(render(textCard({ sourceUrl: "javascript:alert(1)" }))).not.toContain(
    ">From<"
  );
});

test("Teak's suggested tags follow the card's own tags in one Tags row", () => {
  const markup = render(
    textCard({ aiTags: ["design", "palettes"], tags: ["design"] })
  );
  const ownTag = markup.indexOf('aria-label="Remove tag design"');
  const suggested = markup.indexOf('aria-label="Remove Teak tag palettes"');
  const input = markup.indexOf('aria-label="Add a tag"');
  expect(ownTag).toBeGreaterThan(-1);
  expect(suggested).toBeGreaterThan(ownTag);
  expect(input).toBeGreaterThan(suggested);
  expect(markup).not.toContain('aria-label="Remove Teak tag design"');
  expect(markup.toLowerCase()).not.toContain("suggested tag");
});

import { afterEach, expect, mock } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import * as Component from "effect/ui/Component";
import type { Page } from "@/__tests__/helpers/page";
import type { CardHighlight } from "@/lib/cardHighlights";
import type { ClientCard } from "@/lib/cardTypes";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}

const { act, openPage, draw } = await import("@/__tests__/helpers/page");
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();
const { CardPanel } = await import("../CardPanel");
const { highlightsWith } = await import("../../card-previews/__tests__/views");
const remove = mock((_highlight: CardHighlight) => Effect.void);
const Panel = CardPanel.pipe(Component.provide(highlightsWith({ remove })));

let root: Page | undefined;

afterEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* act(() => root?.close());
      root = undefined;
      transport.reset();
      document.body.replaceChildren();
      localStorage.clear();
    })
  )
);

const cardOf = (extra: Partial<ClientCard> = {}) =>
  ({
    aiTags: [],
    content: "A line worth keeping",
    createdAt: 0,
    id: "card_1",
    tags: [],
    type: "text",
    updatedAt: 0,
    ...extra,
  }) as unknown as ClientCard;

const show = Effect.fnUntraced(function* (
  card: ClientCard,
  extra: Partial<Component.Props<typeof CardPanel>> = {},
  onEmit?: (event: Component.Events<typeof CardPanel>) => void
) {
  if (!root) {
    root = openPage(
      document.body.appendChild(document.createElement("div")),
      transport.client
    );
  }
  yield* act(() =>
    Effect.gen(function* () {
      root?.show(
        draw(
          Panel,
          {
            canPickType: true,
            backlinks: null,
            canEditLink: false,
            canJump: true,
            card,
            highlights: [],
            image: null,
            notes: "",
            summary: null,
            ...extra,
          },
          onEmit
        )
      );
      yield* transport.settle();
    })
  );
});
const labelled = <E extends HTMLElement>(name: string) =>
  document.querySelector<E>(`[aria-label="${name}"]`);
const rowOf = (label: string) =>
  [...document.querySelectorAll("dt")].find(
    (term) => term.textContent === label
  )?.parentElement;

it.live("a card without a source, or with an unsafe one, has no From row", () =>
  Effect.gen(function* () {
    yield* show(cardOf());
    expect(rowOf("From")).toBeUndefined();
    yield* show(cardOf({ sourceUrl: "javascript:alert(1)" }));
    expect(rowOf("From")).toBeUndefined();
  })
);

it.live("a link's author and date show without asking for more details", () =>
  Effect.gen(function* () {
    yield* show(
      cardOf({
        linkAuthor: "Ada Lovelace",
        linkPreviewStatus: "success",
        linkPublishedAt: "2026-10-07",
        linkPublisher: "Example",
        type: "link",
        url: "https://example.com/notes",
      })
    );
    expect(rowOf("Author")?.textContent).toContain("Ada Lovelace");
    expect(rowOf("Published")?.textContent).toContain("Oct 7, 2026");
    // The address says it already.
    expect(rowOf("Publisher")).toBeUndefined();
  })
);

it.live("only a note that already has notes shows them", () =>
  Effect.gen(function* () {
    yield* show(cardOf());
    expect(labelled("Notes")).toBeNull();
    yield* show(cardOf({ notes: "From the API" }), { notes: "From the API" });
    expect(document.querySelector("textarea")?.value).toBe("From the API");
    yield* show(cardOf({ type: "link" }));
    expect(document.querySelector("textarea")?.value).toBe("");
  })
);

it.live("every detail shows at once", () =>
  Effect.gen(function* () {
    yield* show(
      cardOf({
        fileName: "plan.pdf",
        fileSize: 2048,
        mimeType: "application/pdf",
        type: "document",
      })
    );
    expect(rowOf("File name")?.textContent).toContain("plan.pdf");
    expect(rowOf("File size")).toBeDefined();
    expect(rowOf("File type")?.textContent).toContain("application/pdf");
    expect(document.querySelector("[aria-expanded]")).toBeNull();
  })
);

it.live("a picture's colors are a row of its details", () =>
  Effect.gen(function* () {
    yield* show(
      cardOf({
        colors: [{ hex: "#E05A4F" }, { hex: "#e05a4f" }, { hex: "#224466" }],
        type: "image",
      } as Partial<ClientCard>)
    );
    expect(rowOf("Colors")?.querySelectorAll("button")).toHaveLength(2);
    yield* show(
      cardOf({
        colors: [{ hex: "#224466" }],
        type: "palette",
      } as Partial<ClientCard>)
    );
    expect(rowOf("Colors")).toBeUndefined();
  })
);

it.live("a card's folders are a row of its details, which changes them", () =>
  Effect.gen(function* () {
    transport.seed("listFolders", {
      items: [
        { color: "amber", id: "a", name: "Recipes" },
        { color: null, id: "b", name: "Work" },
        { color: null, id: "c", name: "Elsewhere" },
      ],
    });
    const events: string[] = [];
    yield* show(cardOf({ folderIds: ["a", "b"] }), {}, (event) =>
      events.push(event._tag)
    );
    const change = rowOf("Folders")?.querySelector("button");
    expect(change?.textContent).toBe("Recipes +1");
    expect(change?.getAttribute("aria-label")).toBe(
      "In Recipes, Work. Change folders"
    );
    yield* act(() => change?.click());
    expect(events).toEqual(["ClickedFolders"]);
    yield* show(cardOf());
    expect(rowOf("Folders")).toBeUndefined();
  })
);

it.live(
  "a refreshed archive replaces its focused failure explanation with the new status",
  () =>
    Effect.gen(function* () {
      const link = (stage: { error?: string; status: string }) =>
        cardOf({
          processingStatus: { archive: stage },
          type: "link",
        } as Partial<ClientCard>);
      yield* show(link({ error: "page_gone", status: "failed" }));
      const reason = labelled("The page no longer exists");
      yield* act(() => reason?.focus());
      expect(reason?.hasAttribute("data-popup-open")).toBe(true);
      yield* show(link({ status: "in_progress" }));
      expect(labelled("The page no longer exists")).toBeNull();
      expect(document.querySelector('[role="tooltip"]')).toBeNull();
      expect(rowOf("Archived copy")?.querySelector("dd")?.textContent).toBe(
        "Saving a copy…"
      );
    })
);

const highlights = [
  { anchored: true, end: 5, id: "a", note: "Note", quote: "First", start: 0 },
  { anchored: false, end: null, id: "b", quote: "Second", start: null },
] as CardHighlight[];

it.live(
  "Escape restores the first highlight trigger and the second menu removes only its own quote",
  () =>
    Effect.gen(function* () {
      const onEmit = mock((_event: CardPanelEvent) => undefined);
      yield* show(cardOf({ type: "link" }), { highlights }, onEmit);
      const [first, second] = document.querySelectorAll<HTMLButtonElement>(
        '[aria-label="Highlight actions"]'
      );
      yield* act(() => first?.click());
      expect(first?.getAttribute("aria-expanded")).toBe("true");
      yield* act(() => {
        document.querySelector('[role="menuitem"]')?.dispatchEvent(
          new KeyboardEvent("keydown", {
            bubbles: true,
            cancelable: true,
            key: "Escape",
          })
        );
      });
      expect(first?.getAttribute("aria-expanded")).toBe("false");
      expect(document.activeElement === first).toBe(true);
      expect(onEmit).not.toHaveBeenCalled();
      yield* act(() => second?.click());
      expect(second?.getAttribute("aria-expanded")).toBe("true");
      yield* act(() =>
        document.querySelector<HTMLElement>('[role="menuitem"]')?.click()
      );
      expect(remove.mock.calls.map(([{ id }]) => id)).toEqual(["b"]);
      expect(onEmit).not.toHaveBeenCalled();
    })
);

it.live(
  "in Trash only anchored quotes can be opened and none can be removed",
  () =>
    Effect.gen(function* () {
      const onEmit = mock((_event: CardPanelEvent) => undefined);
      yield* show(
        cardOf({ isDeleted: true, type: "link" }),
        { highlights },
        onEmit
      );
      const list = labelled("Highlights · 2");
      expect(list?.textContent).toContain("Waiting for the article…");
      expect(list?.querySelectorAll("button")).toHaveLength(1);
      yield* act(() => list?.querySelector("button")?.click());
      expect(onEmit.mock.calls).toEqual([[{ _tag: "Jumped", id: "a" }]]);
    })
);

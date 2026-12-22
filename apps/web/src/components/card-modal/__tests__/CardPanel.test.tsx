import { afterEach, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { Effect } from "effect";
import * as Component from "effect/ui/Component";
import type { Root } from "react-dom/client";
import type { CardHighlight } from "@/lib/cardHighlights";
import type { ClientCard } from "@/lib/cardTypes";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();
const { EffectView } = await import("@/__tests__/helpers/EffectView");
const { CardPanel } = await import("../CardPanel");
const { highlightsWith } = await import("../../card-previews/__tests__/views");
const remove = mock((_highlight: CardHighlight) => Effect.void);
const Panel = CardPanel.pipe(Component.provide(highlightsWith({ remove })));

let root: Root | undefined;

afterEach(async () => {
  await act(() => root?.unmount());
  root = undefined;
  transport.reset();
  document.body.replaceChildren();
  localStorage.clear();
});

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

const show = async (
  card: ClientCard,
  extra: Partial<typeof CardPanel.Props.Type> = {},
  onEmit?: (event: typeof CardPanel.Events.Type) => void
) => {
  if (!root) {
    root = createRoot(document.body.appendChild(document.createElement("div")));
  }
  await act(async () => {
    root?.render(
      <transport.Provider>
        <EffectView
          component={Panel}
          onEmit={onEmit}
          props={{
            addedInHeader: false,
            backlinks: null,
            canEditLink: false,
            canJump: true,
            card,
            highlights: [],
            image: null,
            notes: "",
            summary: null,
            ...extra,
          }}
        />
      </transport.Provider>
    );
    await transport.settle();
  });
};
const labelled = <E extends HTMLElement>(name: string) =>
  document.querySelector<E>(`[aria-label="${name}"]`);
const rowOf = (label: string) =>
  [...document.querySelectorAll("dt")].find(
    (term) => term.textContent === label
  )?.parentElement;

test("a text card saved from a page links to it from a From row", async () => {
  await show(
    cardOf({
      sourceTitle: "An essay on keeping things",
      sourceUrl: "https://www.example.com/essay",
    })
  );
  const link = rowOf("From")?.querySelector("a");
  expect(link?.getAttribute("href")).toBe("https://www.example.com/essay");
  expect(link?.textContent).toBe("example.com");
  expect(link?.title).toContain("An essay on keeping things");
});

test("a card without a source, or with an unsafe one, has no From row", async () => {
  await show(cardOf());
  expect(rowOf("From")).toBeUndefined();
  await show(cardOf({ sourceUrl: "javascript:alert(1)" }));
  expect(rowOf("From")).toBeUndefined();
});

test("only a note that already has notes shows them", async () => {
  await show(cardOf());
  expect(labelled("Notes")).toBeNull();
  await show(cardOf({ notes: "From the API" }), { notes: "From the API" });
  expect(document.querySelector("textarea")?.value).toBe("From the API");
  await show(cardOf({ type: "link" }));
  expect(document.querySelector("textarea")?.value).toBe("");
});

test("the details stay open for the next card", async () => {
  const card = cardOf({ fileName: "plan.pdf", type: "document" });
  await show(card);
  expect(rowOf("File name")).toBeUndefined();
  await act(() =>
    document.querySelector<HTMLElement>("[aria-expanded='false']")?.click()
  );
  expect(rowOf("File name")?.textContent).toContain("plan.pdf");
  await act(() => root?.unmount());
  root = undefined;
  await show(card);
  expect(rowOf("File name")).toBeDefined();
});

test("a refreshed archive replaces its focused failure explanation with the new status", async () => {
  const link = (stage: { error?: string; status: string }) =>
    cardOf({
      processingStatus: { archive: stage },
      type: "link",
    } as Partial<ClientCard>);
  await show(link({ error: "page_gone", status: "failed" }));
  const reason = labelled("The page no longer exists");
  await act(() => reason?.focus());
  expect(reason?.hasAttribute("data-popup-open")).toBe(true);
  await show(link({ status: "in_progress" }));
  expect(labelled("The page no longer exists")).toBeNull();
  expect(document.querySelector('[role="tooltip"]')).toBeNull();
  expect(rowOf("Archived copy")?.querySelector("dd")?.textContent).toBe(
    "Saving a copy…"
  );
});

const highlights = [
  { anchored: true, end: 5, id: "a", note: "Note", quote: "First", start: 0 },
  { anchored: false, end: null, id: "b", quote: "Second", start: null },
] as CardHighlight[];

test("Escape restores the first highlight trigger and the second menu removes only its own quote", async () => {
  const onEmit = mock((_event: CardPanelEvent) => undefined);
  await show(cardOf({ type: "link" }), { highlights }, onEmit);
  const [first, second] = document.querySelectorAll<HTMLButtonElement>(
    '[aria-label="Highlight actions"]'
  );
  await act(() => first?.click());
  expect(first?.getAttribute("aria-expanded")).toBe("true");
  await act(() => {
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
  await act(() => second?.click());
  expect(second?.getAttribute("aria-expanded")).toBe("true");
  await act(() =>
    document.querySelector<HTMLElement>('[role="menuitem"]')?.click()
  );
  expect(remove.mock.calls.map(([{ id }]) => id)).toEqual(["b"]);
  expect(onEmit).not.toHaveBeenCalled();
});

test("in Trash only anchored quotes can be opened and none can be removed", async () => {
  const onEmit = mock((_event: CardPanelEvent) => undefined);
  await show(cardOf({ isDeleted: true, type: "link" }), { highlights }, onEmit);
  const list = labelled("Highlights · 2");
  expect(list?.textContent).toContain("Waiting for the article…");
  expect(list?.querySelectorAll("button")).toHaveLength(1);
  await act(() => list?.querySelector("button")?.click());
  expect(onEmit.mock.calls).toEqual([[{ _tag: "Jumped", id: "a" }]]);
});

import { afterAll, afterEach, expect } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import type { Page } from "@/__tests__/helpers/page";

GlobalRegistrator.register({ url: "http://localhost:3000/" });

const { act } = await import("@/__tests__/helpers/page");
const { createLibrary } = await import("./helpers/library");
const { open, transport } = await createLibrary();

let root: Page | undefined;

afterEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* act(() => root?.close());
      root = undefined;
      document.body.innerHTML = "";
    })
  )
);
afterAll(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* Effect.promise(() => GlobalRegistrator.unregister());
    })
  )
);

it.live("goes from loading to the cards without showing an empty library", () =>
  Effect.gen(function* () {
    transport.seed("getVaultSetup", { status: "ready", startedAt: null });
    transport.seed("listFolders", { items: [] });
    transport.seed("getMe", {
      data: { id: "user_a", email: "a@example.com", canCreateCard: true },
    });

    const composersMounted: Element[] = [];
    const container = document.createElement("div");
    document.body.append(container);
    new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        for (const node of mutation.addedNodes) {
          if (node instanceof Element) {
            composersMounted.push(
              ...(node.matches("[data-new-note-composer]") ? [node] : []),
              ...node.querySelectorAll("[data-new-note-composer]")
            );
          }
        }
      }
    }).observe(container, { childList: true, subtree: true });

    yield* act(() => {
      root = open(container);
    });

    yield* act(() =>
      transport.reply("listLibraryCards", {
        items: [
          {
            aiTags: [],
            content: "Less, but better.",
            createdAt: 1,
            id: "card_1",
            isFavorited: false,
            tags: [],
            type: "quote",
            updatedAt: 1,
          },
        ],
        pageInfo: { hasMore: false, nextCursor: null },
      })
    );

    expect(container.querySelector('[data-card-id="card_1"]')).not.toBeNull();
    expect(new Set(composersMounted).size).toBe(1);
  })
);

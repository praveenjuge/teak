import { afterAll, describe, expect, spyOn, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { Effect } from "effect";

GlobalRegistrator.register({ url: "http://localhost:3000/" });

const AtomRegistry = await import("effect/reactivity/AtomRegistry");
const { appTestRouter } = await import("./helpers/router");
const { makeLibraryAddress } = await import("@/lib/libraryPage/address");
const { routerAtom } = await import("@/lib/routerAtom");

let address: ReturnType<typeof makeLibraryAddress>;
let registry: ReturnType<typeof AtomRegistry.make>;
let router: ReturnType<typeof appTestRouter>;

const input = () => registry.get(address.inputAtom);

afterAll(async () => {
  await GlobalRegistrator.unregister();
});

const render = async (search: string) => {
  window.history.replaceState(null, "", search ? `/?${search}` : "/");
  router = appTestRouter({ browser: true });
  await router.load();
  registry = AtomRegistry.make();
  registry.set(routerAtom, router);
  address = makeLibraryAddress(registry, { view: "all" });
  registry.mount(address.inputAtom);
  registry.mount(address.focusComposerAtom);
};

// The router writes the browser's history a microtask later; tests read it
// straight after.
const url = () => {
  router.history.flush();
  return `${window.location.pathname}${window.location.search}`;
};
const entries = () => {
  router.history.flush();
  return window.history.length;
};
const back = async () => {
  router.history.flush();
  window.history.back();
  await new Promise((resolve) => setTimeout(resolve, 0));
  return `${window.location.pathname}${window.location.search}`;
};

describe("library URL", () => {
  test("hands the search and open card in the URL to the library", async () => {
    await render(
      "q=blue%20buttons&sort=oldest&type=link%2Cimage&tag=UI&card=card_1"
    );
    expect(input().url).toEqual({
      q: "blue buttons",
      sort: "oldest",
      tag: "ui",
      types: ["link", "image"],
    });
    expect(input().selectedCardId).toBe("card_1");
  });

  test("an unknown sort in a pasted link falls back to newest", async () => {
    await render("sort=random&seed=4");
    expect(input().url).toEqual({
      q: "",
      sort: "newest",
      tag: "",
      types: [],
    });
  });

  test("hands a shuffle and its seed to the library", async () => {
    await render("sort=shuffle&seed=42");
    expect(input().url).toEqual({
      q: "",
      seed: 42,
      sort: "shuffle",
      tag: "",
      types: [],
    });
  });

  test("typing replaces the history entry and keeps the open card", async () => {
    await render("card=card_1");
    const before = entries();
    address.writeUrl(() => ({
      q: "design",
      sort: "newest",
      types: [],
    }));
    expect(url()).toBe("/?card=card_1&q=design");
    expect(entries()).toBe(before);
  });

  test("an unchanged search writes nothing", async () => {
    await render("q=design");
    const before = entries();
    const navigate = spyOn(router, "navigate");
    address.writeUrl(() => ({
      q: "design",
      sort: "newest",
      types: [],
    }));
    expect(navigate).not.toHaveBeenCalled();
    expect(url()).toBe("/?q=design");
    expect(entries()).toBe(before);
  });

  test("removing a card type adds a history entry so Back restores it", async () => {
    await render("type=link%2Cimage");
    address.writeUrl(() => ({
      q: "",
      sort: "newest",
      types: ["link"],
    }));
    expect(url()).toBe("/?type=link");
    expect(await back()).toBe("/?type=link%2Cimage");
  });

  test("keeps the same search while a card opens and closes", async () => {
    await render("q=design&card=card_1");
    const withCard = input().url;
    await render("q=design");
    expect(input().url).toEqual(withCard);
  });

  test("a quick command in search opens that view", async () => {
    await render("");
    address.navigateView("trash");
    expect(url()).toBe("/trash");
    expect(await back()).toBe("/");
  });

  test("a quick command drops its search text from this page's entry before navigating, so Back shows the page without it", async () => {
    await render("q=trash&sort=oldest");
    address.navigateView("trash");
    expect(url()).toBe("/trash");
    expect(await back()).toBe("/?sort=oldest");
  });

  test("a typed search that settles while a quick command leaves the page doesn't cancel the move", async () => {
    await render("");
    address.navigateView("trash");
    // The search box's own write for "trash", flushed by React right after
    // the Enter that started the move, then the emptied box.
    address.writeUrl(() => ({
      q: "trash",
      sort: "newest",
      types: [],
    }));
    address.writeUrl(() => ({
      q: "",
      sort: "newest",
      types: [],
    }));
    expect(url()).toBe("/trash");
    expect(await back()).toBe("/");
  });

  test("Search everything reruns this page's search in the library and leaves this entry alone, so Back returns to it", async () => {
    await render("q=tomato%20soup&type=link%2Cimage&card=card_1");
    address.searchEverything();
    expect(url()).toBe("/?q=tomato+soup&type=link%2Cimage");
    expect(await back()).toBe(
      "/?q=tomato%20soup&type=link%2Cimage&card=card_1"
    );
  });

  test("opening a card keeps the search in the URL and the scroll position", async () => {
    await render("q=design&sort=oldest");
    const navigate = spyOn(router, "navigate");
    address.openCard("card_9");
    expect(url()).toBe("/?q=design&sort=oldest&card=card_9");
    expect(navigate).toHaveBeenCalledWith(
      expect.objectContaining({ resetScroll: false })
    );
    expect(await back()).toBe("/?q=design&sort=oldest");
  });

  test("closing a card the page opened goes Back to the list entry", async () => {
    await render("q=design");
    address.openCard("card_9");
    expect(url()).toBe("/?q=design&card=card_9");
    address.closeCard();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(url()).toBe("/?q=design");
  });

  test("closing a card opened under a type filter goes Back to the list entry", async () => {
    await render("type=link%2Cimage");
    address.openCard("card_9");
    expect(url()).toBe("/?type=link%2Cimage&card=card_9");
    address.closeCard();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(url()).toBe("/?type=link%2Cimage");
  });

  test("after Previous or Next the card still goes Back to the list entry", async () => {
    await render("q=design");
    address.openCard("card_9");
    address.switchCard("card_10");
    expect(url()).toBe("/?card=card_10&q=design");
    address.closeCard();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(url()).toBe("/?q=design");
  });

  test("doesn't go Back once the URL moved on from the card it opened", async () => {
    await render("q=design");
    address.openCard("card_9");
    url();
    window.history.replaceState(null, "", "/?q=design&card=card_9&sort=oldest");
    router.updateLatestLocation();
    address.closeCard();
    // Only the card goes: Back would land before the new sort.
    expect(url()).toBe("/?q=design&sort=oldest");
  });

  test("doesn't go Back from a card it didn't open", async () => {
    await render("q=design");
    window.history.pushState(null, "", "/?card=card_1");
    await render("card=card_1");
    address.closeCard();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(url()).toBe("/");
    expect(await back()).toBe("/?q=design");
  });

  test("a new-note request in the URL asks the library to focus the composer", async () => {
    await render("compose=1");
    expect(registry.get(address.focusComposerAtom)).toBe(true);
    await render("");
    expect(registry.get(address.focusComposerAtom)).toBe(false);
  });

  test("a handled new-note request leaves the URL without it", async () => {
    await render("card=card_1&compose=1");
    const before = entries();
    const navigate = spyOn(router, "navigate");
    Effect.runFork(address.focusedComposer);
    expect(url()).toBe("/?card=card_1");
    expect(entries()).toBe(before);
    expect(navigate).toHaveBeenCalledWith(
      expect.objectContaining({ resetScroll: false })
    );
  });
});

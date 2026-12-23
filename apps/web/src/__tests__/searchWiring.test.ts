import { afterAll, describe, expect, spyOn, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { Effect } from "effect";

GlobalRegistrator.register({ url: "http://localhost:3000/" });
afterAll(() => GlobalRegistrator.unregister());

const AtomRegistry = await import("effect/reactivity/AtomRegistry");
const { testRouter } = await import("./helpers/router");
const { makeLibraryAddress } = await import("@/lib/libraryPage/address");
const { routerAtom } = await import("@/lib/routerAtom");

let address: ReturnType<typeof makeLibraryAddress>;
let registry: ReturnType<typeof AtomRegistry.make>;
let router: ReturnType<typeof testRouter>;

const input = () => registry.get(address.inputAtom);

const render = (search: string) => {
  router = testRouter(search ? `/?${search}` : "/");
  registry = AtomRegistry.make();
  registry.set(routerAtom, router.router);
  address = makeLibraryAddress(registry, { view: "all" });
  registry.mount(address.inputAtom);
  registry.mount(address.focusComposerAtom);
};

const url = () => router.href();
const entries = () => router.entries();
const back = () => router.back();

describe("library URL", () => {
  test("hands the search and open card in the URL to the library", () => {
    render("q=blue%20buttons&sort=oldest&type=link%2Cimage&tag=UI&card=card_1");
    expect(input().url).toEqual({
      q: "blue buttons",
      sort: "oldest",
      tag: "ui",
      types: ["link", "image"],
    });
    expect(input().selectedCardId).toBe("card_1");
  });

  test("an unknown sort in a pasted link falls back to newest", () => {
    render("sort=random&seed=4");
    expect(input().url).toEqual({
      q: "",
      sort: "newest",
      tag: "",
      types: [],
    });
  });

  test("hands a shuffle and its seed to the library", () => {
    render("sort=shuffle&seed=42");
    expect(input().url).toEqual({
      q: "",
      seed: 42,
      sort: "shuffle",
      tag: "",
      types: [],
    });
  });

  test("typing replaces the history entry and keeps the open card", () => {
    render("card=card_1");
    const before = entries();
    address.writeUrl(() => ({
      q: "design",
      sort: "newest",
      types: [],
    }));
    expect(url()).toBe("/?q=design&card=card_1");
    expect(entries()).toBe(before);
  });

  test("an unchanged search writes nothing", () => {
    render("q=design");
    const before = entries();
    const patched = spyOn(router.router, "patchSearch");
    address.writeUrl(() => ({
      q: "design",
      sort: "newest",
      types: [],
    }));
    expect(patched).not.toHaveBeenCalled();
    expect(url()).toBe("/?q=design");
    expect(entries()).toBe(before);
  });

  test("removing a card type adds a history entry so Back restores it", () => {
    render("type=link%2Cimage");
    address.writeUrl(() => ({
      q: "",
      sort: "newest",
      types: ["link"],
    }));
    expect(url()).toBe("/?type=link");
    expect(back()).toBe("/?type=link%2Cimage");
  });

  test("keeps the same search while a card opens and closes", () => {
    render("q=design&card=card_1");
    const withCard = input().url;
    render("q=design");
    expect(input().url).toEqual(withCard);
  });

  test("a quick command in search opens that view", () => {
    render("");
    address.navigateView("trash");
    expect(url()).toBe("/trash");
    expect(back()).toBe("/");
  });

  test("a quick command drops its search text from this page's entry before navigating, so Back shows the page without it", () => {
    render("q=trash&sort=oldest");
    address.navigateView("trash");
    expect(url()).toBe("/trash");
    expect(back()).toBe("/?sort=oldest");
  });

  test("a typed search that settles while a quick command leaves the page doesn't cancel the move", () => {
    render("");
    address.navigateView("trash");
    // The search box's own write for "trash", flushed right after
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
    expect(back()).toBe("/");
  });

  test("Search everything reruns this page's search in the library and leaves this entry alone, so Back returns to it", () => {
    render("q=tomato%20soup&type=link%2Cimage&card=card_1");
    address.searchEverything();
    expect(url()).toBe("/?q=tomato+soup&type=link%2Cimage");
    expect(back()).toBe("/?q=tomato%20soup&type=link%2Cimage&card=card_1");
  });

  test("opening a card keeps the search in the URL and the scroll position", () => {
    render("q=design&sort=oldest");
    const patched = spyOn(router.router, "patchSearch");
    address.openCard("card_9");
    expect(url()).toBe("/?q=design&sort=oldest&card=card_9");
    expect(patched).toHaveBeenCalledTimes(1);
    expect(back()).toBe("/?q=design&sort=oldest");
  });

  test("closing a card the page opened goes Back to the list entry", () => {
    render("q=design");
    address.openCard("card_9");
    expect(url()).toBe("/?q=design&card=card_9");
    address.closeCard();
    expect(url()).toBe("/?q=design");
  });

  test("closing a card opened under a type filter goes Back to the list entry", () => {
    render("type=link%2Cimage");
    address.openCard("card_9");
    expect(url()).toBe("/?type=link%2Cimage&card=card_9");
    address.closeCard();
    expect(url()).toBe("/?type=link%2Cimage");
  });

  test("after Previous or Next the card still goes Back to the list entry", () => {
    render("q=design");
    address.openCard("card_9");
    address.switchCard("card_10");
    expect(url()).toBe("/?q=design&card=card_10");
    address.closeCard();
    expect(url()).toBe("/?q=design");
  });

  test("opening another card beside the library takes the open one's place in the history", () => {
    render("q=design");
    address.openCard("card_9");
    address.openCard("card_10");
    expect(url()).toBe("/?q=design&card=card_10");
    expect(back()).toBe("/?q=design");
  });

  test("doesn't go Back once the URL moved on from the card it opened", () => {
    render("q=design");
    address.openCard("card_9");
    address.writeUrl((search) => ({ ...search, sort: "oldest" }));
    address.closeCard();
    // Only the card goes: Back would land before the new sort.
    expect(url()).toBe("/?q=design&sort=oldest");
  });

  test("doesn't go Back from a card it didn't open", () => {
    render("q=design");
    router.go("/?card=card_1");
    address.closeCard();
    expect(url()).toBe("/");
    expect(back()).toBe("/?q=design");
  });

  test("a new-note request in the URL asks the library to focus the composer", () => {
    render("compose=1");
    expect(registry.get(address.focusComposerAtom)).toBe(true);
    render("");
    expect(registry.get(address.focusComposerAtom)).toBe(false);
  });

  test("a handled new-note request leaves the URL without it", () => {
    render("card=card_1&compose=1");
    const before = entries();
    const patched = spyOn(router.router, "patchSearch");
    Effect.runFork(address.focusedComposer);
    expect(url()).toBe("/?card=card_1");
    expect(entries()).toBe(before);
    expect(patched).toHaveBeenCalledTimes(1);
  });
});

import { describe, expect, test } from "bun:test";
import {
  addToFolderHref,
  cardHref,
  libraryHref,
  respellAddress,
  searchWithout,
} from "../libraryUrl";
import { parseSearch, stringifySearch } from "../routerSearch";

const SEARCHES = [
  "?type=link,image",
  "?type=link%2Cimage",
  "?color=red,ff6b6b",
  "?q=tag:design",
  "?q=red%20chair,%20oak",
  '?q=(tag:a OR tag:"b c")',
  "?q=café",
  "?q=c%2B%2B&card=card_1",
];

const addressOf = (href: string) => {
  const { hash, pathname, search } = new URL(href, "https://teak.test");
  const written: unknown[][] = [];
  respellAddress(
    { hash, pathname, search },
    {
      replaceState: (...args) => written.push(args),
      state: { key: "kept" },
    }
  );
  return written;
};

describe("library URL", () => {
  test("opening a card keeps the search", () => {
    expect(cardHref("card_9", "/favorites", "?q=blue&type=link%2Cimage")).toBe(
      "/favorites?q=blue&type=link%2Cimage&card=card_9"
    );
  });

  test("closing a card keeps the rest of the URL", () => {
    expect(cardHref(null, "/", "q=blue&card=card_9")).toBe("/?q=blue");
    expect(cardHref(null, "/trash", "card=card_9")).toBe("/trash");
  });

  test("a card opened from anywhere else opens over Everything", () => {
    expect(cardHref("card 1")).toBe("/?card=card+1");
  });

  test("leaves out the params named, and nothing else", () => {
    expect(
      libraryHref("/", searchWithout("?q=a&addTo=f1&sort=oldest", "addTo"))
    ).toBe("/?q=a&sort=oldest");
  });

  test("choosing cards for a folder starts from Everything", () => {
    expect(addToFolderHref("folder_1")).toBe("/?addTo=folder_1");
  });
});

describe("one spelling of a search", () => {
  // TanStack Start reads every request's query through URLSearchParams and
  // redirects when the router would write it another way.
  test.each(SEARCHES)(
    "the router writes %s as the server reads it",
    (search) => {
      const asServerReads = `?${new URLSearchParams(search)}`;
      expect(stringifySearch(parseSearch(search))).toBe(asServerReads);
    }
  );

  test("respells a typed or shared address, keeping its history state", () => {
    expect(addressOf("/app/f/1?q=tag:design&type=link,image#top")).toEqual([
      [{ key: "kept" }, "", "/app/f/1?q=tag%3Adesign&type=link%2Cimage#top"],
    ]);
  });

  test("leaves an address alone that is already spelled so", () => {
    expect(addressOf("/app/?q=tag%3Adesign&type=link%2Cimage")).toEqual([]);
    expect(addressOf("/app/settings")).toEqual([]);
  });
});

import { describe, expect, test } from "bun:test";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { buildRawSelectorMap } from "../../../linkCategory/enrichment";
import { richSiteJson } from "../../../test/richSites";
import { jsonResponse, socialFetch } from "../../../test/socialFetch";
import { findIsbn, normalizeIsbn, openLibraryDetails } from "./openLibrary";

const ISBN_13 = "9780140328721";
const EDITION = `https://openlibrary.org/isbn/${ISBN_13}.json`;
const AUTHOR = "https://openlibrary.org/authors/OL34184A.json";

const library = (
  edition: unknown = richSiteJson("openlibrary-isbn13.json"),
  author: unknown = richSiteJson("openlibrary-author.json")
) =>
  socialFetch((url) => {
    if (url === EDITION) {
      return jsonResponse(edition);
    }
    if (url === AUTHOR) {
      return jsonResponse(author);
    }
  });

const isbnTag = (value: string) =>
  buildRawSelectorMap([
    {
      selector: "meta[property='books:isbn']",
      results: [{ attributes: [{ name: "content", value }] }],
    },
  ]);

describe("normalizeIsbn", () => {
  test.each([
    ["978-0-14-032872-1", "9780140328721"],
    ["0-8044-2957-x", "080442957X"],
    [9_780_140_328_721, "9780140328721"],
  ])("accepts %s", (value: string | number, isbn: string) => {
    expect(normalizeIsbn(value)).toBe(isbn);
  });

  test.each(["9780140328722", "0140328727", "978014032872X"])(
    "refuses %s, whose check digit or shape is wrong",
    (value: string) => {
      expect(normalizeIsbn(value)).toBeUndefined();
    }
  );
});

describe("findIsbn", () => {
  const sourceUrl = "https://www.goodreads.com/book/show/6693";

  test("reads the books:isbn tag first", () => {
    expect(
      findIsbn({
        entities: [{ "@type": "Book", isbn: "0140328726" }],
        rawMap: isbnTag(ISBN_13),
        sourceUrl,
      })
    ).toBe(ISBN_13);
  });

  test("reads JSON-LD Book.isbn when the tag is missing or wrong", () => {
    expect(
      findIsbn({
        entities: [{ "@type": "Book", isbn: "0140328726" }],
        rawMap: isbnTag("9780140328722"),
        sourceUrl,
      })
    ).toBe("0140328726");
  });

  test("reads a Book nested under @graph", () => {
    expect(
      findIsbn({
        entities: [
          {
            "@context": "https://schema.org",
            "@graph": [
              { "@type": "WebPage" },
              { "@type": "Book", isbn: "0140328726" },
            ],
          },
        ],
        rawMap: buildRawSelectorMap([]),
        sourceUrl,
      })
    ).toBe("0140328726");
  });
});

describe("fetchOpenLibraryDetails", () => {
  it.live("reads the author, pages, publisher, date, ISBN and cover", () =>
    Effect.gen(function* () {
      const { deps, requests } = library();

      const details = yield* openLibraryDetails(ISBN_13, deps);

      expect(requests).toEqual([EDITION, AUTHOR]);
      expect(details).toEqual({
        source: "open_library",
        facts: [
          { label: "Authors", value: "Roald Dahl" },
          { label: "Pages", value: "96" },
          { label: "Publisher", value: "Puffin" },
          { label: "Published", value: "October 1, 1988" },
          { label: "ISBN", value: ISBN_13 },
        ],
        imageUrl: `https://covers.openlibrary.org/b/isbn/${ISBN_13}-L.jpg?default=false`,
      });
    })
  );

  it.live("an ISBN-10 shows the edition's ISBN-13", () =>
    Effect.gen(function* () {
      const { deps } = socialFetch((url) =>
        url === "https://openlibrary.org/isbn/0140328726.json"
          ? jsonResponse(richSiteJson("openlibrary-isbn13.json"))
          : undefined
      );

      const details = yield* openLibraryDetails("0140328726", deps);

      expect(details?.facts).toContainEqual({ label: "ISBN", value: ISBN_13 });
    })
  );

  it.live("looks up at most two authors, and only well-formed keys", () =>
    Effect.gen(function* () {
      const edition = {
        authors: [
          { key: "/authors/OL1A" },
          { key: "/authors/../../people/OL2A" },
          { key: "/authors/OL3A" },
          { key: "/authors/OL4A" },
        ],
      };
      const { deps, requests } = socialFetch((url) => {
        if (url === EDITION) {
          return jsonResponse(edition);
        }
        const id = url.match(/OL(\d)A\.json$/)?.[1];
        return id ? jsonResponse({ name: `Writer ${id}` }) : undefined;
      });

      const details = yield* openLibraryDetails(ISBN_13, deps);

      expect(requests).toEqual([
        EDITION,
        "https://openlibrary.org/authors/OL1A.json",
        "https://openlibrary.org/authors/OL3A.json",
      ]);
      expect(details?.facts?.[0]).toEqual({
        label: "Authors",
        value: "Writer 1, Writer 3 et al.",
      });
    })
  );
});

import { spyOn, test } from "bun:test";
import { describe, expect, it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { buildRawSelectorMap } from "../../../linkCategory/enrichment";
import {
  type CategorizationContextCard,
  classifyLinkCategory,
  enrichLinkCategory,
  remoteLookupInput,
} from "../../../linkCategory/rules";
import { socialFetch } from "../../../test/socialFetch";
import { type RemoteDetails, remoteDetails, remoteSourceFor } from "./index";

const ARTICLE = "https://en.wikipedia.org/wiki/Ada_Lovelace";
const BOOK = "https://www.goodreads.com/book/show/6693";

const linkCard = (
  url: string,
  fields: Partial<CategorizationContextCard> = {}
): CategorizationContextCard => ({
  id: "card_1",
  type: "link",
  url,
  metadata: { linkPreview: { status: "success", title: "A page" } },
  ...fields,
});

const isbnPreview = (isbn: string) => ({
  linkPreview: {
    status: "success",
    raw: [
      {
        selector: "meta[property='books:isbn']",
        results: [{ attributes: [{ name: "content", value: isbn }] }],
      },
    ],
  },
});

const wikipedia: RemoteDetails = {
  source: "wikipedia",
  facts: [
    { label: "About", value: "English mathematician" },
    { label: "Updated", value: "Oct 15, 2026" },
  ],
  imageUrl: "https://upload.wikimedia.org/lead.png",
  summary: "Ada was a mathematician.",
};

describe("remoteSourceFor", () => {
  const sourceFor = (
    url: string,
    fields?: Partial<CategorizationContextCard>
  ) => {
    const card = linkCard(url, fields);
    const classification = classifyLinkCategory(card);
    if (!classification) {
      throw new Error("unclassified");
    }
    return remoteSourceFor(remoteLookupInput(card, classification, null));
  };

  test.each([
    [ARTICLE, "wikipedia"],
    ["https://arxiv.org/pdf/1706.03762", "arxiv"],
    ["https://open.spotify.com/episode/512ojhOuo1ktJprKbVcKyQ", "spotify"],
    ["https://podcasts.apple.com/us/podcast/x/id1", null],
  ])("%s asks %s", (url: string, source: string | null) => {
    expect(sourceFor(url)).toBe(source as never);
  });

  it("a book asks Open Library only with a valid ISBN", () => {
    expect(sourceFor(BOOK, { metadata: isbnPreview("9780140328721") })).toBe(
      "open_library"
    );
    expect(
      sourceFor(BOOK, { metadata: isbnPreview("9780140328722") })
    ).toBeNull();
    expect(sourceFor(BOOK)).toBeNull();
  });

  it("an Amazon book asks Open Library by the ISBN in its link", () => {
    expect(
      sourceFor("https://www.amazon.com/Fantastic-Mr-Fox/dp/0140328726/")
    ).toBe("open_library");
    expect(sourceFor("https://www.amazon.com/dp/0140328727")).toBeNull();
    expect(sourceFor("https://www.amazon.com/dp/B08N5WRWNW")).toBeNull();
    expect(sourceFor("https://www.amazon.com/gp/product/0140328726")).toBe(
      "open_library"
    );
  });
});

describe("fetchRemoteDetails", () => {
  it.live("an arXiv slot that can't be taken asks nothing", () =>
    Effect.gen(function* () {
      const { deps, requests } = socialFetch(() => undefined);
      const warn = spyOn(console, "warn").mockImplementation(() => undefined);
      yield* Effect.gen(function* () {
        expect(
          yield* remoteDetails(
            {
              category: "paper",
              entities: [],
              provider: "arxiv",
              rawMap: buildRawSelectorMap([]),
              sourceUrl: "https://arxiv.org/abs/1706.03762",
            },
            {
              ...deps,
              takeArxivSlot: Effect.die(new Error("workflow_rpc_unavailable")),
            }
          )
        ).toBeNull();
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            warn.mockRestore();
          })
        )
      );
      expect(requests).toEqual([]);
    })
  );
});

describe("enrichLinkCategory with site details", () => {
  const article = {
    category: "article",
    confidence: 0.98,
    providerHint: "wikipedia",
  } as const;

  it("the page's own facts and image win over the site's", () => {
    const card = linkCard(ARTICLE, {
      metadata: {
        linkPreview: {
          status: "success",
          imageUrl: "https://upload.wikimedia.org/og.png",
        },
      },
    });

    const result = enrichLinkCategory(card, article, {
      remote: wikipedia,
      structuredData: {
        entities: [
          {
            "@type": "Article",
            datePublished: "2001-01-01",
            dateModified: "2026-10-01",
          },
        ],
      },
    });

    expect(result.facts).toEqual([
      { label: "Published", value: "Jan 1, 2001" },
      { label: "Updated", value: "Oct 1, 2026" },
      { label: "About", value: "English mathematician" },
    ]);
    expect(result.imageUrl).toBe("https://upload.wikimedia.org/og.png");
  });

  it("a later pass that couldn't ask the site keeps what it said", () => {
    const first = enrichLinkCategory(linkCard(ARTICLE), article, {
      remote: wikipedia,
    });
    const card = linkCard(ARTICLE, {
      metadata: {
        linkPreview: { status: "success" },
        linkCategory: first,
      },
    });

    const second = enrichLinkCategory(card, article, { remote: null });

    expect(second.facts).toEqual(wikipedia.facts);
    expect(second.raw?.remote).toEqual(first.raw?.remote);
  });

  it("details stored for another URL are dropped", () => {
    const first = enrichLinkCategory(linkCard(ARTICLE), article, {
      remote: wikipedia,
    });
    const card = linkCard("https://en.wikipedia.org/wiki/Charles_Babbage", {
      metadata: { linkPreview: { status: "success" }, linkCategory: first },
    });

    const second = enrichLinkCategory(card, article, {});

    expect(second.facts).toBeUndefined();
    expect(second.raw?.remote).toBeUndefined();
  });

  it("an arXiv paper offers its PDF, and loses it once withdrawn", () => {
    const url = "https://arxiv.org/abs/1706.03762";
    const research = {
      category: "research",
      confidence: 0.98,
      providerHint: "arxiv",
    } as const;
    const paper: RemoteDetails = {
      source: "arxiv",
      facts: [{ label: "Subject", value: "cs.CL" }],
      pdfUrl: "https://arxiv.org/pdf/1706.03762",
    };

    const first = enrichLinkCategory(linkCard(url), research, {
      remote: paper,
    });
    const withdrawn = enrichLinkCategory(
      linkCard(url, {
        metadata: { linkPreview: { status: "success" }, linkCategory: first },
      }),
      research,
      { remote: { ...paper, pdfUrl: undefined } }
    );

    expect(first.pdfUrl).toBe("https://arxiv.org/pdf/1706.03762");
    expect(withdrawn.pdfUrl).toBeUndefined();
  });
});

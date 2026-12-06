import { describe, expect, test } from "bun:test";
import { sha256Hex } from "@teak/files-protocol";
import type { LinkCategoryMetadata } from "@teak/shared";
import { parseStructuredData } from "@teak/shared/linkCategory/rules";
import type { FilesOp } from "../../opSpecs";
import {
  CARD_ID,
  createCardGateway,
  createFakeOps,
  createMemoryBucket,
  type FakeCard,
  makeCard,
  type OpAnswer,
  testDeps,
  testEnv,
  testJob,
  USER_ID,
} from "../../test/cardProcessingKit";
import { categorizeLink } from "./categorization";
import { rawMetadataKey } from "./rawMetadata";

const gzipBase64 = async (text: string) => {
  const bytes = new Uint8Array(
    await new Response(
      new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"))
    ).arrayBuffer()
  );
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
};

const pageWith = async (html: string): Promise<OpAnswer> => ({
  data: {
    charset: "utf-8",
    fetched: true,
    htmlGzipBase64: await gzipBase64(html),
    pageUrl: "https://example.com",
    selectors: [],
    source: "static",
  },
});

const jsonLd = (value: unknown) =>
  `<script type="application/ld+json">${JSON.stringify(value)}</script>`;

const categorize = (
  fields: Partial<FakeCard> | null,
  answers: Partial<Record<FilesOp, OpAnswer>> = {},
  bucket: R2Bucket = createMemoryBucket().bucket,
  options: {
    aiGate?: string;
    arxivSlot?: { retryAfter: number } | null;
    network?: (url: string) => Response | undefined;
    refresh?: boolean;
  } = {}
) => {
  const card = fields
    ? makeCard({
        processingStatus: { categorize: { status: "pending" } },
        type: "link",
        ...fields,
      })
    : null;
  const gateway = createCardGateway(card, {
    "workflows/steps/categorization/mutations:takeArxivSlot": () =>
      options.arxivSlot === undefined ? { retryAfter: 0 } : options.arxivSlot,
  });
  const fakes = createFakeOps(answers);
  const env = testEnv({
    BUCKET: bucket,
    ...(options.aiGate === "paused" ? { AI_PAUSED: "true" } : {}),
  });
  const siteRequests: string[] = [];
  const network = options.network
    ? {
        pinnedFetch: (url: string) => {
          siteRequests.push(url);
          return Promise.resolve(
            options.network?.(url) ?? new Response("{}", { status: 404 })
          );
        },
      }
    : {};
  const run = () =>
    categorizeLink({
      ...testJob(env, testDeps(env, gateway.binding, fakes.ops, network)),
      ...(options.refresh ? { refresh: true } : {}),
    });
  const saved = () =>
    gateway
      .callsTo("workflows/steps/categorization/mutations:updateCategorization")
      .at(-1)?.args.metadata as LinkCategoryMetadata | undefined;
  return { card, gateway, fakes, run, saved, siteRequests };
};

const json = (body: unknown) => Response.json(body);

const WIKIPEDIA_ARTICLE = "https://en.wikipedia.org/wiki/Photosynthesis";
const WIKIPEDIA_SUMMARY =
  "https://en.wikipedia.org/api/rest_v1/page/summary/Photosynthesis";
const LEAD_IMAGE = "https://upload.wikimedia.org/leaf.png";

describe("categorization", () => {
  describe("categorizeLink", () => {
    test("a card deleted before categorization is missing", async () => {
      const { run } = categorize(null);
      expect((await run()).mode).toBe("missing");
    });

    test("refuses a card that is not a link", async () => {
      const { run } = categorize({ type: "text" });
      await expect(run()).rejects.toThrow("is not a link card");
    });

    test("keeps fresh metadata for the same URL without reading the page", async () => {
      const existing = {
        category: "article",
        confidence: 0.8,
        fetchedAt: Date.now() - 1000,
        sourceUrl: "https://example.com/a",
      };
      const { card, fakes, run, saved } = categorize({
        metadata: { linkCategory: existing },
        url: "https://example.com/a?utm_source=feed",
      });
      expect(await run()).toEqual({
        category: "article",
        confidence: 0.8,
        mode: "categorized",
      });
      expect(saved()).toEqual(existing);
      expect(fakes.calls).toEqual([]);
      expect(card?.processingStatus?.categorize?.status).toBe("completed");
    });

    test("classifies again when the URL changed", async () => {
      const { run, saved } = categorize(
        {
          metadata: {
            linkCategory: {
              category: "article",
              fetchedAt: Date.now() - 1000,
              sourceUrl: "https://example.com/a",
            },
          },
          url: "https://github.com/microsoft/vscode",
        },
        { "fetch-link-page": { declined: "NOT_FOUND" } }
      );
      expect((await run()).category).toBe("repo");
      expect(saved()?.sourceUrl).toBe("https://github.com/microsoft/vscode");
    });

    test("a refresh classifies fresh metadata again and reads its JSON-LD again", async () => {
      const fetchedAt = Date.now() - 1000;
      const { fakes, run, saved } = categorize(
        {
          metadata: {
            linkCategory: {
              category: "product",
              fetchedAt,
              raw: {
                structured: { "@type": "Product" },
                structuredMeta: { fetchedAt },
              },
              sourceUrl: "https://github.com/microsoft/vscode",
            },
          },
          url: "https://github.com/microsoft/vscode",
        },
        {
          "fetch-link-page": await pageWith(
            jsonLd({ "@type": "SoftwareSourceCode", name: "vscode" })
          ),
        },
        undefined,
        { refresh: true }
      );
      expect((await run()).category).toBe("repo");
      expect(fakes.opsCalled()).toEqual(["fetch-link-page"]);
      const structuredMeta = saved()?.raw?.structuredMeta as
        | { fetchedAt?: number }
        | undefined;
      expect(structuredMeta?.fetchedAt).toBeGreaterThan(fetchedAt);
    });

    describe("site details", () => {
      const wikipedia = () =>
        json({
          description: "Biological process",
          extract: "Photosynthesis turns light into chemical energy.",
          originalimage: { source: LEAD_IMAGE },
          timestamp: "2026-10-01T00:00:00Z",
          type: "standard",
        });

      test("adds Wikipedia's facts and stores its lead image for a page with none", async () => {
        const { gateway, fakes, run, saved, siteRequests } = categorize(
          {
            metadata: { linkPreview: { status: "success", title: "Leaf" } },
            url: WIKIPEDIA_ARTICLE,
          },
          {
            "fetch-link-page": { declined: "NOT_FOUND" },
            "store-remote-asset": {
              data: {
                contentType: "image/png",
                height: 600,
                size: 10,
                stored: true,
                width: 800,
              },
            },
          },
          undefined,
          {
            network: (url) =>
              url === WIKIPEDIA_SUMMARY ? wikipedia() : undefined,
          }
        );

        expect((await run()).category).toBe("article");
        expect(siteRequests).toEqual([WIKIPEDIA_SUMMARY]);
        expect(saved()?.facts).toEqual([
          { label: "About", value: "Biological process" },
          { label: "Updated", value: "Oct 1, 2026" },
        ]);
        const store = fakes.calls.find(
          (call) => call.op === "store-remote-asset"
        );
        expect(store?.params).toMatchObject({ kind: "image", url: LEAD_IMAGE });
        const write = gateway
          .callsTo(
            "workflows/steps/categorization/mutations:updateCategorization"
          )
          .at(-1)?.args;
        expect(write?.previewImage).toMatchObject({
          imageHeight: 600,
          imageWidth: 800,
        });
      });

      test("never replaces the page's own image", async () => {
        const { gateway, fakes, run } = categorize(
          {
            metadata: {
              linkPreview: {
                imageUrl: "https://upload.wikimedia.org/og.png",
                status: "success",
              },
            },
            url: WIKIPEDIA_ARTICLE,
          },
          { "fetch-link-page": { declined: "NOT_FOUND" } },
          undefined,
          { network: () => wikipedia() }
        );

        await run();

        expect(fakes.opsCalled()).not.toContain("store-remote-asset");
        expect(
          gateway
            .callsTo(
              "workflows/steps/categorization/mutations:updateCategorization"
            )
            .at(-1)?.args.previewImage
        ).toBeUndefined();
      });
    });

    describe("Clef review", () => {
      const soupPreview = {
        linkPreview: {
          description: "Ingredients and steps.",
          siteName: "Example Kitchen",
          status: "success",
          title: "Weeknight lentil soup",
        },
      };
      const decided = (
        category: string | null,
        confidence = 0.96
      ): OpAnswer => ({
        data: {
          decision: category ? { category, confidence } : null,
          model: "@cf/cloudflare/clef",
          usage: { inputTokens: 100, outputTokens: 0 },
          version: 1,
        },
      });
      const soup = (decision: OpAnswer, options: { aiGate?: string } = {}) =>
        categorize(
          { metadata: soupPreview, url: "https://example.com/soup" },
          {
            "decide-link-category": decision,
            "fetch-link-page": { declined: "NOT_FOUND" },
          },
          undefined,
          options
        );

      test("takes Clef's category for a fallback guess", async () => {
        const { run, saved } = soup(decided("recipe"));
        expect(await run()).toEqual({
          category: "recipe",
          confidence: 0.96,
          mode: "categorized",
        });
        expect(saved()?.category).toBe("recipe");
      });

      test.each([
        ["a failing op", { throws: new Error("files_worker_error:x") }],
      ] as const)("keeps the rules with %s", async (_name, answer) => {
        const { run } = soup(answer);
        expect((await run()).category).toBe("other");
      });
    });

    test("reads JSON-LD from the page the preview fetched", async () => {
      const { run, saved } = categorize(
        { url: "https://www.goodreads.com/book/show/5907.The_Hobbit" },
        {
          "fetch-link-page": await pageWith(
            jsonLd({
              "@type": "Book",
              aggregateRating: { ratingValue: 4.3 },
              author: { name: "J.R.R. Tolkien" },
              name: "The Hobbit",
            })
          ),
        }
      );
      await run();
      expect(saved()?.raw?.structured).toMatchObject({ name: "The Hobbit" });
      expect(
        (saved()?.raw?.structuredMeta as { fetchedAt: number } | undefined)
          ?.fetchedAt
      ).toBeNumber();
    });

    test("parses at most 8 distinct JSON-LD entities, skipping invalid blocks", () => {
      const entities = Array.from({ length: 10 }, (_, index) => ({
        "@type": "Thing",
        name: `item${index}`,
      }));
      const parsed = parseStructuredData(
        `<script type="application/ld+json">{ invalid json }</script>${jsonLd(entities)}${jsonLd(entities[0])}`
      );
      expect(parsed.entities.map((entity) => entity.name)).toEqual(
        entities.slice(0, 8).map((entity) => entity.name)
      );
    });

    test("reads JSON-LD only from the first 250,000 characters", async () => {
      const { run, saved } = categorize(
        { url: "https://www.allrecipes.com/recipe/1/x" },
        {
          "fetch-link-page": await pageWith(
            `${"A".repeat(300_000)}${jsonLd({ "@type": "Recipe", name: "Late" })}`
          ),
        }
      );
      await run();
      expect(saved()?.raw?.structured).toBeUndefined();
    });

    test("archives a large raw category in R2 and sends the backend only its reference", async () => {
      const memory = createMemoryBucket();
      const raw = {
        structured: { "@type": "Article", headline: "Keep ".repeat(300) },
        structuredMeta: { fetchedAt: 120 },
      };
      const { gateway, run, saved } = categorize(
        {
          metadata: {
            linkCategory: {
              category: "article",
              confidence: 0.8,
              fetchedAt: Date.now() - 1000,
              raw,
              sourceUrl: "https://example.com/a",
            },
          },
          url: "https://example.com/a",
        },
        {},
        memory.bucket
      );

      await run();

      expect(memory.objects.size).toBe(1);
      const [[key, json]] = [...memory.objects];
      expect(JSON.parse(json)).toEqual(raw);
      const digest = await sha256Hex(json);
      expect(key).toBe(
        rawMetadataKey(
          "",
          { _id: CARD_ID, userId: USER_ID },
          "linkCategory",
          digest
        )
      );
      expect(saved()).toMatchObject({
        category: "article",
        rawHasStructured: true,
        rawSha256: digest,
        rawStorageKey: key,
        rawStructuredFetchedAt: 120,
      });
      expect(saved()).not.toHaveProperty("raw");
      expect(
        gateway.callsTo("storage/ownership:registerObject")[0]
      ).toMatchObject({
        args: { key, userId: USER_ID },
        guard: { cardId: CARD_ID, rev: 1 },
      });
    });
  });
});

import { test } from "bun:test";
import type { LinkCategoryMetadata } from "@teak/shared";
import { sha256Hex } from "@teak/shared/files/hash";
import { describe, expect, it } from "@teak/shared/testing/effectTest";
import { Effect, Result } from "effect";
import { parseStructuredData } from "../../linkCategory/rules";
import type { FilesOp } from "../../ops";
import {
  CARD_ID,
  createCardVault,
  createFakeOps,
  createMemoryBucket,
  type FakeCard,
  makeCard,
  type OpAnswer,
  runStep,
  testDeps,
  testEnv,
  testJob,
  USER_ID,
} from "../../test/cardProcessingKit";
import { failureText } from "../../test/effects";
import { categorizeLink } from "./categorization";
import { rawMetadataKey } from "./rawMetadata";

const gzipBase64 = Effect.fnUntraced(function* (text: string) {
  const bytes = new Uint8Array(
    yield* Effect.promise(() =>
      new Response(
        new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"))
      ).arrayBuffer()
    )
  );
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
});

const pageWith = Effect.fnUntraced(function* (
  html: string
): Effect.fn.Return<OpAnswer, unknown> {
  return {
    data: {
      charset: "utf-8",
      fetched: true,
      htmlGzipBase64: yield* gzipBase64(html),
      pageUrl: "https://example.com",
      selectors: [],
      source: "static",
    },
  };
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
  const backend = createCardVault(card, {
    takeArxivSlot: () =>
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
    runStep(
      categorizeLink({
        ...testJob(env, testDeps(env, backend.binding, fakes.ops, network)),
        ...(options.refresh ? { refresh: true } : {}),
      })
    );
  const saved = () =>
    backend.callsTo("updateCategorization").at(-1)?.args.metadata as
      | LinkCategoryMetadata
      | undefined;
  return { card, backend, fakes, run, saved, siteRequests };
};

const json = (body: unknown) => Response.json(body);

const WIKIPEDIA_ARTICLE = "https://en.wikipedia.org/wiki/Photosynthesis";
const WIKIPEDIA_SUMMARY =
  "https://en.wikipedia.org/api/rest_v1/page/summary/Photosynthesis";
const LEAD_IMAGE = "https://upload.wikimedia.org/leaf.png";

describe("categorization", () => {
  describe("categorizeLink", () => {
    it.live("a card deleted before categorization is missing", () =>
      Effect.gen(function* () {
        const { run } = categorize(null);
        expect((yield* Effect.promise(() => run())).mode).toBe("missing");
      })
    );

    it.live("refuses a card that is not a link", () =>
      Effect.gen(function* () {
        const { run } = categorize({ type: "text" });
        expect(yield* failureText(Effect.promise(() => run()))).toContain(
          "is not a link card"
        );
      })
    );

    it.live(
      "keeps fresh metadata for the same URL without reading the page",
      () =>
        Effect.gen(function* () {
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
          expect(yield* Effect.promise(() => run())).toEqual({
            category: "article",
            confidence: 0.8,
            mode: "categorized",
          });
          expect(saved()).toEqual(existing);
          expect(fakes.calls).toEqual([]);
          expect(card?.processingStatus?.categorize?.status).toBe("completed");
        })
    );

    it.live("classifies again when the URL changed", () =>
      Effect.gen(function* () {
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
        expect((yield* Effect.promise(() => run())).category).toBe("repo");
        expect(saved()?.sourceUrl).toBe("https://github.com/microsoft/vscode");
      })
    );

    it.live(
      "a refresh classifies fresh metadata again and reads its JSON-LD again",
      () =>
        Effect.gen(function* () {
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
              "fetch-link-page": yield* pageWith(
                jsonLd({ "@type": "SoftwareSourceCode", name: "vscode" })
              ),
            },
            undefined,
            { refresh: true }
          );
          expect((yield* Effect.promise(() => run())).category).toBe("repo");
          expect(fakes.opsCalled()).toEqual(["fetch-link-page"]);
          const structuredMeta = saved()?.raw?.structuredMeta as
            | { fetchedAt?: number }
            | undefined;
          expect(structuredMeta?.fetchedAt).toBeGreaterThan(fetchedAt);
        })
    );

    describe("site details", () => {
      const wikipedia = () =>
        json({
          description: "Biological process",
          extract: "Photosynthesis turns light into chemical energy.",
          originalimage: { source: LEAD_IMAGE },
          timestamp: "2026-10-01T00:00:00Z",
          type: "standard",
        });

      it.live(
        "adds Wikipedia's facts and stores its lead image for a page with none",
        () =>
          Effect.gen(function* () {
            const { backend, fakes, run, saved, siteRequests } = categorize(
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

            expect((yield* Effect.promise(() => run())).category).toBe(
              "article"
            );
            expect(siteRequests).toEqual([WIKIPEDIA_SUMMARY]);
            expect(saved()?.facts).toEqual([
              { label: "About", value: "Biological process" },
              { label: "Updated", value: "Oct 1, 2026" },
            ]);
            const store = fakes.calls.find(
              (call) => call.op === "store-remote-asset"
            );
            expect(store?.params).toMatchObject({
              kind: "image",
              url: LEAD_IMAGE,
            });
            const write = backend.callsTo("updateCategorization").at(-1)?.args;
            expect(write?.previewImage).toMatchObject({
              imageHeight: 600,
              imageWidth: 800,
            });
          })
      );

      it.live("never replaces the page's own image", () =>
        Effect.gen(function* () {
          const { backend, fakes, run } = categorize(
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

          yield* Effect.promise(() => run());

          expect(fakes.opsCalled()).not.toContain("store-remote-asset");
          expect(
            backend.callsTo("updateCategorization").at(-1)?.args.previewImage
          ).toBeUndefined();
        })
      );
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

      it.live("takes Clef's category for a fallback guess", () =>
        Effect.gen(function* () {
          const { run, saved } = soup(decided("recipe"));
          expect(yield* Effect.promise(() => run())).toEqual({
            category: "recipe",
            confidence: 0.96,
            mode: "categorized",
          });
          expect(saved()?.category).toBe("recipe");
        })
      );

      test.each([
        ["a failing op", { throws: new Error("files_worker_error:x") }],
      ] as const)("keeps the rules with %s", (_name, answer) =>
        Effect.runPromise(
          Effect.gen(function* () {
            const { run } = soup(answer);
            expect((yield* Effect.promise(() => run())).category).toBe("other");
          })
        )
      );
    });

    it.live("reads JSON-LD from the page the preview fetched", () =>
      Effect.gen(function* () {
        const { run, saved } = categorize(
          { url: "https://www.goodreads.com/book/show/5907.The_Hobbit" },
          {
            "fetch-link-page": yield* pageWith(
              jsonLd({
                "@type": "Book",
                aggregateRating: { ratingValue: 4.3 },
                author: { name: "J.R.R. Tolkien" },
                name: "The Hobbit",
              })
            ),
          }
        );
        yield* Effect.promise(() => run());
        expect(saved()?.raw?.structured).toMatchObject({ name: "The Hobbit" });
        expect(
          (saved()?.raw?.structuredMeta as { fetchedAt: number } | undefined)
            ?.fetchedAt
        ).toBeNumber();
      })
    );

    it("parses at most 8 distinct JSON-LD entities, skipping invalid blocks", () => {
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

    it.live("reads JSON-LD only from the first 250,000 characters", () =>
      Effect.gen(function* () {
        const { run, saved } = categorize(
          { url: "https://www.allrecipes.com/recipe/1/x" },
          {
            "fetch-link-page": yield* pageWith(
              `${"A".repeat(300_000)}${jsonLd({ "@type": "Recipe", name: "Late" })}`
            ),
          }
        );
        yield* Effect.promise(() => run());
        expect(saved()?.raw?.structured).toBeUndefined();
      })
    );

    it.live(
      "archives a large raw category in R2 and sends the backend only its reference",
      () =>
        Effect.gen(function* () {
          const memory = createMemoryBucket();
          const raw = {
            structured: { "@type": "Article", headline: "Keep ".repeat(300) },
            structuredMeta: { fetchedAt: 120 },
          };
          const { backend, run, saved } = categorize(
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

          yield* Effect.promise(() => run());

          expect(memory.objects.size).toBe(1);
          const [[key, json]] = [...memory.objects];
          expect(JSON.parse(json)).toEqual(raw);
          const digest = yield* Effect.promise(() => sha256Hex(json));
          expect(key).toBe(
            Result.getOrThrow(
              rawMetadataKey(
                "",
                { id: CARD_ID, userId: USER_ID },
                "linkCategory",
                digest
              )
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
          expect(backend.callsTo("registerObject")[0]).toMatchObject({
            args: { key, userId: USER_ID },
            guard: { cardId: CARD_ID, rev: 1 },
          });
        })
    );
  });
});

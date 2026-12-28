import { test } from "bun:test";
import { CARD_EMBEDDING_MODEL } from "@teak/shared/files/embeddings";
import { describe, expect, it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import type { FilesOpsEnv } from "../ops/ops";
import { runOp as runOpInProcess } from "../test/opsHarness";

const SECRET = "test-secret";
const NAMESPACE = "teak_user_a";
const vector = (seed: number) =>
  Array.from({ length: 768 }, (_, i) => (i === seed ? 1 : 0));

interface Ranked {
  id: string;
  score: number;
  type?: string;
}

const fakes = ({
  aiError,
  dimensions = 768,
  filterError,
  ranked = [
    { id: "card_2", score: 0.81 },
    { id: "card_1", score: 0.42 },
  ],
  writeError,
  writeFailures = Number.POSITIVE_INFINITY,
}: {
  aiError?: unknown;
  dimensions?: number;
  writeError?: unknown;
  writeFailures?: number;
  ranked?: Ranked[];
  filterError?: unknown;
} = {}) => {
  const aiCalls: { args: { input: string[] }; model: string }[] = [];
  const upserts: unknown[][] = [];
  const deletes: string[][] = [];
  const queries: { options: unknown; vector: number[] }[] = [];
  let writes = 0;
  const failWrite = () => {
    writes += 1;
    return writeError !== undefined && writes <= writeFailures;
  };
  const stored = new Map<string, { namespace: string }>([
    ["card_1", { namespace: NAMESPACE }],
    ["card_other", { namespace: "teak_user_b" }],
  ]);
  const env = {
    AI: {
      run: (model: string, args: { input: string[] }) => {
        aiCalls.push({ args, model });
        if (aiError) {
          return Promise.reject(aiError);
        }
        return Promise.resolve({
          data: args.input.map((_, i) => ({
            embedding: Array.from({ length: dimensions }, (__, j) =>
              j === i ? 1 : 0
            ),
            index: i,
            object: "embedding",
          })),
          object: "list",
        });
      },
    },
    CARD_VECTORS_0: {
      deleteByIds: (ids: string[]) => {
        if (failWrite()) {
          return Promise.reject(writeError);
        }
        deletes.push(ids);
        return Promise.resolve({ mutationId: "m-delete" });
      },
      getByIds: (ids: string[]) =>
        Promise.resolve(
          ids
            .filter((id) => stored.has(id))
            .map((id) => ({
              id,
              namespace: stored.get(id)?.namespace,
              values: new Float32Array(vector(3)),
            }))
        ),
      query: (values: number[], options: VectorizeQueryOptions) => {
        queries.push({ options, vector: values });
        if (filterError && options.filter) {
          return Promise.reject(filterError);
        }
        const wanted = options.filter?.type;
        const matches = ranked
          .filter((match) => wanted === undefined || match.type === wanted)
          .slice(0, options.topK)
          .map(({ id, score, type }) => ({
            id,
            score,
            ...(options.returnMetadata === "indexed" && type
              ? { metadata: { type } }
              : {}),
          }));
        return Promise.resolve({ count: matches.length, matches });
      },
      upsert: (vectors: unknown[]) => {
        if (failWrite()) {
          return Promise.reject(writeError);
        }
        upserts.push(vectors);
        return Promise.resolve({ mutationId: "m-upsert" });
      },
    },
    FILES_SIGNING_SECRET: SECRET,
  } as unknown as FilesOpsEnv;
  return { aiCalls, deletes, env, queries, upserts, writes: () => writes };
};

const runOp = Effect.fnUntraced(function* (
  env: FilesOpsEnv,
  op: string,
  params: Record<string, unknown>
) {
  const { body, outcome } = yield* Effect.promise(() =>
    runOpInProcess(env, op, params)
  );
  return {
    body: body as {
      data?: Record<string, unknown>;
      error?: { code: string; retryable: boolean };
    },
    outcome,
  };
});

describe("embed-upsert", () => {
  it.live(
    "embeds each card with the document prompt and upserts it with its type in the user's namespace",
    () =>
      Effect.gen(function* () {
        const { aiCalls, env, upserts } = fakes();
        const { body, outcome } = yield* runOp(env, "embed-upsert", {
          items: [
            { id: "card_1", text: "Teak\nA tropical hardwood", type: "image" },
            { id: "card_2", text: `  ${"x".repeat(5000)}  ` },
          ],
          namespace: NAMESPACE,
          shard: 0,
        });

        expect(outcome).toBe("ok");
        expect(body.data).toEqual({ mutationId: "m-upsert", upserted: 2 });
        expect(aiCalls).toEqual([
          {
            args: {
              input: [
                "title: none | text: Teak\nA tropical hardwood",
                `title: none | text: ${"x".repeat(1440)}`,
              ],
            },
            model: CARD_EMBEDDING_MODEL,
          },
        ]);
        expect(upserts).toEqual([
          [
            {
              id: "card_1",
              metadata: { type: "image" },
              namespace: NAMESPACE,
              values: vector(0),
            },
            { id: "card_2", namespace: NAMESPACE, values: vector(1) },
          ],
        ]);
      })
  );

  it.live(
    "answers a Vectorize rate limit as a retryable RATE_LIMITED, for writes and deletes",
    () =>
      Effect.gen(function* () {
        const { env } = fakes({
          writeError: new Error(
            "VECTOR_UPSERT_ERROR (code = 40041): Too Many Requests"
          ),
        });
        const upsert = yield* runOp(env, "embed-upsert", {
          items: [{ id: "card_1", text: "Teak" }],
          namespace: NAMESPACE,
          shard: 0,
        });
        const remove = yield* runOp(env, "vector-delete", {
          ids: ["card_1"],
          shard: 0,
        });
        for (const { body, outcome } of [upsert, remove]) {
          expect(outcome).toBe("RATE_LIMITED");
          expect(body.error).toMatchObject({
            code: "RATE_LIMITED",
            retryable: true,
          });
        }
      })
  );
});

describe("vector-delete and vector-query", () => {
  it.live(
    "embeds the query with the query prompt and searches only the user's namespace",
    () =>
      Effect.gen(function* () {
        const { aiCalls, env, queries } = fakes();
        const { body } = yield* runOp(env, "vector-query", {
          namespace: NAMESPACE,
          shard: 0,
          text: " wood for furniture ",
          topK: 20,
        });
        expect(aiCalls.map((call) => call.args.input)).toEqual([
          ["task: search result | query: wood for furniture"],
        ]);
        expect(queries).toEqual([
          {
            options: {
              namespace: NAMESPACE,
              returnMetadata: "none",
              returnValues: false,
              topK: 20,
            },
            vector: vector(0),
          },
        ]);
        expect(body.data).toEqual({
          matches: [
            { id: "card_2", score: 0.81 },
            { id: "card_1", score: 0.42 },
          ],
        });
      })
  );

  it.live("searches with a card's own vector, leaving the card out", () =>
    Effect.gen(function* () {
      const { aiCalls, env, queries } = fakes();
      const { body } = yield* runOp(env, "vector-similar", {
        id: "card_1",
        namespace: NAMESPACE,
        shard: 0,
        topK: 1,
      });
      expect(aiCalls).toEqual([]);
      expect(queries).toEqual([
        {
          options: {
            namespace: NAMESPACE,
            returnMetadata: "none",
            returnValues: false,
            topK: 2,
          },
          vector: vector(3),
        },
      ]);
      expect(body.data).toEqual({
        found: true,
        matches: [{ id: "card_2", score: 0.81 }],
      });
    })
  );

  test.each([["card_other", NAMESPACE]])(
    "finds nothing for %s without a vector in the namespace",
    (id, namespace) =>
      Effect.runPromise(
        Effect.gen(function* () {
          const { env, queries } = fakes();
          const { body } = yield* runOp(env, "vector-similar", {
            id,
            namespace,
            shard: 0,
            topK: 10,
          });
          expect(body.data).toEqual({ found: false, matches: [] });
          expect(queries).toEqual([]);
        })
      )
  );
});

describe("vector op failures", () => {
  const serverError = new Error(
    "VECTOR_UPSERT_ERROR (code = 50139): Internal Server Error"
  );
  const upsertParams = {
    items: [{ id: "card_1", text: "Teak" }],
    namespace: NAMESPACE,
    shard: 0,
  };

  it.live("retries a Vectorize 5xx on a write and succeeds", () =>
    Effect.gen(function* () {
      const { env, upserts, writes } = fakes({
        writeError: serverError,
        writeFailures: 2,
      });
      const { body, outcome } = yield* runOp(env, "embed-upsert", upsertParams);
      expect(outcome).toBe("ok");
      expect(body.data).toEqual({ mutationId: "m-upsert", upserted: 1 });
      expect(writes()).toBe(3);
      expect(upserts).toHaveLength(1);
    })
  );

  it.live("answers INTERNAL once a Vectorize 5xx outlasts the retries", () =>
    Effect.gen(function* () {
      const { env, writes } = fakes({ writeError: serverError });
      const { outcome } = yield* runOp(env, "vector-delete", {
        ids: ["card_1"],
        shard: 0,
      });
      expect(outcome).toBe("INTERNAL");
      expect(writes()).toBe(3);
    })
  );

  it.live("answers AI_CAPACITY when Workers AI is busy embedding", () =>
    Effect.gen(function* () {
      const { env, upserts } = fakes({
        aiError: Object.assign(new Error("busy"), { code: 3040 }),
      });
      const { outcome } = yield* runOp(env, "embed-upsert", upsertParams);
      expect(outcome).toBe("AI_CAPACITY");
      expect(upserts).toEqual([]);
    })
  );

  it.live("answers INTERNAL for embeddings of the wrong size", () =>
    Effect.gen(function* () {
      const { env, upserts } = fakes({ dimensions: 3 });
      const { outcome } = yield* runOp(env, "embed-upsert", upsertParams);
      expect(outcome).toBe("INTERNAL");
      expect(upserts).toEqual([]);
    })
  );

  it.live("refuses a shard the Worker has no index for", () =>
    Effect.gen(function* () {
      const { env } = fakes();
      const { outcome } = yield* runOp(env, "vector-similar", {
        id: "card_1",
        namespace: NAMESPACE,
        shard: 7,
        topK: 5,
      });
      expect(outcome).toBe("INVALID_INPUT");
    })
  );

  it.live(
    "answers INTERNAL when the type filter fails where vectors carry types",
    () =>
      Effect.gen(function* () {
        const { env } = fakes({
          filterError: new Error("filter failed"),
          ranked: [{ id: "card_1", score: 0.9, type: "image" }],
        });
        const { outcome } = yield* runOp(env, "vector-query", {
          namespace: NAMESPACE,
          shard: 0,
          text: "wood",
          topK: 5,
          type: "image",
        });
        expect(outcome).toBe("INTERNAL");
      })
  );
});

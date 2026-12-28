import { describe, expect, test } from "bun:test";
import {
  DECISION_THRESHOLDS,
  DECISION_VERSIONS,
} from "@teak/shared/files/decisions";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import type { FilesOpsEnv } from "../ops";
import { failed, failureText } from "../test/effects";
import { provideAi } from "./aiEffect";
import { withAiUsage } from "./aiUsage";
import {
  buildCardTypeRequest,
  buildLinkCategoryRequest,
  buildRelevanceRequest,
  buildVisualStylesRequest,
  cardTypeDecision,
  clef,
  scoreRelevance,
  visualStylesDecision,
} from "./decisions";

interface Call {
  args: Record<string, unknown>;
  model: string;
}

/**
 * A Clef answer as Workers AI gives it: `model`, `answers` and `usage` are
 * all required (Cloudflare's output schema), and a score carries its legend.
 */
export const clefAnswer = (
  answers: Record<string, Record<string, unknown>>,
  usage = { input_tokens: 10, output_tokens: 0 }
) => ({
  model: "clef",
  answers: Object.fromEntries(
    Object.entries(answers).map(([id, answer]) => [
      id,
      answer.type === "score" ? { legend: {}, ...answer } : answer,
    ])
  ),
  usage,
});

const fakeEnv = (
  reply: (args: Record<string, unknown>) => unknown,
  calls: Call[] = []
): FilesOpsEnv =>
  ({
    AI: {
      run: (model: string, args: Record<string, unknown>) => {
        calls.push({ args, model });
        const result = reply(args);
        return result instanceof Error
          ? Promise.reject(result)
          : Promise.resolve(result);
      },
    },
  }) as unknown as FilesOpsEnv;

describe("relevance", () => {
  const cards = [
    { id: "card_a", text: "Lentil soup recipe" },
    { id: "card_b", text: "Car insurance renewal" },
  ];

  const score = (env: FilesOpsEnv) =>
    scoreRelevance(env, { query: "soup", cards }).pipe(provideAi(env));

  it.live("AI_PAUSED refuses without calling a model", () =>
    Effect.gen(function* () {
      const calls: Call[] = [];
      expect(
        yield* failureText(
          score({ ...fakeEnv(() => ({}), calls), AI_PAUSED: "true" })
        )
      ).toContain("ai_paused");
      expect(calls).toEqual([]);
    })
  );

  it.live("scores each card from Clef's answers", () =>
    Effect.gen(function* () {
      const result = yield* score(
        fakeEnv(() =>
          clefAnswer({
            "card.0": {
              type: "score",
              score: 3,
              confidence: 0.9,
              probabilities: {},
            },
            "card.1": {
              type: "score",
              score: 0,
              confidence: 0.9,
              probabilities: {},
            },
          })
        )
      );
      expect(result.scores).toEqual([
        { id: "card_a", score: 3 },
        { id: "card_b", score: 0 },
      ]);
    })
  );
});

describe("decision failures", () => {
  const params = { content: "Hello", rulesType: "text" };

  it.live("Workers AI at capacity throws the ai_capacity OpFailure", () =>
    Effect.gen(function* () {
      const busy = Object.assign(new Error("busy"), { code: 3040 });
      const error = yield* failed(
        cardTypeDecision(params).pipe(provideAi(fakeEnv(() => busy)))
      );
      expect(error).toMatchObject({ _tag: "OpFailure", code: "ai_capacity" });
    })
  );

  it.live("a reply that isn't a Clef answer is an invalid response", () =>
    Effect.gen(function* () {
      expect(
        yield* failureText(
          cardTypeDecision(params).pipe(provideAi(fakeEnv(() => ({}))))
        )
      ).toContain("Invalid response");
    })
  );

  it.live("Workers AI's own rejection is thrown as it was", () =>
    Effect.gen(function* () {
      const rejected = new Error("5006: bad input");
      const error = yield* failed(
        cardTypeDecision(params).pipe(provideAi(fakeEnv(() => rejected)))
      );
      expect(error).toBe(rejected);
    })
  );

  it.live("bad params are INVALID_INPUT without a model call", () =>
    Effect.gen(function* () {
      const calls: Call[] = [];
      const error = yield* failed(
        cardTypeDecision({
          content: "",
          rulesType: "text",
        }).pipe(provideAi(fakeEnv(() => ({}), calls)))
      );
      expect(error).toMatchObject({ _tag: "OpFailure", code: "invalid_input" });
      expect(calls).toEqual([]);
    })
  );

  it.live("an image too large for Clef fails before the call", () =>
    Effect.gen(function* () {
      const calls: Call[] = [];
      expect(
        yield* failureText(
          visualStylesDecision({
            bytes: new Uint8Array(4 * 1024 * 1024 + 1),
            dataUrl: "data:image/png;base64,",
          }).pipe(provideAi(fakeEnv(() => ({}), calls)))
        )
      ).toContain("clef_image_too_large");
      expect(calls).toEqual([]);
    })
  );

  it.live("clef fails typed, so catchTag can handle it", () =>
    Effect.gen(function* () {
      const env = fakeEnv(() => ({}));
      const tag = yield* clef({
        model: "clef-flash",
        state: "",
        questions: { q: { type: "noul", instructions: "?" } },
      }).pipe(
        Effect.map(() => "ok"),
        Effect.catchTag("AiCallFailed", () => Effect.succeed("AiCallFailed")),
        provideAi(env)
      );
      expect(tag).toBe("AiCallFailed");
    })
  );

  it.live("tags the call with the caller's AI usage", () =>
    Effect.gen(function* () {
      const options: unknown[] = [];
      const env = {
        AI: {
          run: (_model: string, _args: unknown, opts: unknown) => {
            options.push(opts);
            return Promise.resolve(
              clefAnswer({
                type: {
                  type: "choice",
                  choice: "text",
                  confidence: 0.9,
                  probabilities: { text: 0.9 },
                },
              })
            );
          },
        },
        AI_GATEWAY_ID: "teak-files",
      } as unknown as FilesOpsEnv;
      yield* cardTypeDecision(params).pipe(
        provideAi(env),
        withAiUsage({ userId: "teak_u1" })
      );
      expect(options[0]).toMatchObject({
        gateway: {
          metadata: { functionId: "teak.ai.decision", userId: "teak_u1" },
        },
      });
    })
  );
});

const DECISION_FINGERPRINTS: Record<
  keyof typeof DECISION_VERSIONS,
  { sha256: string; version: number }
> = {
  cardType: {
    sha256: "ca60f71aa7cdcb96cd7d7e5d820a5158a435e2fa2fd843dadcc0759cdfb5f5bc",
    version: 2,
  },
  linkCategory: {
    sha256: "a5988640bc5230b5f0f46cc3f4af302e2c25c22b37bd71d48068c1cbce9e7991",
    version: 2,
  },
  relevance: {
    sha256: "fb8322073212571ef37fdf412df6331770b79cecb1d2cf947524666c712bb26e",
    version: 1,
  },
  visualStyles: {
    sha256: "45d1b7575b8e8506853e0ac5bf8b8ac7b62c3a7a35602f237a97aa416fba9e75",
    version: 1,
  },
};

const decisionDefinitions = {
  cardType: {
    request: Effect.runSync(
      buildCardTypeRequest({ content: "Fixture", rulesType: "text" })
    ).request,
    threshold: DECISION_THRESHOLDS.cardType,
  },
  linkCategory: {
    request: Effect.runSync(
      buildLinkCategoryRequest({
        rulesCategory: "other",
        url: "https://example.com/fixture",
      })
    ).request,
    threshold: DECISION_THRESHOLDS.linkCategory,
  },
  relevance: {
    request: Effect.runSync(
      buildRelevanceRequest({
        cards: [{ id: "card-1", text: "Fixture" }],
        query: "fixture",
      })
    ).request,
  },
  visualStyles: {
    request: buildVisualStylesRequest("data:image/png;base64,AA=="),
    threshold: DECISION_THRESHOLDS.visualStyle,
  },
};

test.each(
  Object.keys(DECISION_FINGERPRINTS) as (keyof typeof DECISION_VERSIONS)[]
)(
  "a new %s prompt, criteria or threshold comes with a new decision version",
  (name) => {
    const sha256 = new Bun.CryptoHasher("sha256")
      .update(JSON.stringify(decisionDefinitions[name]))
      .digest("hex");
    expect({ sha256, version: DECISION_VERSIONS[name] }).toEqual(
      DECISION_FINGERPRINTS[name]
    );
  }
);

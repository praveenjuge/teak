import { describe, expect, test } from "bun:test";
import {
  DECISION_THRESHOLDS,
  DECISION_VERSIONS,
} from "@teak/shared/files/decisions";
import { Effect } from "effect";
import type { FilesOpsEnv } from "../ops";
import { runAi } from "./aiEffect";
import { runWithAiUsage } from "./aiUsage";
import {
  buildCardTypeRequest,
  buildLinkCategoryRequest,
  buildRelevanceRequest,
  buildVisualStylesRequest,
  clef,
  decideCardType,
  decideVisualStylesForImage,
  scoreRelevance,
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

  test("AI_PAUSED refuses without calling a model", async () => {
    const calls: Call[] = [];
    await expect(
      scoreRelevance(
        { ...fakeEnv(() => ({}), calls), AI_PAUSED: "true" },
        { query: "soup", cards }
      )
    ).rejects.toThrow("ai_paused");
    expect(calls).toEqual([]);
  });

  test("scores each card from Clef's answers", async () => {
    const result = await scoreRelevance(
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
      ),
      { query: "soup", cards }
    );
    expect(result.scores).toEqual([
      { id: "card_a", score: 3 },
      { id: "card_b", score: 0 },
    ]);
  });
});

describe("decision failures", () => {
  const params = { content: "Hello", rulesType: "text" };

  test("Workers AI at capacity throws the ai_capacity OpFailure", async () => {
    const busy = Object.assign(new Error("busy"), { code: 3040 });
    const error = await decideCardType(
      fakeEnv(() => busy),
      params
    ).catch((caught: unknown) => caught);
    expect(error).toMatchObject({ _tag: "OpFailure", code: "ai_capacity" });
  });

  test("a reply that isn't a Clef answer is an invalid response", async () => {
    await expect(
      decideCardType(
        fakeEnv(() => ({})),
        params
      )
    ).rejects.toThrow("Invalid response");
  });

  test("Workers AI's own rejection is thrown as it was", async () => {
    const rejected = new Error("5006: bad input");
    const error = await decideCardType(
      fakeEnv(() => rejected),
      params
    ).catch((caught: unknown) => caught);
    expect(error).toBe(rejected);
  });

  test("bad params are INVALID_INPUT without a model call", async () => {
    const calls: Call[] = [];
    const error = await decideCardType(
      fakeEnv(() => ({}), calls),
      {
        content: "",
        rulesType: "text",
      }
    ).catch((caught: unknown) => caught);
    expect(error).toMatchObject({ _tag: "OpFailure", code: "invalid_input" });
    expect(calls).toEqual([]);
  });

  test("an image too large for Clef fails before the call", async () => {
    const calls: Call[] = [];
    await expect(
      decideVisualStylesForImage(
        fakeEnv(() => ({}), calls),
        {
          bytes: new Uint8Array(4 * 1024 * 1024 + 1),
          dataUrl: "data:image/png;base64,",
        }
      )
    ).rejects.toThrow("clef_image_too_large");
    expect(calls).toEqual([]);
  });

  test("clef fails typed, so catchTag can handle it", async () => {
    const env = fakeEnv(() => ({}));
    const tag = await runAi(
      env,
      clef({
        model: "clef-flash",
        state: "",
        questions: { q: { type: "noul", instructions: "?" } },
      }).pipe(
        Effect.map(() => "ok"),
        Effect.catchTag("AiCallFailed", () => Effect.succeed("AiCallFailed"))
      )
    );
    expect(tag).toBe("AiCallFailed");
  });

  test("tags the call with the caller's AI usage", async () => {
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
    await runWithAiUsage({ userId: "teak_u1" }, () =>
      decideCardType(env, params)
    );
    expect(options[0]).toMatchObject({
      gateway: {
        metadata: { functionId: "teak.ai.decision", userId: "teak_u1" },
      },
    });
  });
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
    request: buildCardTypeRequest({ content: "Fixture", rulesType: "text" })
      .request,
    threshold: DECISION_THRESHOLDS.cardType,
  },
  linkCategory: {
    request: buildLinkCategoryRequest({
      rulesCategory: "other",
      url: "https://example.com/fixture",
    }).request,
    threshold: DECISION_THRESHOLDS.linkCategory,
  },
  relevance: {
    request: buildRelevanceRequest({
      cards: [{ id: "card-1", text: "Fixture" }],
      query: "fixture",
    }).request,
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

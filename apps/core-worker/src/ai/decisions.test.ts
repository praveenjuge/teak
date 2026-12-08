import { describe, expect, test } from "bun:test";
import {
  DECISION_THRESHOLDS,
  DECISION_VERSIONS,
} from "@teak/shared/files/decisions";
import type { FilesOpsEnv } from "../ops";
import {
  buildCardTypeRequest,
  buildLinkCategoryRequest,
  buildRelevanceRequest,
  buildVisualStylesRequest,
  scoreRelevance,
} from "./decisions";

interface Call {
  args: Record<string, unknown>;
  model: string;
}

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

import { CloudflareClient } from "@effect/ai-cloudflare/CloudflareClient";
import {
  VISUAL_STYLE_TAXONOMY,
  type VisualStyle,
} from "@teak/shared/constants";
import {
  CARD_TYPE_DECISION_TYPES,
  type CardTypeDecisionType,
  CLEF_MODEL_IDS,
  type ClefModel,
  DECISION_TEXT_LIMITS,
  DECISION_THRESHOLDS,
  DECISION_VERSIONS,
  type FilesCardTypeDecisionResult,
  type FilesDecisionUsage,
  type FilesLinkCategoryDecisionResult,
  type FilesRelevanceResult,
  type FilesVisualStylesDecisionResult,
  MAX_DECISION_QUESTIONS,
  MAX_VISUAL_STYLES_PER_CARD,
  RELEVANCE_LEVELS,
  RELEVANCE_MAX_SCORE,
} from "@teak/shared/files/decisions";
import {
  LINK_CATEGORIES,
  type LinkCategory,
} from "@teak/shared/cards/linkCategories";
import { Effect, Option, Schema } from "effect";
import { imageForAi } from "../images/imageMetadata";
import type { CoreEnv as Env } from "../index";
import { InvalidOpInput, OpFailure } from "../ops/opFailure";
import { boundedText, opInput, type RawOpParams } from "../ops/opParams";
import type { FilesOpsEnv } from "../ops/ops";
import { AiCallFailed, aiFailure } from "./aiEffect";
import { isAiPaused } from "./aiGate";
import { WorkersAiCloudflareClient, withWorkersAiCall } from "./models";
import type { WorkersAi } from "./workersAi";

export type DecisionError = OpFailure | AiCallFailed;

/** A decision as an Effect, needing only Workers AI. */
export type Decision<A> = Effect.Effect<A, DecisionError, WorkersAi>;

/**
 * Clef rejects images over 4 MiB. A larger rendition is no decision, so
 * callers fall back to the tag aliases.
 */
const MAX_CLEF_IMAGE_BYTES = 4 * 1024 * 1024;

export const LINK_CATEGORY_DESCRIPTIONS: Record<LinkCategory, string> = {
  other: "None of the kinds below, or a general website or home page",
  book: "A page about one specific book or ebook",
  movie: "A page about one specific film",
  tv: "A page about one specific TV show, series or episode",
  article: "A long-form article, essay, guide or opinion piece",
  news: "A news report or short blog update about a recent event",
  podcast: "A podcast or one podcast episode",
  music: "A song, album, artist or playlist",
  product: "A product someone can buy, or a shopping page for one",
  recipe: "A recipe with ingredients and steps for a dish or drink",
  course: "An online course, class, tutorial series or lesson",
  research: "A research paper, preprint, study or academic publication",
  event: "A specific event, conference, meetup or ticketed show",
  software: "A software tool, library, developer tool or online service",
  design_portfolio:
    "A designer's or studio's portfolio, case study or design showcase",
  place:
    "A physical place: a restaurant, shop, venue, hotel, attraction or property listing",
  typeface: "A typeface or font family",
  social_post:
    "A single post on a social network, such as a tweet, toot or Reddit post",
  app: "A mobile or desktop app's store listing or download page",
  game: "A video game or board game",
  repo: "A code repository on GitHub, GitLab or a similar host",
};

export const VISUAL_STYLE_DESCRIPTIONS: Record<VisualStyle, string> = {
  abstract: "abstract, without a recognisable real subject",
  cinematic: "cinematic, like a still from a film",
  dark: "dark, with mostly deep shadows and low light",
  illustrative: "an illustration, drawing or cartoon rather than a photo",
  minimal: "minimal, with few elements and plenty of empty space",
  monochrome: "monochrome, black and white or a single hue",
  moody: "moody, dramatic or atmospheric",
  pastel: "in soft pastel colours",
  photographic: "a photograph of a real scene",
  retro: "retro, imitating a past decade's look such as the 80s",
  surreal: "surreal or dreamlike",
  vintage: "vintage, aged or antique-looking",
  vibrant: "vibrant, with bold saturated colours",
  typographic: "typographic, where lettering or type is the main element",
  "3d": "a 3D render, CGI or isometric scene",
  flat: "flat design, with flat vector shapes and no depth",
  geometric: "geometric, built from clear shapes and patterns",
  "hand-drawn": "hand-drawn, such as a sketch, doodle or line art",
  futuristic: "futuristic, sci-fi or cyberpunk",
};

const CARD_TYPE_CRITERIA: Record<CardTypeDecisionType, string> = {
  text: "Notes, lists, prose, code or anything else the person wrote",
  quote: "A quotation of someone else's words, usually with who said it",
  palette: "A set of colours meant to be kept together as a palette",
};

export type ClefQuestion =
  | {
      type: "noul";
      instructions: unknown;
      criteria?: { false?: unknown; true?: unknown };
    }
  | {
      type: "choice";
      instructions: unknown;
      criteria: Record<string, unknown>;
    }
  | { type: "score"; instructions: unknown; criteria: unknown[] };

export interface ClefRequest {
  images?: string[];
  model: ClefModel;
  questions: Record<string, ClefQuestion>;
  state: unknown;
}

export type ClefAnswer =
  | { type: "noul"; noul: number }
  | {
      type: "choice";
      choice: string;
      confidence: number;
      probabilities: Record<string, number>;
    }
  | {
      type: "score";
      score: number;
      confidence: number;
      probabilities: Record<string, number>;
    };

export interface ClefReply {
  answers: Partial<Record<string, ClefAnswer>>;
  usage?: FilesDecisionUsage;
}

const decodeClefReply = Schema.decodeUnknownEffect(
  Schema.Struct({
    answers: Schema.Record(Schema.String, Schema.Unknown),
    usage: Schema.optional(Schema.Unknown),
  })
);

const TokenCount = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

const decodeUsage = Schema.decodeUnknownOption(
  Schema.Struct({ input_tokens: TokenCount, output_tokens: TokenCount })
);

const readUsage = (usage: unknown): Option.Option<FilesDecisionUsage> =>
  Option.map(decodeUsage(usage), (tokens) => ({
    inputTokens: tokens.input_tokens,
    outputTokens: tokens.output_tokens,
  }));

const isProbability = (value: unknown): value is number =>
  typeof value === "number" &&
  Number.isFinite(value) &&
  value >= 0 &&
  value <= 1;

const isProbabilityMap = (value: unknown): value is Record<string, number> =>
  !!value &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  Object.values(value).every(isProbability);

const readAnswer = (
  question: ClefQuestion,
  value: unknown
): ClefAnswer | null => {
  if (!value || typeof value !== "object") {
    return null;
  }
  const answer = value as Record<string, unknown>;
  if (answer.type !== question.type) {
    return null;
  }
  if (question.type === "noul") {
    return isProbability(answer.noul)
      ? { type: "noul", noul: answer.noul }
      : null;
  }
  if (!(
    isProbability(answer.confidence) && isProbabilityMap(answer.probabilities)
  )) {
    return null;
  }
  if (question.type === "choice") {
    if (
      typeof answer.choice !== "string" ||
      !Object.hasOwn(question.criteria, answer.choice)
    ) {
      return null;
    }
    return {
      type: "choice",
      choice: answer.choice,
      confidence: answer.confidence,
      probabilities: answer.probabilities,
    };
  }
  if (
    typeof answer.score !== "number" ||
    !Number.isFinite(answer.score) ||
    answer.score < 0 ||
    answer.score > question.criteria.length - 1
  ) {
    return null;
  }
  return {
    type: "score",
    score: answer.score,
    confidence: answer.confidence,
    probabilities: answer.probabilities,
  };
};

/** Clef's reply, checked against the questions it was asked. */
export const parseClefReply = (
  request: ClefRequest,
  response: unknown
): Effect.Effect<ClefReply, DecisionError> =>
  Effect.gen(function* () {
    const reply = yield* decodeClefReply(response).pipe(
      Effect.mapError(
        () => new AiCallFailed({ cause: new Error("malformed_clef_response") })
      )
    );
    const answers: Record<string, ClefAnswer> = {};
    for (const [id, question] of Object.entries(request.questions)) {
      const answer = readAnswer(question, reply.answers[id]);
      if (!answer) {
        return yield* new InvalidOpInput("invalid_clef_answer");
      }
      answers[id] = answer;
    }
    const usage = readUsage(reply.usage);
    return { answers, ...(Option.isSome(usage) ? { usage: usage.value } : {}) };
  });

/**
 * One Clef call, answered as a `ClefReply`. A reply Clef never gives fails
 * with `AiCallFailed`; an answer that doesn't fit its question is
 * INVALID_INPUT, as before.
 */
export const clef = (request: ClefRequest): Decision<ClefReply> =>
  Effect.gen(function* () {
    const questionCount = Object.keys(request.questions).length;
    if (questionCount === 0 || questionCount > MAX_DECISION_QUESTIONS) {
      return yield* new InvalidOpInput("invalid_clef_question_count");
    }
    const response = yield* CloudflareClient.use((client) =>
      client.createDecisions(
        request as unknown as Parameters<typeof client.createDecisions>[0]
      )
    ).pipe(
      withWorkersAiCall({ functionId: "teak.ai.decision" }),
      Effect.provide(WorkersAiCloudflareClient.layer),
      Effect.mapError((error) => aiFailure(error))
    );
    return yield* parseClefReply(request, response);
  });

const facts = (
  model: ClefModel,
  version: number,
  usage: FilesDecisionUsage | undefined
) => ({
  model: CLEF_MODEL_IDS[model],
  version,
  ...(usage ? { usage } : {}),
});

const clip = (value: unknown, limit: number): string | undefined => {
  if (typeof value !== "string") {
    return;
  }
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, limit) : undefined;
};

const readUrl = opInput(
  boundedText(DECISION_TEXT_LIMITS.linkUrl).check(
    Schema.makeFilter((url: string) => URL.canParse(url))
  ),
  "invalid_url"
);

const readRulesCategory = opInput(
  Schema.Literals(LINK_CATEGORIES),
  "invalid_rules_category"
);

const readJsonLdTypes = opInput(
  Schema.optional(Schema.Array(Schema.String)),
  "invalid_json_ld_types"
);

const OptionalText = Schema.NullishOr(Schema.String);
const readSiteName = opInput(OptionalText, "invalid_siteName");
const readTitle = opInput(OptionalText, "invalid_title");
const readDescription = opInput(OptionalText, "invalid_description");

const isLinkCategory = Schema.is(Schema.Literals(LINK_CATEGORIES));

export const buildLinkCategoryRequest = Effect.fnUntraced(function* (
  params: RawOpParams
): Effect.fn.Return<
  { request: ClefRequest; rulesCategory: LinkCategory },
  InvalidOpInput
> {
  const url = yield* readUrl(params.url);
  const rulesCategory = yield* readRulesCategory(params.rulesCategory);
  const jsonLdTypes = yield* readJsonLdTypes(params.jsonLdTypes);
  const siteName = yield* readSiteName(params.siteName);
  const title = yield* readTitle(params.title);
  const description = yield* readDescription(params.description);
  const state = {
    url,
    site:
      clip(siteName, DECISION_TEXT_LIMITS.linkTitle) ?? new URL(url).hostname,
    title: clip(title, DECISION_TEXT_LIMITS.linkTitle),
    description: clip(description, DECISION_TEXT_LIMITS.linkDescription),
    structuredDataTypes: [...new Set(jsonLdTypes ?? [])].slice(
      0,
      DECISION_TEXT_LIMITS.linkJsonLdTypes
    ),
  };
  return {
    rulesCategory,
    request: {
      model: "clef",
      state,
      questions: {
        category: {
          type: "choice",
          instructions:
            "What kind of page is this saved link? Pick the closest kind.",
          criteria: LINK_CATEGORY_DESCRIPTIONS,
        },
      },
    },
  };
});

export const linkCategoryDecision = (
  params: RawOpParams
): Decision<FilesLinkCategoryDecisionResult> =>
  Effect.gen(function* () {
    const { request, rulesCategory } = yield* buildLinkCategoryRequest(params);
    const { model } = request;
    const reply = yield* clef(request);
    const answer = reply.answers.category;
    const base = facts(model, DECISION_VERSIONS.linkCategory, reply.usage);
    if (answer?.type !== "choice") {
      return { ...base, decision: null };
    }
    const probability = answer.probabilities[answer.choice] ?? 0;
    const changes =
      isLinkCategory(answer.choice) &&
      answer.choice !== "other" &&
      answer.choice !== rulesCategory &&
      probability >= DECISION_THRESHOLDS.linkCategory;
    return {
      ...base,
      decision: changes
        ? { category: answer.choice, confidence: probability }
        : null,
    };
  });

const isCardTypeDecisionType = Schema.is(
  Schema.Literals(CARD_TYPE_DECISION_TYPES)
);

const readContent = opInput(
  Schema.String.check(
    Schema.makeFilter((content: string) => content.trim() !== "")
  ),
  "invalid_content"
);

const readRulesType = opInput(
  Schema.Literals(CARD_TYPE_DECISION_TYPES),
  "invalid_rules_type"
);

export const buildCardTypeRequest = Effect.fnUntraced(function* (
  params: RawOpParams
): Effect.fn.Return<
  { request: ClefRequest; rulesType: CardTypeDecisionType },
  InvalidOpInput
> {
  const content = yield* readContent(params.content);
  const rulesType = yield* readRulesType(params.rulesType);
  return {
    rulesType,
    request: {
      model: "clef-flash",
      state: content.slice(0, DECISION_TEXT_LIMITS.cardTypeContent),
      questions: {
        type: {
          type: "choice",
          instructions: "What did the person save in this note?",
          criteria: CARD_TYPE_CRITERIA,
        },
      },
    },
  };
});

export const cardTypeDecision = (
  params: RawOpParams
): Decision<FilesCardTypeDecisionResult> =>
  Effect.gen(function* () {
    const { request, rulesType } = yield* buildCardTypeRequest(params);
    const { model } = request;
    const reply = yield* clef(request);
    const answer = reply.answers.type;
    const base = facts(model, DECISION_VERSIONS.cardType, reply.usage);
    if (answer?.type !== "choice" || !isCardTypeDecisionType(answer.choice)) {
      return { ...base, decision: null };
    }
    const probability = answer.probabilities[answer.choice] ?? 0;
    return {
      ...base,
      decision:
        answer.choice !== rulesType &&
        probability >= DECISION_THRESHOLDS.cardType
          ? { type: answer.choice, confidence: probability }
          : null,
    };
  });

export const VISUAL_STYLE_QUESTION_PREFIX = "style.";

export const buildVisualStylesRequest = (
  dataUrl: string,
  title?: string | null
): ClefRequest => {
  const questions: Record<string, ClefQuestion> = {};
  for (const style of VISUAL_STYLE_TAXONOMY) {
    questions[`${VISUAL_STYLE_QUESTION_PREFIX}${style}`] = {
      type: "noul",
      instructions: `Is this image ${VISUAL_STYLE_DESCRIPTIONS[style]}?`,
    };
  }
  return {
    model: "clef-flash",
    images: [dataUrl],
    state: title
      ? { title: title.slice(0, DECISION_TEXT_LIMITS.linkTitle) }
      : "",
    questions,
  };
};

export const visualStylesDecision = (
  image: { bytes: Uint8Array; dataUrl: string },
  title?: string | null
): Decision<FilesVisualStylesDecisionResult> =>
  Effect.gen(function* () {
    const model: ClefModel = "clef-flash";
    if (image.bytes.byteLength > MAX_CLEF_IMAGE_BYTES) {
      return yield* new AiCallFailed({
        cause: new Error("clef_image_too_large"),
      });
    }
    const reply = yield* clef(buildVisualStylesRequest(image.dataUrl, title));
    const styles = VISUAL_STYLE_TAXONOMY.flatMap((style) => {
      const answer = reply.answers[`${VISUAL_STYLE_QUESTION_PREFIX}${style}`];
      return answer?.type === "noul" &&
        answer.noul >= DECISION_THRESHOLDS.visualStyle
        ? [{ probability: answer.noul, style }]
        : [];
    })
      .sort((left, right) => right.probability - left.probability)
      .slice(0, MAX_VISUAL_STYLES_PER_CARD)
      .map(({ style }) => style);
    return {
      ...facts(model, DECISION_VERSIONS.visualStyles, reply.usage),
      styles,
    };
  });

export const visualStylesForSource = (
  env: Env,
  {
    origin,
    sourceKey,
    title,
  }: { origin: string; sourceKey: string; title?: string | null }
) =>
  imageForAi(env, origin, sourceKey).pipe(
    Effect.flatMap((image) => visualStylesDecision(image, title))
  );

const readQuery = opInput(
  Schema.String.check(
    Schema.isMaxLength(DECISION_TEXT_LIMITS.relevanceQuery),
    Schema.makeFilter((query: string) => query.trim() !== "")
  ),
  "invalid_query"
);

const readCards = opInput(
  Schema.Array(Schema.Struct({ id: Schema.String, text: Schema.String })).check(
    Schema.isNonEmpty(),
    Schema.isMaxLength(MAX_DECISION_QUESTIONS),
    Schema.makeFilter(
      (cards: readonly { readonly id: string }[]) =>
        new Set(cards.map((card) => card.id)).size === cards.length
    )
  ),
  "invalid_cards"
);

export const buildRelevanceRequest = Effect.fnUntraced(function* (
  params: RawOpParams
): Effect.fn.Return<
  { cardIds: string[]; request: ClefRequest },
  InvalidOpInput
> {
  const query = yield* readQuery(params.query);
  const cards = yield* readCards(params.cards);
  return {
    cardIds: cards.map((card) => card.id),
    request: {
      model: "clef-flash",
      state: { search: query.trim() },
      questions: Object.fromEntries(
        cards.map(({ text }, index) => [
          `card.${index}`,
          {
            type: "score",
            instructions: {
              question:
                "How well does this saved card match what the person is searching for?",
              card: text.slice(0, DECISION_TEXT_LIMITS.relevanceCardText),
            },
            criteria: [...RELEVANCE_LEVELS],
          } satisfies ClefQuestion,
        ])
      ),
    },
  };
});

export const relevanceDecision = (
  params: RawOpParams
): Decision<FilesRelevanceResult> =>
  Effect.gen(function* () {
    const { cardIds, request } = yield* buildRelevanceRequest(params);
    const { model } = request;
    const reply = yield* clef(request);
    const scores = cardIds.map((id, index) => {
      const answer = reply.answers[`card.${index}`];
      const score = answer?.type === "score" ? answer.score : 0;
      return {
        id,
        score: Math.min(Math.max(score, 0), RELEVANCE_MAX_SCORE),
      };
    });
    return {
      ...facts(model, DECISION_VERSIONS.relevance, reply.usage),
      scores,
    };
  });

/** {@link relevanceDecision}, refused as AI_CAPACITY while AI is paused. */
export const scoreRelevance = (
  env: FilesOpsEnv,
  params: RawOpParams
): Decision<FilesRelevanceResult> =>
  isAiPaused(env)
    ? Effect.fail(new OpFailure("ai_capacity", { message: "ai_paused" }))
    : relevanceDecision(params);

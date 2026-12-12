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
} from "@teak/shared/linkCategories";
import { Effect, Result } from "effect";
import { imageForAi } from "../images/imageMetadata";
import type { CoreEnv as Env } from "../index";
import { InvalidOpInput, OpFailure } from "../opFailure";
import type { FilesOpsEnv } from "../ops";
import { AiCallFailed, aiFailure, runAi } from "./aiEffect";
import { isAiPaused } from "./aiGate";
import { WorkersAiCloudflareClient, withWorkersAiCall } from "./models";
import type { WorkersAi } from "./workersAi";

/** What a decision fails with: the op's own failure or a failed AI call. */
export type DecisionError = OpFailure | AiCallFailed;

/** A decision as an Effect, needing only Workers AI. */
export type Decision<A> = Effect.Effect<A, DecisionError, WorkersAi>;

/** A parser that throws `InvalidOpInput`, as an Effect that fails with it. */
const parsing = <A>(parse: () => A): Effect.Effect<A, DecisionError> =>
  Effect.try({
    try: parse,
    catch: (error) =>
      error instanceof OpFailure ? error : new AiCallFailed({ cause: error }),
  });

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
  if (
    !(
      isProbability(answer.confidence) && isProbabilityMap(answer.probabilities)
    )
  ) {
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

export const parseClefReply = (
  request: ClefRequest,
  response: unknown
): ClefReply => {
  if (!response || typeof response !== "object") {
    throw new Error("malformed_clef_response");
  }
  const reply = response as { answers?: unknown; usage?: unknown };
  if (!reply.answers || typeof reply.answers !== "object") {
    throw new Error("malformed_clef_response");
  }
  const raw = reply.answers as Record<string, unknown>;
  const answers: Record<string, ClefAnswer> = {};
  for (const [id, question] of Object.entries(request.questions)) {
    const answer = readAnswer(question, raw[id]);
    if (!answer) {
      throw new InvalidOpInput("invalid_clef_answer");
    }
    answers[id] = answer;
  }
  const usage = reply.usage as
    | { input_tokens?: unknown; output_tokens?: unknown }
    | undefined;
  const inputTokens = usage?.input_tokens;
  const outputTokens = usage?.output_tokens;
  return {
    answers,
    ...(typeof inputTokens === "number" &&
    Number.isSafeInteger(inputTokens) &&
    inputTokens >= 0 &&
    typeof outputTokens === "number" &&
    Number.isSafeInteger(outputTokens) &&
    outputTokens >= 0
      ? { usage: { inputTokens, outputTokens } }
      : {}),
  };
};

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
    return yield* Effect.try({
      try: () => parseClefReply(request, response),
      catch: (error) =>
        error instanceof OpFailure ? error : new AiCallFailed({ cause: error }),
    });
  });

export const runClef = (
  env: FilesOpsEnv,
  request: ClefRequest
): Promise<ClefReply> => runAi(env, clef(request));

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

const optionalText = (
  params: Record<string, unknown>,
  name: string
): string | undefined => {
  const value = params[name];
  if (value === undefined || value === null) {
    return;
  }
  if (typeof value !== "string") {
    throw new InvalidOpInput(`invalid_${name}`);
  }
  return value;
};

const isLinkCategory = (value: unknown): value is LinkCategory =>
  typeof value === "string" &&
  (LINK_CATEGORIES as readonly string[]).includes(value);

export const buildLinkCategoryRequest = (
  params: Record<string, unknown>
): { request: ClefRequest; rulesCategory: LinkCategory } => {
  const url = params.url;
  const rulesCategory = params.rulesCategory;
  if (
    typeof url !== "string" ||
    !url ||
    url.length > DECISION_TEXT_LIMITS.linkUrl
  ) {
    throw new InvalidOpInput("invalid_url");
  }
  if (!isLinkCategory(rulesCategory)) {
    throw new InvalidOpInput("invalid_rules_category");
  }
  const jsonLdTypes = params.jsonLdTypes;
  if (
    jsonLdTypes !== undefined &&
    !(
      Array.isArray(jsonLdTypes) &&
      jsonLdTypes.every((type) => typeof type === "string")
    )
  ) {
    throw new InvalidOpInput("invalid_json_ld_types");
  }
  const hostResult = Result.try(() => new URL(url).hostname);
  if (Result.isFailure(hostResult)) {
    throw new InvalidOpInput("invalid_url");
  }
  const host: string | undefined = hostResult.success;

  const state = {
    url,
    site:
      clip(optionalText(params, "siteName"), DECISION_TEXT_LIMITS.linkTitle) ??
      host,
    title: clip(optionalText(params, "title"), DECISION_TEXT_LIMITS.linkTitle),
    description: clip(
      optionalText(params, "description"),
      DECISION_TEXT_LIMITS.linkDescription
    ),
    structuredDataTypes: [
      ...new Set((jsonLdTypes as string[] | undefined) ?? []),
    ].slice(0, DECISION_TEXT_LIMITS.linkJsonLdTypes),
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
};

export const linkCategoryDecision = (
  params: Record<string, unknown>
): Decision<FilesLinkCategoryDecisionResult> =>
  Effect.gen(function* () {
    const { request, rulesCategory } = yield* parsing(() =>
      buildLinkCategoryRequest(params)
    );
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

export const decideLinkCategory = (
  env: FilesOpsEnv,
  params: Record<string, unknown>
): Promise<FilesLinkCategoryDecisionResult> =>
  runAi(env, linkCategoryDecision(params));

const isCardTypeDecisionType = (
  value: unknown
): value is CardTypeDecisionType =>
  typeof value === "string" &&
  (CARD_TYPE_DECISION_TYPES as readonly string[]).includes(value);

export const buildCardTypeRequest = (
  params: Record<string, unknown>
): { request: ClefRequest; rulesType: CardTypeDecisionType } => {
  const content = params.content;
  const rulesType = params.rulesType;
  if (typeof content !== "string" || !content.trim()) {
    throw new InvalidOpInput("invalid_content");
  }
  if (!isCardTypeDecisionType(rulesType)) {
    throw new InvalidOpInput("invalid_rules_type");
  }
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
};

/**
 * Text, quote or palette for a card with no URL or file. Text is listed first
 * so a tie keeps the card as the person wrote it.
 */
export const cardTypeDecision = (
  params: Record<string, unknown>
): Decision<FilesCardTypeDecisionResult> =>
  Effect.gen(function* () {
    const { request, rulesType } = yield* parsing(() =>
      buildCardTypeRequest(params)
    );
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

/** `cardTypeDecision` for async code. */
export const decideCardType = (
  env: FilesOpsEnv,
  params: Record<string, unknown>
): Promise<FilesCardTypeDecisionResult> => runAi(env, cardTypeDecision(params));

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

export const decideVisualStylesForImage = (
  env: FilesOpsEnv,
  image: { bytes: Uint8Array; dataUrl: string },
  title?: string | null
): Promise<FilesVisualStylesDecisionResult> =>
  runAi(env, visualStylesDecision(image, title));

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

export const decideVisualStyles = (
  env: Env,
  params: Parameters<typeof visualStylesForSource>[1]
): Promise<FilesVisualStylesDecisionResult> =>
  runAi(env, visualStylesForSource(env, params));

export const buildRelevanceRequest = (
  params: Record<string, unknown>
): { cardIds: string[]; request: ClefRequest } => {
  const query = params.query;
  const cards = params.cards;
  if (
    typeof query !== "string" ||
    !query.trim() ||
    query.length > DECISION_TEXT_LIMITS.relevanceQuery
  ) {
    throw new InvalidOpInput("invalid_query");
  }
  if (
    !Array.isArray(cards) ||
    cards.length === 0 ||
    cards.length > MAX_DECISION_QUESTIONS
  ) {
    throw new InvalidOpInput("invalid_cards");
  }
  const ids = new Set<string>();
  const questions: Record<string, ClefQuestion> = {};
  cards.forEach((card, index) => {
    if (
      !card ||
      typeof card !== "object" ||
      typeof (card as { id?: unknown }).id !== "string" ||
      typeof (card as { text?: unknown }).text !== "string"
    ) {
      throw new InvalidOpInput("invalid_cards");
    }
    const { id, text } = card as { id: string; text: string };
    if (ids.has(id)) {
      throw new InvalidOpInput("invalid_cards");
    }
    ids.add(id);
    questions[`card.${index}`] = {
      type: "score",
      instructions: {
        question:
          "How well does this saved card match what the person is searching for?",
        card: text.slice(0, DECISION_TEXT_LIMITS.relevanceCardText),
      },
      criteria: [...RELEVANCE_LEVELS],
    };
  });
  return {
    cardIds: [...ids],
    request: {
      model: "clef-flash",
      state: { search: query.trim() },
      questions,
    },
  };
};

export const relevanceDecision = (
  params: Record<string, unknown>
): Decision<FilesRelevanceResult> =>
  Effect.gen(function* () {
    const { cardIds, request } = yield* parsing(() =>
      buildRelevanceRequest(params)
    );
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

export const scoreRelevance = (
  env: FilesOpsEnv,
  params: Record<string, unknown>
): Promise<FilesRelevanceResult> =>
  runAi(
    env,
    isAiPaused(env)
      ? Effect.fail(new OpFailure("ai_capacity", { message: "ai_paused" }))
      : relevanceDecision(params)
  );

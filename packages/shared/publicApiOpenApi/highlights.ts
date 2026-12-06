import { MAX_HIGHLIGHTS_PER_CARD } from "../highlights/constants";
import { apiErrorContent, apiKeySecurity, cardIdParameter } from "./components";
import type { OpenApiOperations } from "./operations";

const highlightIdParameters = [
  {
    in: "path",
    name: "highlightId",
    required: true,
    schema: { type: "string" },
  },
];

const highlightContent = {
  "application/json": { schema: { $ref: "#/components/schemas/Highlight" } },
} as const;

const createdContent = {
  "application/json": {
    schema: { $ref: "#/components/schemas/HighlightCreated" },
  },
} as const;

export const highlightOperations = {
  listHighlights: {
    parameters: [cardIdParameter],
    summary: "List a card's highlights",
    description:
      "Passages highlighted in a link's article, in the order they appear in it; ones not found in the saved article come last.",
    security: apiKeySecurity,
    responses: {
      200: {
        description: "Highlights",
        content: {
          "application/json": {
            schema: {
              properties: {
                items: {
                  items: { $ref: "#/components/schemas/Highlight" },
                  type: "array",
                },
              },
              required: ["items"],
              type: "object",
            },
          },
        },
      },
      404: { content: apiErrorContent, description: "Card not found" },
    },
  },
  createHighlight: {
    parameters: [cardIdParameter],
    summary: "Highlight a passage",
    description: `Finds the quote in the card's saved article and highlights it: the first match, unless \`prefix\` or \`suffix\` points at another. With \`articleKey\`, \`start\` and \`end\`, it highlights exactly that span instead. A passage that overlaps a highlight merges with it, keeping the older note. A card holds up to ${MAX_HIGHLIGHTS_PER_CARD} highlights, and a highlighted link keeps its saved copy and article: Refresh details and saving it again no longer replace them.`,
    security: apiKeySecurity,
    requestBody: {
      required: true,
      content: {
        "application/json": {
          schema: { $ref: "#/components/schemas/HighlightCreateRequest" },
        },
      },
    },
    responses: {
      200: {
        content: createdContent,
        description:
          "The passage was highlighted already, or the new highlight merged with one it overlapped",
      },
      201: { content: createdContent, description: "Highlight created" },
      400: {
        content: apiErrorContent,
        description:
          "INVALID_INPUT: no quote, a quote or note too long, or offsets that don't fit the quote",
      },
      404: { content: apiErrorContent, description: "Card not found" },
      409: {
        content: apiErrorContent,
        description: `NO_ARTICLE: the card isn't a link with a saved article, or is in Trash. HIGHLIGHT_LIMIT: the card has ${MAX_HIGHLIGHTS_PER_CARD} highlights. CONFLICT: the card's saved article changed while the quote was being found; try again`,
      },
      422: {
        content: apiErrorContent,
        description: "QUOTE_NOT_FOUND: the article doesn't have the quote",
      },
      429: { content: apiErrorContent, description: "RATE_LIMITED" },
    },
  },
  updateHighlight: {
    parameters: highlightIdParameters,
    summary: "Change a highlight's note",
    security: apiKeySecurity,
    requestBody: {
      required: true,
      content: {
        "application/json": {
          schema: { $ref: "#/components/schemas/HighlightUpdateRequest" },
        },
      },
    },
    responses: {
      200: { content: highlightContent, description: "Highlight updated" },
      400: {
        content: apiErrorContent,
        description: "INVALID_INPUT: no note, or a note too long",
      },
      404: { content: apiErrorContent, description: "Highlight not found" },
      429: { content: apiErrorContent, description: "RATE_LIMITED" },
    },
  },
  deleteHighlight: {
    parameters: highlightIdParameters,
    summary: "Remove a highlight",
    description:
      "A link whose last highlight goes is no longer frozen: Refresh details replaces its saved copy and article again.",
    security: apiKeySecurity,
    responses: {
      204: { description: "Highlight removed" },
      404: { content: apiErrorContent, description: "Highlight not found" },
      429: { content: apiErrorContent, description: "RATE_LIMITED" },
    },
  },
} satisfies OpenApiOperations;

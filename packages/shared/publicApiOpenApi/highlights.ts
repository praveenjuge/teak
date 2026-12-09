import { MAX_HIGHLIGHTS_PER_CARD } from "../highlights/constants";
import {
  Highlight,
  HighlightCreated,
  HighlightCreateRequest,
  HighlightList,
  HighlightUpdateRequest,
} from "../publicApiSchemas/library";
import type { ApiOperations } from "./fromZod";

export const highlightOperations = {
  listHighlights: {
    summary: "List a card's highlights",
    description:
      "Passages highlighted in a link's article, in the order they appear in it; ones not found in the saved article come last.",
    response: HighlightList,
    responseDescription: "Highlights",
    errors: { 404: "Card not found" },
  },
  createHighlight: {
    summary: "Highlight a passage",
    description: `Finds the quote in the card's saved article and highlights it: the first match, unless \`prefix\` or \`suffix\` points at another. With \`articleKey\`, \`start\` and \`end\`, it highlights exactly that span instead. A passage that overlaps a highlight merges with it, keeping the older note. A card holds up to ${MAX_HIGHLIGHTS_PER_CARD} highlights, and a highlighted link keeps its saved copy and article: Refresh details and saving it again no longer replace them.`,
    body: HighlightCreateRequest,
    status: 201,
    response: HighlightCreated,
    responseDescription: "Highlight created",
    orStatus: {
      200: "The passage was highlighted already, or the new highlight merged with one it overlapped",
    },
    errors: {
      400: "INVALID_INPUT: no quote, a quote or note too long, or offsets that don't fit the quote",
      404: "Card not found",
      409: `NO_ARTICLE: the card isn't a link with a saved article, or is in Trash. HIGHLIGHT_LIMIT: the card has ${MAX_HIGHLIGHTS_PER_CARD} highlights. CONFLICT: the card's saved article changed while the quote was being found; try again`,
      422: "QUOTE_NOT_FOUND: the article doesn't have the quote",
      429: "RATE_LIMITED",
    },
  },
  updateHighlight: {
    summary: "Change a highlight's note",
    body: HighlightUpdateRequest,
    response: Highlight,
    responseDescription: "Highlight updated",
    errors: {
      400: "INVALID_INPUT: no note, or a note too long",
      404: "Highlight not found",
      429: "RATE_LIMITED",
    },
  },
  deleteHighlight: {
    summary: "Remove a highlight",
    description:
      "A link whose last highlight goes is no longer frozen: Refresh details replaces its saved copy and article again.",
    responseDescription: "Highlight removed",
    errors: { 404: "Highlight not found", 429: "RATE_LIMITED" },
  },
} satisfies ApiOperations;

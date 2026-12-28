import {
  FOLDER_COLORS,
  MAX_FOLDERS_PER_CARD,
} from "@teak/shared/cards/folders";
import {
  HIGHLIGHT_SOURCES,
  highlightLength,
  MAX_HIGHLIGHT_NOTE_CHARS,
  MAX_HIGHLIGHT_QUOTE_CHARS,
  NOTE_TOO_LONG_MESSAGE,
  QUOTE_TOO_LONG_MESSAGE,
} from "@teak/shared/highlights/constants";
import {
  RECENT_TAG_LIMIT,
  TAG_OPERATION_COUNT_LIMIT,
} from "@teak/shared/cards/tags";
import { groupedDigits } from "@teak/shared/utils/groupedDigits";
import { Schema } from "effect";
import { intersect, isProcessing } from "../schema";

export const TagOperation = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literals(["rename", "merge", "delete"]),
  from: Schema.String.annotate({
    description: "The tag being changed, lowercased.",
  }),
  to: Schema.NullOr(Schema.String).annotate({
    description: "The new name (rename) or the tag merged into (merge).",
  }),
  status: Schema.Literals(["running", "completed", "failed"]),
  isProcessing: Schema.optionalKey(isProcessing),
  total: Schema.Finite.annotate({
    description: `Cards carrying the tag when the change started (counted up to ${TAG_OPERATION_COUNT_LIMIT}).`,
  }),
  processed: Schema.Finite.annotate({ description: "Cards looked at so far." }),
  changed: Schema.Finite.annotate({ description: "Cards rewritten so far." }),
  error: Schema.NullOr(Schema.String),
  createdAt: Schema.Finite,
  updatedAt: Schema.Finite,
  completedAt: Schema.NullOr(Schema.Finite),
})
  .annotate({
    description:
      "A library-wide tag change. It rewrites user and AI tags on every card, including cards in Trash and Archive, matching the tag ignoring case.",
  })
  .annotate({ identifier: "TagOperation" });

export const TagOperationStarted = intersect(
  TagOperation,
  Schema.Struct({
    operationId: Schema.String.annotate({
      description: "Poll GET /v1/tags/operations/{operationId}.",
    }),
  })
).annotate({ identifier: "TagOperationStarted" });

export const LatestTagOperation = Schema.Struct({
  operation: Schema.NullOr(TagOperation).annotate({
    description: "null before the first tag change",
  }),
}).annotate({ identifier: "LatestTagOperation" });

export const TagCount = Schema.Struct({
  count: Schema.Finite,
  name: Schema.String,
}).annotate({ identifier: "TagSummary" });

export const TagsResponse = Schema.Struct({
  isComplete: Schema.Boolean.annotate({
    description:
      "False when a very large library reached the listing's read limit and some tags or counts are missing.",
  }),
  items: Schema.Array(TagCount).annotate({
    description:
      "Lowercase tag names on cards outside Trash and Archive, including tags Teak added, with the number of cards that have each. Any name works as the `tag` filter on GET /v1/cards.",
  }),
  recent: Schema.optionalKey(
    Schema.Array(Schema.String).annotate({
      description: `The tags you put on cards last, newest first and as you typed them, at most ${RECENT_TAG_LIMIT}. Tags Teak added are left out until you keep them.`,
    })
  ),
}).annotate({ identifier: "TagsResponse" });

export const Highlight = Schema.Struct({
  id: Schema.String,
  cardId: Schema.String,
  quote: Schema.String.annotate({ description: "The highlighted text." }),
  note: Schema.NullOr(Schema.String),
  anchored: Schema.Boolean.annotate({
    description:
      "False while Teak hasn't found the quote in the card's saved article: an imported highlight waiting for the article, or one the article doesn't have.",
  }),
  source: Schema.Literals(HIGHLIGHT_SOURCES).annotate({
    description:
      "Where it was made: in Teak's reader, through this API, or by an import. Clients should accept values they don't know.",
  }),
  createdAt: Schema.Finite,
  updatedAt: Schema.Finite,
  articleKey: Schema.NullOr(Schema.String).annotate({
    description:
      "The saved article `start` and `end` count in; null until the highlight is anchored. A highlight made with offsets sends it back.",
  }),
  start: Schema.NullOr(Schema.Finite.check(Schema.isInt())).annotate({
    description:
      "Where the quote starts in the article's reader text, in UTF-16 code units; null while unanchored.",
  }),
  end: Schema.NullOr(Schema.Finite.check(Schema.isInt())).annotate({
    description: "Where the quote ends (exclusive); null while unanchored.",
  }),
  prefix: Schema.NullOr(Schema.String).annotate({
    description:
      "A few characters just before the quote, to find it again in a changed article.",
  }),
  suffix: Schema.NullOr(Schema.String).annotate({
    description: "A few characters just after the quote.",
  }),
})
  .annotate({
    description:
      "A passage highlighted in a link's article, with an optional note.",
  })
  .annotate({ identifier: "Highlight" });

export const HighlightCreated = intersect(
  Highlight,
  Schema.Struct({
    merged: Schema.Boolean.annotate({
      description:
        "True when the passage overlapped highlights and merged with them into this one.",
    }),
  })
).annotate({ identifier: "HighlightCreated" });

export const HighlightList = Schema.Struct({ items: Schema.Array(Highlight) });

const SEND_OBJECT = "Send a JSON object";
const SPAN_TOGETHER = "Send `articleKey`, `start` and `end` together";

/** A note: at most `MAX_HIGHLIGHT_NOTE_CHARS`, counted trimmed. */
const noteLength = Schema.makeFilter<string>((note) =>
  highlightLength(note.trim()) <= MAX_HIGHLIGHT_NOTE_CHARS
    ? undefined
    : NOTE_TOO_LONG_MESSAGE
);

/** Optional text the vault takes as left out when it is `null`. */
const optionalText = (
  name: string,
  description: string,
  check?: typeof noteLength
) => {
  const text = Schema.String.annotate({ description });
  return Schema.optionalKey(
    (check ? text.check(check) : text).annotate({
      refusal: `\`${name}\` must be a string`,
      bodyReading: { null: "absent" },
    })
  );
};

const offset = (description: string) =>
  Schema.optionalKey(
    Schema.Finite.check(Schema.isInt()).annotate({
      description,
      refusal: SPAN_TOGETHER,
    })
  );

export const HighlightCreateRequest = Schema.Struct({
  quote: Schema.String.annotate({
    description: `Text from the card's article, at most ${groupedDigits(MAX_HIGHLIGHT_QUOTE_CHARS)} characters. Whitespace, curly quotes, dash styles and case don't need to match.`,
  })
    .check(
      Schema.makeFilter((quote) =>
        quote.trim() ? undefined : "`quote` must be the text to highlight"
      ),
      Schema.makeFilter((quote) =>
        highlightLength(quote.trim()) <= MAX_HIGHLIGHT_QUOTE_CHARS
          ? undefined
          : QUOTE_TOO_LONG_MESSAGE
      )
    )
    .annotate({
      refusal: "`quote` must be the text to highlight",
    }),
  note: optionalText(
    "note",
    `At most ${groupedDigits(MAX_HIGHLIGHT_NOTE_CHARS)} characters.`,
    noteLength
  ),
  prefix: optionalText(
    "prefix",
    "Text just before the quote, to pick one of its repeats. Without it, or `suffix`, the first match is highlighted."
  ),
  suffix: optionalText(
    "suffix",
    "Text just after the quote, to pick one of its repeats."
  ),
  articleKey: optionalText(
    "articleKey",
    "With `start` and `end`: the saved article the offsets count in, as an anchored highlight's `articleKey` names it. Send all three to highlight exactly that span instead of searching for the quote; a card whose article changed since answers CONFLICT."
  ),
  start: offset(
    "Where the quote starts in the article's reader text, in UTF-16 code units. `end - start` must be the quote's length."
  ),
  end: offset("Where the quote ends (exclusive)."),
})
  .check(
    Schema.makeFilter((body) => {
      const sent = [body.articleKey, body.start, body.end].filter(
        (field) => field !== undefined
      ).length;
      return sent === 0 || (sent === 3 && body.articleKey !== "")
        ? undefined
        : SPAN_TOGETHER;
    })
  )
  .annotate({
    identifier: "HighlightCreateRequest",
    refusal: SEND_OBJECT,
    bodyReading: { excess: "ignore" },
  });

export const HighlightUpdateRequest = Schema.Struct({
  note: Schema.NullOr(Schema.String)
    .annotate({
      description: `The new note, at most ${groupedDigits(MAX_HIGHLIGHT_NOTE_CHARS)} characters, or null to clear it.`,
    })
    .check(
      Schema.makeFilter((note) =>
        note === null ||
        highlightLength(note.trim()) <= MAX_HIGHLIGHT_NOTE_CHARS
          ? undefined
          : NOTE_TOO_LONG_MESSAGE
      )
    )
    .annotate({
      refusal: "`note` must be a string, or null to clear it",
    }),
}).annotate({
  identifier: "HighlightUpdateRequest",
  refusal: SEND_OBJECT,
  bodyReading: { excess: "ignore" },
});

export const FolderRules = Schema.Struct({
  autoTags: Schema.Array(Schema.String).annotate({
    description:
      "Tags every card that joins the folder gets, however it joins. They stay when the card leaves.",
  }),
  autoFile: Schema.NullOr(
    Schema.Struct({ query: Schema.String, enabled: Schema.Boolean })
  ).annotate({
    description:
      "A search that files matching cards into the folder once their AI tags are written; null when the folder has none.",
  }),
}).annotate({ identifier: "FolderRules" });

export const Folder = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  color: Schema.NullOr(Schema.Literals(FOLDER_COLORS)),
  kind: Schema.Literals(["manual", "smart"]).annotate({
    description:
      "`manual` folders hold the cards put in them; `smart` folders show the cards that match their `query` when listed.",
  }),
  query: Schema.NullOr(Schema.String).annotate({
    description:
      "A smart folder's search (the same grammar as `q`), written the canonical way; null for a manual folder.",
  }),
  cardCount: Schema.NullOr(Schema.Finite).annotate({
    description:
      "Cards in a manual folder that are not archived or in Trash; null for a smart folder, whose cards are found when listed.",
  }),
  rules: Schema.NullOr(FolderRules).annotate({
    description: "A manual folder's rules; null for a smart folder.",
  }),
  ruleRunId: Schema.NullOr(Schema.String).annotate({
    description:
      "The folder's latest rule run, which saving its rules starts. Follow it with getFolderRuleRun.",
  }),
  createdAt: Schema.Finite,
  updatedAt: Schema.Finite,
}).annotate({ identifier: "Folder" });

export const FolderList = Schema.Struct({ items: Schema.Array(Folder) });

export const FolderRuleRun = Schema.Struct({
  id: Schema.String,
  folderId: Schema.String,
  status: Schema.Literals([
    "running",
    "done",
    "undoing",
    "undone",
    "superseded",
  ]),
  isProcessing: Schema.optionalKey(isProcessing),
  filedCount: Schema.Finite.annotate({
    description: "Cards the run filed into the folder.",
  }),
  taggedCount: Schema.Finite.annotate({
    description: "Cards the run added tags to.",
  }),
  changedCount: Schema.Finite.annotate({
    description:
      "Cards the run filed or tagged, each counted once: what undoing it takes back.",
  }),
  canUndo: Schema.Boolean,
  createdAt: Schema.Finite,
  completedAt: Schema.NullOr(Schema.Finite),
})
  .annotate({
    description:
      "A pass of a folder's rules over the cards already in the library. It can be undone for 24 hours.",
  })
  .annotate({ identifier: "FolderRuleRun" });

export const FolderCardsResult = Schema.Struct({
  updatedIds: Schema.Array(Schema.String),
  failedIds: Schema.Array(Schema.String).annotate({
    description:
      "Cards left unchanged: missing, another account's, or (when adding) already in the most folders a card can be in.",
  }),
  folderLimitIds: Schema.Array(Schema.String).annotate({
    description: `Failed cards that are already in ${MAX_FOLDERS_PER_CARD} folders.`,
  }),
}).annotate({ identifier: "FolderCardsResult" });

export const ExportJob = Schema.Struct({
  id: Schema.String,
  status: Schema.Literals([
    "pending",
    "running",
    "ready",
    "failed",
    "canceled",
    "expired",
  ]),
  isProcessing: Schema.optionalKey(isProcessing),
  stage: Schema.optionalKey(
    Schema.NullOr(Schema.Literals(["snapshotting", "archiving"]))
  ),
  processedCount: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
  cardCount: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
  filesIncluded: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
  filesOmitted: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
  sizeBytes: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
  failureClass: Schema.optionalKey(Schema.NullOr(Schema.String)),
  createdAt: Schema.Finite,
  updatedAt: Schema.Finite,
  completedAt: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
  expiresAt: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
  downloadUrl: Schema.NullOr(Schema.String).annotate({
    description:
      "Short-lived signed URL for the ZIP, present while the export is ready and not expired.",
  }),
}).annotate({ identifier: "ExportJob" });

export const ExportStarted = Schema.Struct({ job: ExportJob });

export const LatestExport = Schema.Struct({
  job: Schema.NullOr(ExportJob),
  canStartNew: Schema.Boolean,
  nextAvailableAt: Schema.NullOr(Schema.Finite).annotate({
    description: "When the next export can start, or null if one can start now",
  }),
});

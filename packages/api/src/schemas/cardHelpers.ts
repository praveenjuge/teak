import { cardTypes } from "@teak/shared/constants";
import { CARD_LIST_SORTS } from "@teak/shared/search/sort";
import { Schema } from "effect";
import { SEARCH_MODES } from "../contract";
import { isProcessing, looseStruct, strictStruct } from "../schema";

const cardType = Schema.Literals(cardTypes);

export const VaultSetup = Schema.Struct({
  status: Schema.Literals(["running", "ready"]).annotate({
    description: "`running` while a new account's sample cards are added",
  }),
  isProcessing: Schema.optionalKey(isProcessing),
  startedAt: Schema.NullOr(Schema.Finite).annotate({
    description: "When the setup started (Unix ms); null once it's ready",
  }),
});

export const TrashCount = Schema.Struct({
  count: Schema.Finite.check(Schema.isInt()),
  more: Schema.Boolean.annotate({
    description: "More trashed cards than one count reads",
  }),
});

export const TopSites = Schema.Struct({
  items: Schema.Array(
    Schema.Struct({
      host: Schema.String,
      label: Schema.String,
      count: Schema.Finite.check(Schema.isInt()),
    })
  ),
});

export const HiddenCards = Schema.Struct({
  hidden: Schema.Boolean.annotate({
    description: "Whether the empty view hides cards, such as archived ones",
  }),
});

export const CardLinkSuggestions = Schema.Struct({
  items: Schema.Array(
    Schema.Struct({ id: Schema.String, title: Schema.String, type: cardType })
  ),
});

export const CardLinkTargets = Schema.Struct({
  items: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      missing: Schema.Boolean,
      title: Schema.NullOr(Schema.String),
      type: Schema.NullOr(cardType),
    })
  ),
});

export const CardBacklinks = Schema.Struct({
  items: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      title: Schema.NullOr(Schema.String),
      type: cardType,
    })
  ),
  hasMore: Schema.Boolean,
});

export const MediaUrl = Schema.Struct({ url: Schema.NullOr(Schema.String) });

export const RefreshMediaUrlRequest = strictStruct({
  key: Schema.optionalKey(
    Schema.String.annotate({ description: "The storage key of the file" })
  ),
  url: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "Instead of `key`: the card's link that stopped working, such as an expired `thumbnailUrl`. An image link's size is kept unless `rendition` says otherwise.",
    })
  ),
  rendition: Schema.optionalKey(
    Schema.Literals(["tiny", "compact", "grid", "detail"])
  ),
}).check(
  Schema.makeFilter(
    (body) => Boolean(body.key) !== Boolean(body.url) || "Send `key` or `url`"
  )
);

/**
 * What the library grid shows: its search box, filters and view. The grid
 * reads pages of these (`listLibraryCards`) and asks Teak to look them up by
 * meaning (`requestLibraryMeaning`) or score the best matches
 * (`requestLibraryRelevance`) while the words match at once.
 */
export const LibrarySearch = strictStruct({
  q: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "The search box: words, `#tags`, qualifiers like `is:pinned`, and the commands Teak's search box understands",
    })
  ),
  type: Schema.optionalKey(
    Schema.Array(cardType).annotate({
      description: "Card types to match; any of them",
    })
  ),
  favorited: Schema.optionalKey(
    Schema.Boolean.annotate({ description: "Only favorites when true" })
  ),
  trashed: Schema.optionalKey(
    Schema.Boolean.annotate({ description: "Only cards in Trash when true" })
  ),
  archived: Schema.optionalKey(
    Schema.Literals(["exclude", "only"]).annotate({
      description: "Archived cards: left out (default) or only them",
    })
  ),
  style: Schema.optionalKey(
    Schema.Array(Schema.String).annotate({
      description: "Visual styles; any of them",
    })
  ),
  hue: Schema.optionalKey(
    Schema.Array(Schema.String).annotate({
      description: "Color hues; any of them",
    })
  ),
  hex: Schema.optionalKey(
    Schema.Array(Schema.String).annotate({
      description: "Colors by hex; any of them",
    })
  ),
  savedFrom: Schema.optionalKey(
    Schema.Finite.annotate({
      description:
        "With `savedTo`: only cards saved at or after this (Unix ms)",
    })
  ),
  savedTo: Schema.optionalKey(
    Schema.Finite.annotate({
      description: "With `savedFrom`: only cards saved before this (Unix ms)",
    })
  ),
  sort: Schema.optionalKey(
    Schema.Literals(CARD_LIST_SORTS).annotate({
      description: "As `listCards` sorts",
    })
  ),
  shuffleSeed: Schema.optionalKey(
    Schema.Finite.check(Schema.isInt()).annotate({
      description: "With `sort=shuffle`: the order to shuffle in",
    })
  ),
  folder: Schema.optionalKey(
    Schema.String.annotate({ description: "A folder ID: only its cards" })
  ),
  folderQuery: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "With a smart `folder`: the folder's search as the grid has it, combined with `q`",
    })
  ),
  tag: Schema.optionalKey(
    Schema.String.annotate({ description: "Only cards with this tag" })
  ),
  mode: Schema.optionalKey(
    Schema.Literals(SEARCH_MODES).annotate({
      description: "How `q` finds cards, as on `listCards`",
    })
  ),
  excludePinned: Schema.optionalKey(
    Schema.Boolean.annotate({
      description: "Leave out pinned cards, which the grid shows above itself",
    })
  ),
});

const {
  excludePinned: _excludePinned,
  shuffleSeed: _shuffleSeed,
  sort: _sort,
  archived: _archived,
  trashed: _trashed,
  ...revisitView
} = LibrarySearch.fields;

/** The view a Revisit deck is dealt from, and what to deal. */
export const RevisitDeckRequest = strictStruct({
  ...revisitView,
  timeZone: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "The person's time zone, such as `Asia/Kolkata`: a new deck starts at their midnight. UTC when left out or unknown.",
    })
  ),
  seen: Schema.optionalKey(
    Schema.Array(Schema.String).annotate({
      description:
        "Card IDs this app has shown already, so a keep still on its way isn't dealt again",
    })
  ),
  startOver: Schema.optionalKey(
    Schema.Boolean.annotate({
      description: "Deal the view again from the start, kept cards included",
    })
  ),
});

export const RecordRevisitedRequest = strictStruct({
  kept: Schema.Boolean.annotate({
    description: "False takes back a keep, for Undo",
  }),
});

export const LibraryMeaningRequest = strictStruct({
  q: Schema.String.annotate({ description: "The search box" }),
  folder: Schema.optionalKey(
    Schema.String.annotate({ description: "A folder ID" })
  ),
  folderQuery: Schema.optionalKey(
    Schema.String.annotate({ description: "A smart folder's search" })
  ),
});

export const LibrarySearchOutcome = Schema.Struct({
  outcome: Schema.Literals([
    "ok",
    "skipped",
    "pending",
    "rate_limited",
    "unavailable",
    "anchor_unavailable",
  ]).annotate({
    description:
      "`ok` when the results are ready for the next read of `listLibraryCards`; `skipped` when there was nothing to look up",
  }),
});

export const SimilarSummary = Schema.Struct({
  status: Schema.Literals(["ok", "pending", "unavailable"]),
  isProcessing: Schema.optionalKey(isProcessing),
  title: Schema.optionalKey(Schema.String),
});

export const UndoThumbnailRequest = strictStruct({ changeId: Schema.String });

export const UndoThumbnail = looseStruct({
  status: Schema.Literals(["restored", "expired"]),
});

export const LinkCheck = Schema.Struct({
  check: Schema.NullOr(
    Schema.Struct({ checkedAt: Schema.Finite, outcome: Schema.Literal("dead") })
  ),
});

const linkOutcome = Schema.Literals([
  "alive",
  "dead",
  "unsure",
  "cached_alive",
  "cached_dead",
]).annotate({
  description: "What the check found; `cached_` ones reused a recent check",
});

const checkReason = Schema.optionalKey(
  Schema.String.annotate({
    description: "A short code for why the link looked dead or unsure",
  })
);

export const LinkOpenTarget = Schema.Union([
  Schema.Struct({ target: Schema.Literal("unavailable") }),
  Schema.Struct({
    target: Schema.Literal("original"),
    url: Schema.String,
    outcome: Schema.optionalKey(linkOutcome),
    reason: checkReason,
  }),
  Schema.Struct({
    target: Schema.Literal("archive"),
    url: Schema.String.annotate({ description: "The original link" }),
    archiveUrl: Schema.optionalKey(
      Schema.String.annotate({
        description: "The saved copy, when the archive has a page to open",
      })
    ),
    capturedAt: Schema.Finite.annotate({
      description: "When the copy was saved (Unix ms)",
    }),
    kind: Schema.Literals(["full", "text_only"]),
    outcome: linkOutcome,
    reason: checkReason,
    sourceHost: Schema.optionalKey(Schema.String),
  }),
]);

export const StartLinkPasteRequest = strictStruct({
  urls: Schema.Array(Schema.String),
});

export const LinkPasteStarted = Schema.Struct({ id: Schema.String });

export const LinkPaste = Schema.Struct({
  status: Schema.Literals(["running", "done", "failed", "stopped_at_limit"]),
  isProcessing: Schema.optionalKey(isProcessing),
  total: Schema.Finite.check(Schema.isInt()),
  processed: Schema.Finite.check(Schema.isInt()),
  created: Schema.Finite.check(Schema.isInt()),
  resaved: Schema.Finite.check(Schema.isInt()),
  failed: Schema.Finite.check(Schema.isInt()),
  omittedOverLimit: Schema.Finite.check(Schema.isInt()).annotate({
    description: "Links left out past the most one paste takes",
  }),
  omittedRepeats: Schema.Finite.check(Schema.isInt()).annotate({
    description: "Links left out because the paste had them already",
  }),
});

import { Schema } from "effect";
import { strictStruct } from "../schema";

// What Teak's apps send and get back organizing cards beyond the public
// folder and tag operations: a smart folder's preview, a card's folders, and
// the tag summary. All are `access: "session"`.

export const RulePreview = Schema.Union([
  Schema.Struct({
    matches: Schema.Finite.check(Schema.isInt()),
    capped: Schema.Boolean.annotate({
      description: "More cards match than were counted",
    }),
  }),
  Schema.Struct({ error: Schema.String }),
]);

export const SetCardFoldersRequest = strictStruct({
  folderIds: Schema.Array(Schema.String),
});

export const CardFolders = Schema.Struct({
  folderIds: Schema.Array(Schema.String),
});

export const TagSummary = Schema.Struct({
  summary: Schema.NullOr(
    Schema.Struct({
      items: Schema.Array(
        Schema.Struct({
          name: Schema.String,
          count: Schema.Finite.check(Schema.isInt()),
          label: Schema.optionalKey(
            Schema.String.annotate({
              description:
                "How the tag was last typed, when that differs from `name`",
            })
          ),
        })
      ),
      isComplete: Schema.Boolean,
      computedAt: Schema.Finite,
      isRefreshing: Schema.Boolean,
    })
  ).annotate({ description: "null until Teak has counted the tags once" }),
});

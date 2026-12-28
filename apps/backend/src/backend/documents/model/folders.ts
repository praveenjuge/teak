import { Schema } from "effect";
import { IdOf } from "./ids";

// Folders, the cards in them, and the runs of their rules.

export const folders = Schema.Struct({
  id: IdOf("folders"),
  creationTime: Schema.Number,
  query: Schema.optional(Schema.String),
  color: Schema.optional(
    Schema.Literals([
      "gray",
      "red",
      "orange",
      "amber",
      "green",
      "teal",
      "blue",
      "violet",
      "pink",
    ])
  ),
  autoTags: Schema.optional(Schema.Array(Schema.String)),
  autoFileQuery: Schema.optional(Schema.String),
  autoFilePaused: Schema.optional(Schema.Literal(true)),
  hasRules: Schema.optional(Schema.Literal(true)),
  ruleRunId: Schema.optional(IdOf("folderRuleRuns")),
  deletingAt: Schema.optional(Schema.Number),
  name: Schema.String,
  updatedAt: Schema.Number,
  kind: Schema.Literals(["manual", "smart"]),
  createdAt: Schema.Number,
  nameKey: Schema.String,
});

export const folderCards = Schema.Struct({
  id: IdOf("folderCards"),
  creationTime: Schema.Number,
  isDeleted: Schema.optional(Schema.Literal(true)),
  isArchived: Schema.optional(Schema.Literal(true)),
  type: Schema.Literals([
    "text",
    "link",
    "image",
    "video",
    "audio",
    "document",
    "palette",
    "quote",
  ]),
  cardId: IdOf("cards"),
  folderId: IdOf("folders"),
  cardCreatedAt: Schema.Number,
  cardSavedAt: Schema.Number,
  addedAt: Schema.Number,
});

export const folderRuleRuns = Schema.Struct({
  id: IdOf("folderRuleRuns"),
  creationTime: Schema.Number,
  completedAt: Schema.optional(Schema.Number),
  cursor: Schema.optional(Schema.String),
  changedCount: Schema.optional(Schema.Number),
  expiresAt: Schema.Number,
  status: Schema.Literals([
    "done",
    "running",
    "undoing",
    "undone",
    "superseded",
  ]),
  updatedAt: Schema.Number,
  createdAt: Schema.Number,
  folderId: IdOf("folders"),
  phase: Schema.Literals(["tag", "file", "undo"]),
  filedCount: Schema.Number,
  taggedCount: Schema.Number,
});

export const folderRuleApplications = Schema.Struct({
  id: IdOf("folderRuleApplications"),
  creationTime: Schema.Number,
  filed: Schema.optional(Schema.Literal(true)),
  cardId: IdOf("cards"),
  folderId: IdOf("folders"),
  tagKeys: Schema.Array(Schema.String),
});

export const folderRuleRunChanges = Schema.Struct({
  id: IdOf("folderRuleRunChanges"),
  creationTime: Schema.Number,
  filed: Schema.optional(Schema.Literal(true)),
  cardId: IdOf("cards"),
  runId: IdOf("folderRuleRuns"),
  addedTags: Schema.Array(Schema.String),
});

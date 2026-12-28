import { Schema } from "effect";
import { IdOf } from "./ids";

// What finding a card needs: its search rows, embeddings and kept rankings.

export const cardSearchDocuments = Schema.Struct({
  id: IdOf("cardSearchDocuments"),
  creationTime: Schema.Number,
  urlHost: Schema.optional(Schema.String),
  isFavorited: Schema.optional(Schema.Boolean),
  isDeleted: Schema.optional(Schema.Boolean),
  isArchived: Schema.optional(Schema.Literal(true)),
  isHidden: Schema.optional(Schema.Literal(true)),
  ocrText: Schema.optional(Schema.String),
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
  cardCreatedAt: Schema.Number,
  cardSavedAt: Schema.Number,
  searchableText: Schema.String,
  sourceUpdatedAt: Schema.Number,
  cardCreationTime: Schema.Number,
});

export const cardSearchTags = Schema.Struct({
  id: IdOf("cardSearchTags"),
  creationTime: Schema.Number,
  label: Schema.optional(Schema.String),
  isFavorited: Schema.optional(Schema.Boolean),
  isDeleted: Schema.optional(Schema.Boolean),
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
  tag: Schema.String,
  cardCreatedAt: Schema.Number,
  cardSavedAt: Schema.Number,
  sourceUpdatedAt: Schema.Number,
});

export const cardEmbeddings = Schema.Struct({
  id: IdOf("cardEmbeddings"),
  creationTime: Schema.Number,
  attempts: Schema.optional(Schema.Number),
  shard: Schema.optional(Schema.Number),
  namespace: Schema.optional(Schema.String),
  hash: Schema.optional(Schema.String),
  embeddedAt: Schema.optional(Schema.Number),
  dueAt: Schema.optional(Schema.Number),
  lastError: Schema.optional(Schema.String),
  pendingVectorDeleteAt: Schema.optional(Schema.Number),
  leaseUntil: Schema.optional(Schema.Number),
  cardId: IdOf("cards"),
});

export const searchRelevanceResults = Schema.Struct({
  id: IdOf("searchRelevanceResults"),
  creationTime: Schema.Number,
  expiresAt: Schema.Number,
  createdAt: Schema.Number,
  key: Schema.String,
  scores: Schema.Array(
    Schema.Struct({
      cardId: IdOf("cards"),
      score: Schema.Number,
      cardUpdatedAt: Schema.Number,
    })
  ),
});

export const semanticSearchResults = Schema.Struct({
  id: IdOf("semanticSearchResults"),
  creationTime: Schema.Number,
  status: Schema.optional(Schema.Literal("pending")),
  expiresAt: Schema.Number,
  createdAt: Schema.Number,
  key: Schema.String,
  ranking: Schema.Array(
    Schema.Struct({
      cardId: IdOf("cards"),
      score: Schema.Number,
    })
  ),
});

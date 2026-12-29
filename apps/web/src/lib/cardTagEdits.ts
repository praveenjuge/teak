import { Schema } from "effect";
import { RemoveAiTag, SetCardTags, TellAlreadyTagged } from "./cardTagCommands";
import { addTagToCard, findTag, tagsWithout } from "./cardTags";

const Tags = Schema.Array(Schema.String);

/** The card whose tags are edited, for a component's `props`. */
export const TaggedCard = Schema.Struct({
  aiTags: Tags,
  id: Schema.String,
  isHidden: Schema.Boolean,
  tags: Tags,
});
type TaggedCard = typeof TaggedCard.Type;

/** What a component that edits one card's tags remembers. */
export const TagEdits = Schema.Struct({
  error: Schema.NullOr(Schema.String),
  input: Schema.String,
  /** The tags last sent, until they are answered. */
  pending: Schema.NullOr(Tags),
});
type TagEdits = typeof TagEdits.Type;

export const noTagEdits: TagEdits = { error: null, input: "", pending: null };

const sameTags = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((tag, index) => tag === b[index]);

// Quick edits build on each other, not on the tags the card shows: a read that
// began before them can bring its old ones back.
const current = (card: TaggedCard, edits: TagEdits) =>
  edits.pending ?? card.tags;

const setTags = (
  card: TaggedCard,
  tags: readonly string[],
  hiddenBy: string | null = null
) => SetCardTags.make({ cardId: card.id, hiddenBy, tags: [...tags] });

/** Adds what is typed, or says why it can't. */
export const addTypedTag = (card: TaggedCard, edits: TagEdits) => {
  const result = addTagToCard(
    { ...card, tags: current(card, edits) },
    edits.input
  );
  switch (result.kind) {
    case "exists":
      return {
        command: TellAlreadyTagged.make({ tag: result.existing }),
        edits: { ...edits, error: null, input: "" },
      };
    case "invalid":
      return { command: null, edits: { ...edits, error: result.message } };
    case "add":
      return {
        command: setTags(card, result.tags, result.hides ? result.tag : null),
        edits: { error: null, input: "", pending: result.tags },
      };
    default:
      return { command: null, edits };
  }
};

/** Makes one of Teak's tags the card's own. */
export const keepAiTag = (card: TaggedCard, edits: TagEdits, tag: string) => {
  const tags = current(card, edits);
  if (findTag(tags, tag)) {
    return { command: null, edits };
  }
  const pending = [...tags, tag];
  return { command: setTags(card, pending), edits: { ...edits, pending } };
};

export const removeTag = (
  card: TaggedCard,
  edits: TagEdits,
  { ai, tag }: { ai: boolean; tag: string }
) => {
  if (ai) {
    return { command: RemoveAiTag.make({ cardId: card.id, tag }), edits };
  }
  const pending = tagsWithout(current(card, edits), [tag]);
  return {
    command: setTags(card, pending),
    edits: { ...edits, error: null, pending },
  };
};

/** After a write is answered, the card has its tags, unless a later one waits. */
export const afterSentTags = (
  edits: TagEdits,
  { tags }: { tags: readonly string[] }
): TagEdits =>
  edits.pending && sameTags(edits.pending, tags)
    ? { ...edits, pending: null }
    : edits;

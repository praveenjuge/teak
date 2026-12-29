import { Schema } from "effect";
import type { ClientCard } from "@/lib/cardTypes";

/** The card's texts that can be written in its dialog. */
export const TextField = Schema.Literals(["content", "metadataTitle", "notes"]);
export type TextField = typeof TextField.Type;

export const TextUpdate = Schema.Struct({
  field: TextField,
  value: Schema.String,
});
export type TextUpdate = typeof TextUpdate.Type;

const Values = Schema.Struct({
  content: Schema.optional(Schema.String),
  metadataTitle: Schema.optional(Schema.String),
  notes: Schema.optional(Schema.String),
});

/** What was written in the open card, and how saving it goes. */
export const CardEdits = Schema.Struct({
  /** A save has just worked, and says so for a moment. */
  confirmed: Schema.Boolean,
  failed: Schema.Boolean,
  pending: Values,
  /** Values the server has, until the card read from it has them too. */
  saved: Values,
  /** Saves on their way, an earlier card's included. */
  saving: Schema.Finite,
  /** What the open card's saves on their way will leave the server with. */
  sending: Values,
});
export type CardEdits = typeof CardEdits.Type;

export const NO_EDITS: CardEdits = {
  confirmed: false,
  failed: false,
  pending: {},
  saved: {},
  saving: 0,
  sending: {},
};

export type CardSaveState = "idle" | "unsaved" | "saving" | "saved" | "error";

type Texts = Partial<Record<TextField, string | null | undefined>>;

/**
 * A note or quote with nothing in it isn't saved, as the composer won't
 * create one: the card keeps the content it last saved.
 */
const isBlankRequiredField = (field: TextField, value: string) =>
  field !== "notes" && !value.trim();

/**
 * The edits still to send: what differs from the last value the server has or
 * is being sent. The card can be behind both, so an undo back to the text it
 * still holds is an edit too.
 */
export const unsavedUpdates = (
  card: Texts | null | undefined,
  { pending, saved, sending }: Pick<CardEdits, "pending" | "saved" | "sending">
): TextUpdate[] =>
  card
    ? TextField.literals.flatMap((field) => {
        const value = pending[field];
        return value === undefined ||
          isBlankRequiredField(field, value) ||
          value === (sending[field] ?? saved[field] ?? card[field] ?? "")
          ? []
          : [{ field, value }];
      })
    : [];

/** A field's text as it is written now. */
export const textOf = (
  card: Texts | null | undefined,
  { pending }: Pick<CardEdits, "pending">,
  field: TextField
): string | undefined => pending[field] ?? card?.[field] ?? undefined;

export const withEdit = (
  edits: CardEdits,
  field: TextField,
  value: string | undefined
): CardEdits => ({ ...edits, pending: { ...edits.pending, [field]: value } });

/** Lets go of the edits that `card`, just read, already has. */
export const caughtUp = (card: Texts, edits: CardEdits): CardEdits => {
  const same = TextField.literals.filter(
    (field) =>
      edits.saved[field] !== undefined &&
      (card[field] ?? "") === edits.saved[field]
  );
  if (same.length === 0) {
    return edits;
  }
  const pending = { ...edits.pending };
  const saved = { ...edits.saved };
  for (const field of same) {
    saved[field] = undefined;
    if ((pending[field] ?? "") === (card[field] ?? "")) {
      pending[field] = undefined;
    }
  }
  return { ...edits, pending, saved };
};

const valuesOf = (updates: readonly TextUpdate[]) =>
  Object.fromEntries(updates.map(({ field, value }) => [field, value]));

export const saveStarted = (
  edits: CardEdits,
  updates: readonly TextUpdate[]
): CardEdits => ({
  ...edits,
  failed: false,
  saving: edits.saving + 1,
  sending: { ...edits.sending, ...valuesOf(updates) },
});

/** Puts back what couldn't be saved, under anything written since. */
export const withRefused = (
  edits: CardEdits,
  refused: readonly TextUpdate[]
): CardEdits => {
  const pending = { ...edits.pending };
  for (const { field, value } of refused) {
    pending[field] ??= value;
  }
  return { ...edits, failed: edits.failed || refused.length > 0, pending };
};

/**
 * `sent` is what the server took and `refused` what it didn't; `current` that
 * the card is still open.
 */
export const saveEnded = (
  edits: CardEdits,
  {
    current,
    failed,
    refused,
    sent,
  }: {
    current: boolean;
    failed: boolean;
    refused: readonly TextUpdate[];
    sent: readonly TextUpdate[];
  }
): CardEdits => {
  const ended = { ...edits, saving: edits.saving - 1 };
  if (!current) {
    return ended;
  }
  const sending = { ...edits.sending };
  for (const { field, value } of [...sent, ...refused]) {
    // A later save of the same text may still be on its way.
    if (sending[field] === value) {
      sending[field] = undefined;
    }
  }
  return withRefused(
    {
      ...ended,
      confirmed: !failed,
      failed,
      saved: { ...edits.saved, ...valuesOf(sent) },
      sending,
    },
    refused
  );
};

export const saveStateOf = (
  card: ClientCard | null | undefined,
  edits: CardEdits
): CardSaveState => {
  if (edits.saving > 0) {
    return "saving";
  }
  if (edits.failed) {
    return "error";
  }
  if (unsavedUpdates(card, edits).length > 0) {
    return "unsaved";
  }
  return edits.confirmed ? "saved" : "idle";
};

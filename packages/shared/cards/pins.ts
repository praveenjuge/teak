export const MAX_PINNED_CARDS = 12;

export const PIN_ERROR_CODES = {
  PIN_LIMIT_REACHED: "PIN_LIMIT_REACHED",
} as const;

export const PIN_ERROR_MESSAGES = {
  ARCHIVED: "Archived cards and cards in Trash can't be pinned",
  ORDER_MISMATCH:
    "List every pinned card exactly once, in the order you want them",
  PIN_LIMIT_REACHED: `You can pin up to ${MAX_PINNED_CARDS} cards. Unpin one first.`,
} as const;

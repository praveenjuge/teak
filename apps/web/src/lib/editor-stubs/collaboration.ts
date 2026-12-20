import type { Transaction } from "@tiptap/pm/state";

/**
 * Stand-in for `@tiptap/extension-collaboration` (see vite.config.ts and
 * `yTiptap.ts`): no transaction comes from Yjs, since Teak's editor never
 * collaborates in real time.
 */
export const isChangeOrigin = (_transaction: Transaction) => false;

import type { NoteState } from "./edits";
import type { Blocks } from "./note";

/** The note's earlier and undone states. */
export interface History {
  /** What the last step was, while more of the same still joins it. */
  readonly open: { readonly at: number; readonly kind: string } | null;
  readonly redo: readonly NoteState[];
  readonly undo: readonly NoteState[];
}

export const NO_HISTORY: History = { open: null, redo: [], undo: [] };

/** Typing without a pause this long is one step. */
const STEP_MS = 500;
const MAX_STEPS = 200;

export const recorded = (
  history: History,
  before: NoteState,
  kind: string | null,
  at: number
): History => {
  const joins =
    kind !== null &&
    history.open?.kind === kind &&
    at - history.open.at < STEP_MS;
  return {
    open: kind === null ? null : { at, kind },
    redo: [],
    undo: joins ? history.undo : [...history.undo.slice(1 - MAX_STEPS), before],
  };
};

/** Steps back, or forward again; null when there is nowhere to go. */
export const stepped = (
  history: History,
  now: NoteState,
  back: boolean
): readonly [History, NoteState] | null => {
  const from = back ? history.undo : history.redo;
  const to = back ? history.redo : history.undo;
  const index = from.findLastIndex(({ blocks }) => blocks !== now.blocks);
  if (index < 0) {
    return null;
  }
  const rest = from.slice(0, index);
  const other = [...to, now];
  return [
    { open: null, redo: back ? other : rest, undo: back ? rest : other },
    { ...from[index], marks: null },
  ];
};

/** The run of blocks that differ, once those alike at both ends are left out. */
export const changedRun = (
  before: Blocks,
  after: Blocks,
  isSame: (one: Blocks[number], other: Blocks[number]) => boolean = (a, b) =>
    a === b
) => {
  const shorter = Math.min(before.length, after.length);
  let start = 0;
  while (start < shorter && isSame(before[start], after[start])) {
    start += 1;
  }
  let end = 0;
  while (
    end < shorter - start &&
    isSame(before[before.length - 1 - end], after[after.length - 1 - end])
  ) {
    end += 1;
  }
  return { end, start };
};

/**
 * Steps made before the note changed elsewhere, with that change in them:
 * undoing mine must not undo theirs. A step it can't be put into goes, with
 * all beyond it.
 */
export const rebased = (
  history: History,
  before: Blocks,
  after: Blocks
): History => {
  const { end, start } = changedRun(before, after);
  const theirs = after.slice(start, after.length - end);
  const replaced = before.slice(start, before.length - end);
  const above = before[start - 1];
  const rebase = (state: NoteState): NoteState | null => {
    const { blocks } = state;
    const at = blocks.findIndex(({ id }) => id === (replaced[0] ?? above)?.id);
    const gap = above ? at + 1 : 0;
    const from = replaced.length > 0 ? at : gap;
    if (
      (at < 0 && (replaced.length > 0 || above)) ||
      !replaced.every(({ id }, index) => blocks[from + index]?.id === id)
    ) {
      return null;
    }
    const next = blocks.toSpliced(from, replaced.length, ...theirs);
    return { ...state, blocks: next };
  };
  const kept = (states: readonly NoteState[]) => {
    const steps: NoteState[] = [];
    for (const state of states.toReversed()) {
      const step = rebase(state);
      if (!step) {
        break;
      }
      steps.unshift(step);
    }
    return steps;
  };
  return { open: null, redo: kept(history.redo), undo: kept(history.undo) };
};

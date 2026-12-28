import { endOf, type NoteState, startOf } from "./edits";
import { changedRun } from "./history";
import {
  type Block,
  type Blocks,
  isGroup,
  isLeaf,
  leafAt,
  leavesOf,
  type Point,
  sameBlock,
  textOf,
} from "./note";

/**
 * The same note written elsewhere, brought into the one being edited: what
 * didn't change keeps its ids, and so do its elements and the caret in it.
 */
export const mergeBlocks = (before: Blocks, after: Blocks): Blocks => {
  const { end, start } = changedRun(before, after, sameBlock);
  const old = before.slice(start, before.length - end);
  return [
    ...before.slice(0, start),
    ...after
      .slice(start, after.length - end)
      .map((block, index) =>
        old[index] ? mergeBlock(old[index], block) : block
      ),
    ...before.slice(before.length - end),
  ];
};

const mergeBlock = (before: Block, after: Block): Block => {
  if (sameBlock(before, after)) {
    return before;
  }
  if (isLeaf(before) && isLeaf(after)) {
    return { ...after, id: before.id };
  }
  return isGroup(before) && isGroup(after) && before.type === after.type
    ? {
        ...after,
        children: mergeBlocks(before.children, after.children),
        id: before.id,
      }
    : after;
};

/** Where an offset in a text is once the text has changed around it. */
const movedOffset = (before: string, after: string, offset: number) => {
  let start = 0;
  while (start < offset && before[start] === after[start]) {
    start += 1;
  }
  if (start === offset) {
    return Math.min(offset, after.length);
  }
  let end = 0;
  while (
    end < before.length - offset &&
    end < after.length - start &&
    before.at(-1 - end) === after.at(-1 - end)
  ) {
    end += 1;
  }
  return Math.max(start, after.length - Math.max(end, before.length - offset));
};

/** A place in the note as it was, in the note as it is. */
export const movedPoint = (
  before: Blocks,
  after: Blocks,
  point: Point
): Point => {
  const old = leafAt(before, point.leaf);
  const leaf = leafAt(after, point.leaf);
  if (leaf && old) {
    const offset =
      leaf === old
        ? point.offset
        : movedOffset(textOf(old.inline), textOf(leaf.inline), point.offset);
    return { leaf: leaf.id, offset };
  }
  const leaves = leavesOf(before);
  const at = leaves.findIndex(({ id }) => id === point.leaf);
  for (const { id } of leaves.slice(0, Math.max(at, 0)).reverse()) {
    const kept = leafAt(after, id);
    if (kept) {
      return endOf(kept);
    }
  }
  return startOf(leavesOf(after)[0]);
};

/** The state with both ends of its selection somewhere in the note. */
export const settled = (state: NoteState): NoteState => {
  const place = (point: Point): Point => {
    const leaf = leafAt(state.blocks, point.leaf);
    if (!leaf) {
      return startOf(leavesOf(state.blocks)[0]);
    }
    const end = endOf(leaf);
    return point.offset > end.offset ? end : point;
  };
  const anchor = place(state.anchor);
  const head = place(state.head);
  return anchor === state.anchor && head === state.head
    ? state
    : { ...state, anchor, head };
};

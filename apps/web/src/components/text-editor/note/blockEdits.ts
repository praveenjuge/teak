import { sortedTaskOrder } from "@teak/shared/text/taskLists";
import {
  type Edit,
  type NoteState,
  cellAt,
  deleteSelection,
  headLeaf,
  insertAfter,
  isFirstIn,
  itemAround,
  itemFor,
  joinLists,
  liftFromQuote,
  liftItem,
  listBefore,
  listOf,
  outdent,
  plainText,
  selectedLeaves,
  startOf,
  stateAt,
} from "./edits";
import {
  type Block,
  type Blocks,
  type Group,
  type Inline,
  type Leaf,
  type ListType,
  NO_MARKS,
  type Point,
  holderOf,
  isGroup,
  isLeaf,
  isList,
  isPlain,
  joinInline,
  leavesOf,
  newId,
  paragraph,
  pathTo,
  replaceBlock,
  replaceLeaf,
  text,
  textOf,
} from "./note";

/** What kind of block a line is: headings, lists, to-dos, quotes, code. */

/** A leaf as another kind, its text in the form that kind holds. */
const leafAs = (
  leaf: Leaf,
  kind: Pick<Leaf, "language" | "level" | "type">
): Leaf => {
  const { id, inline } = leaf;
  if (kind.type === "code") {
    return { ...kind, id, inline: joinInline([text(plainText(inline))]) };
  }
  const lines = isPlain(leaf) ? textOf(inline).split("\n") : [];
  return {
    ...kind,
    id,
    inline: isPlain(leaf)
      ? joinInline(
          lines.flatMap((line, index): Inline[] => [
            ...(index > 0 ? [{ marks: NO_MARKS, type: "break" } as const] : []),
            text(line),
          ])
        )
      : inline,
  };
};

const outOfLists = (blocks: Blocks, id: number): Blocks => {
  let next = blocks;
  for (;;) {
    const item = itemAround(next, id);
    if (!(item && isFirstIn(item, id))) {
      return next;
    }
    next = liftItem(next, item.id);
  }
};

export const setBlock =
  (kind: Pick<Leaf, "language" | "level" | "type">, toggles = false): Edit =>
  (state) => {
    const leaves = selectedLeaves(state).filter(
      ({ id, type }) => type !== "literal" && !cellAt(state.blocks, id)
    );
    if (leaves.length === 0) {
      return null;
    }
    const isAlready = leaves.every(
      ({ level, type }) => type === kind.type && level === kind.level
    );
    const next = toggles && isAlready ? ({ type: "paragraph" } as const) : kind;
    let { blocks } = state;
    for (const leaf of leaves) {
      if (next.type !== "paragraph" || kind.type === "paragraph") {
        blocks = outOfLists(blocks, leaf.id);
      }
      blocks = replaceLeaf(blocks, leaf.id, (one) => leafAs(one, next));
    }
    return { ...state, blocks, marks: null };
  };

const listAround = (blocks: Blocks, id: number): Group | undefined => {
  const item = itemAround(blocks, id);
  return item && isFirstIn(item, id) ? listOf(blocks, item) : undefined;
};

/** Turns lines into a list, a list into another kind, or back into lines. */
export const toggleList =
  (type: ListType): Edit =>
  (state) => {
    const leaves = selectedLeaves(state).filter(
      ({ id, type: kind }) => kind !== "literal" && !cellAt(state.blocks, id)
    );
    if (leaves.length === 0) {
      return null;
    }
    const lists = leaves.map(({ id }) => listAround(state.blocks, id));
    if (lists.every((list) => list?.type === type)) {
      return outdent(state);
    }
    let { blocks } = state;
    for (const { id } of leaves) {
      const list = listAround(blocks, id);
      if (list?.type === type) {
        continue;
      }
      blocks = list
        ? replaceBlock(blocks, list.id, () => [
            {
              children: list.children
                .filter(isGroup)
                .map((item) => itemFor(type, item)),
              id: list.id,
              type,
              ...(type === "orderedList" ? { start: 1 } : {}),
            },
          ])
        : wrapInList(blocks, id, type, 1);
    }
    return { ...state, blocks, marks: null };
  };

/** A line as a list of its own, or as the next item of the list above it. */
export const wrapInList = (
  blocks: Blocks,
  id: number,
  type: ListType,
  start: number,
  checked = false
): Blocks => {
  const above = listBefore(blocks, id);
  const listId = newId();
  const wrapped = replaceBlock(blocks, id, (leaf) => {
    const line = isLeaf(leaf) ? leafAs(leaf, { type: "paragraph" }) : leaf;
    const item: Group = {
      children: [line],
      id: newId(),
      type: "item",
      ...(type === "taskList" ? { checked } : {}),
    };
    return [
      {
        children: [item],
        id: listId,
        type,
        ...(type === "orderedList" ? { start } : {}),
      },
    ];
  });
  const joined = joinLists(wrapped, listId);
  return isList(above) ? joinLists(joined, above.id) : joined;
};

/** Puts the selected blocks in a quote, or takes them out of theirs. */
export const toggleQuote: Edit = (state) => {
  const leaves = selectedLeaves(state).filter(({ type }) => type !== "literal");
  if (leaves.length === 0) {
    return null;
  }
  const paths = leaves.map(({ id }) => pathTo(state.blocks, id));
  const quote = paths[0].findLast(({ type }) => type === "quote");
  if (quote && paths.every((path) => path.includes(quote))) {
    const inside = new Set(paths.map((path) => path[path.indexOf(quote) + 1]));
    let { blocks } = state;
    for (const block of inside) {
      const around = holderOf(blocks, block.id);
      if (around) {
        blocks = liftFromQuote(blocks, around, block.id);
      }
    }
    return { ...state, blocks };
  }
  // A quote holds whole blocks: a line of a list brings its list along.
  const top = new Set(paths.map(([block]) => block));
  if ([...top].some(({ type }) => type === "table")) {
    return null;
  }
  const first = state.blocks.findIndex((block) => top.has(block));
  const last = state.blocks.findLastIndex((block) => top.has(block));
  return {
    ...state,
    blocks: [
      ...state.blocks.slice(0, first),
      {
        children: state.blocks.slice(first, last + 1),
        id: newId(),
        type: "quote",
      },
      ...state.blocks.slice(last + 1),
    ],
  };
};

/** The block the caret's line is in that can have a block after it. */
const blockAround = (blocks: Blocks, id: number): Block => {
  const path = pathTo(blocks, id);
  return path[0];
};

/** Puts a block where the caret's line is empty, or else after it. */
const insertBlock = (
  state: NoteState,
  block: Block,
  caret: Point
): NoteState => {
  const leaf = headLeaf(state);
  const top = blockAround(state.blocks, leaf.id);
  const isEmpty = top === leaf && leaf.inline.length === 0;
  return stateAt(
    replaceBlock(state.blocks, top.id, () =>
      isEmpty ? [block] : [top, block]
    ),
    caret
  );
};

export const insertDivider: Edit = (before) => {
  const state = deleteSelection(before);
  if (headLeaf(state).type === "literal") {
    return null;
  }
  const divider = { id: newId(), type: "divider" } as const;
  const next = insertBlock(state, divider, state.head);
  const index = next.blocks.findIndex(({ id }) => id === divider.id);
  const after = next.blocks[index + 1];
  if (after && isLeaf(after)) {
    return { ...next, head: startOf(after), anchor: startOf(after) };
  }
  const line = paragraph();
  return stateAt(insertAfter(next.blocks, divider.id, [line]), startOf(line));
};

export const insertTable =
  (rows: number, columns: number): Edit =>
  (before) => {
    const state = deleteSelection(before);
    if (headLeaf(state).type === "literal") {
      return null;
    }
    const cell = (header: boolean): Group => ({
      children: [paragraph()],
      header,
      id: newId(),
      type: "cell",
    });
    const table: Group = {
      children: Array.from({ length: rows }, (_, row) => ({
        children: Array.from({ length: columns }, () => cell(row === 0)),
        id: newId(),
        type: "row" as const,
      })),
      id: newId(),
      type: "table",
    };
    return insertBlock(state, table, startOf(leavesOf(table.children)[0]));
  };

// To-dos

export const toggleTask =
  (id: number): Edit =>
  (state) => {
    const item = pathTo(state.blocks, id).at(-1);
    if (!(item && isGroup(item)) || item.checked === undefined) {
      return null;
    }
    const toggled = { ...item, checked: !item.checked };
    const list = listOf(state.blocks, item);
    const items = list.children
      .filter(isGroup)
      .map((one) => (one === item ? toggled : one));
    const order = sortedTaskOrder(
      items.map(({ checked }) => Boolean(checked)),
      items.indexOf(toggled)
    );
    return {
      ...state,
      blocks: replaceBlock(state.blocks, list.id, () => [
        { ...list, children: order.map((at) => items[at]) },
      ]),
    };
  };

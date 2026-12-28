import {
  type Block,
  type Blocks,
  type Group,
  type Inline,
  type Leaf,
  type Link,
  type ListType,
  type MarkName,
  type Marks,
  NO_MARKS,
  type Point,
  holderOf,
  isGroup,
  isLeaf,
  isList,
  isPlain,
  joinInline,
  leafAt,
  leavesOf,
  lengthOf,
  newId,
  paragraph,
  pathTo,
  replaceBlock,
  replaceLeaf,
  siblingsOf,
  sliceInline,
  spliceInline,
  text,
  textOf,
  withLink,
  withMark,
} from "./note";
import { cardLinkMarkdown } from "./noteMarkdown";

/**
 * Every change a person makes to a note, as a function from one state to the
 * next. One that can't be made here answers null, so its key can do something
 * else.
 */

export interface NoteState {
  readonly anchor: Point;
  readonly blocks: Blocks;
  readonly head: Point;
  /** Formatting for what is typed next, when it isn't that of the text around. */
  readonly marks: Marks | null;
}

export type Edit = (state: NoteState) => NoteState | null;

// Places

export const startOf = (leaf: Leaf): Point => ({ leaf: leaf.id, offset: 0 });
export const endOf = (leaf: Leaf): Point => ({
  leaf: leaf.id,
  offset: lengthOf(leaf.inline),
});

export const stateAt = (
  blocks: Blocks,
  anchor: Point,
  head: Point = anchor,
  marks: Marks | null = null
): NoteState => ({ anchor, blocks, head, marks });

export const isCollapsed = ({ anchor, head }: NoteState) =>
  anchor.leaf === head.leaf && anchor.offset === head.offset;

/** The selection's two ends in the order they are read. */
export const rangeOf = ({ anchor, blocks, head }: NoteState) => {
  if (anchor.leaf === head.leaf) {
    return anchor.offset <= head.offset
      ? { from: anchor, to: head }
      : { from: head, to: anchor };
  }
  const first = leavesOf(blocks).find(
    ({ id }) => id === anchor.leaf || id === head.leaf
  );
  return first?.id === anchor.leaf
    ? { from: anchor, to: head }
    : { from: head, to: anchor };
};

export const headLeaf = ({ blocks, head }: NoteState): Leaf =>
  leafAt(blocks, head.leaf) ?? leavesOf(blocks)[0];

/** Every leaf the selection touches. */
export const selectedLeaves = (state: NoteState): readonly Leaf[] => {
  const { from, to } = rangeOf(state);
  const leaves = leavesOf(state.blocks);
  const start = leaves.findIndex(({ id }) => id === from.leaf);
  return leaves.slice(start, leaves.findIndex(({ id }) => id === to.leaf) + 1);
};

/** The selected part of each leaf. */
export const selectedParts = (state: NoteState) => {
  const { from, to } = rangeOf(state);
  return selectedLeaves(state).map((leaf) => ({
    end: leaf.id === to.leaf ? to.offset : lengthOf(leaf.inline),
    leaf,
    start: leaf.id === from.leaf ? from.offset : 0,
  }));
};

export const selectAll = (state: NoteState): NoteState => {
  const leaves = leavesOf(state.blocks);
  return {
    ...state,
    anchor: startOf(leaves[0]),
    head: endOf(leaves[leaves.length - 1]),
    marks: null,
  };
};

const coversAll = (state: NoteState) => {
  const { from, to } = rangeOf(state);
  const leaves = leavesOf(state.blocks);
  const last = endOf(leaves[leaves.length - 1]);
  return (
    from.leaf === leaves[0].id &&
    from.offset === 0 &&
    to.leaf === last.leaf &&
    to.offset === last.offset
  );
};

// Tables

export interface CellPlace {
  readonly cell: Group;
  readonly column: number;
  readonly row: number;
  readonly rows: readonly Group[];
  readonly table: Group;
}

export const cellsOf = (row: Group) => row.children.filter(isGroup);

export const cellAt = (blocks: Blocks, leaf: number): CellPlace | null => {
  const path = pathTo(blocks, leaf);
  const table = path.find(({ type }) => type === "table");
  if (!(table && isGroup(table))) {
    return null;
  }
  const rows = table.children.filter(isGroup);
  const row = rows.findIndex((one) => path.includes(one));
  const column = cellsOf(rows[row]).findIndex((cell) => path.includes(cell));
  return { cell: cellsOf(rows[row])[column], column, row, rows, table };
};

/** The cells between the selection's two ends, when it spans more than one. */
export const selectedCells = (state: NoteState): readonly Group[] => {
  if (state.anchor.leaf === state.head.leaf) {
    return [];
  }
  const one = cellAt(state.blocks, state.anchor.leaf);
  const other = one && cellAt(state.blocks, state.head.leaf);
  if (!(one && other) || one.table !== other.table || one.cell === other.cell) {
    return [];
  }
  const [top, bottom] = [one.row, other.row].sort((a, b) => a - b);
  const [left, right] = [one.column, other.column].sort((a, b) => a - b);
  return one.rows
    .slice(top, bottom + 1)
    .flatMap((row) => cellsOf(row).slice(left, right + 1));
};

export const cellLeaf = (cell: Group) => leavesOf(cell.children)[0];

const clearCells = (blocks: Blocks, cells: readonly Group[]): Blocks =>
  cells.reduce(
    (next, cell) =>
      replaceLeaf(next, cellLeaf(cell).id, (leaf) => ({ ...leaf, inline: [] })),
    blocks
  );

// Text

export const plainText = (inline: readonly Inline[]) =>
  inline
    .map((part) =>
      part.type === "card" ? cardLinkMarkdown(part) : textOf([part])
    )
    .join("");

/** What goes into a leaf, in the form it can hold. */
const fitting = (
  blocks: Blocks,
  leaf: Leaf,
  inline: readonly Inline[]
): readonly Inline[] => {
  if (isPlain(leaf)) {
    return joinInline([text(plainText(inline))]);
  }
  // A table's row is one line of Markdown.
  if (cellAt(blocks, leaf.id)) {
    return joinInline(
      inline.map((part) => {
        if (part.type === "text") {
          return text(part.text.replace(/\s*\r?\n\s*/gu, " "), part.marks);
        }
        return part.type === "break" ? text(" ", part.marks) : part;
      })
    );
  }
  return inline;
};

/**
 * The formatting text typed here gets: that of the character before, except
 * that a link ends where it ends.
 */
export const marksAt = (leaf: Leaf, offset: number): Marks => {
  if (isPlain(leaf)) {
    return NO_MARKS;
  }
  const before = sliceInline(leaf.inline, offset - 1, offset)[0]?.marks;
  const after = sliceInline(leaf.inline, offset, offset + 1)[0]?.marks;
  const marks = (offset > 0 ? before : after) ?? NO_MARKS;
  const { link } = marks;
  const isInside =
    offset > 0 && link && after?.link && after.link.href === link.href;
  return isInside ? marks : withLink(marks, undefined);
};

export const typingMarks = (state: NoteState): Marks => {
  if (state.marks) {
    return state.marks;
  }
  if (isCollapsed(state)) {
    return marksAt(headLeaf(state), state.head.offset);
  }
  const { from } = rangeOf(state);
  const leaf = leafAt(state.blocks, from.leaf);
  const first =
    leaf && sliceInline(leaf.inline, from.offset, from.offset + 1)[0];
  return first?.marks ?? NO_MARKS;
};

/** One leaf's text changed between two offsets, with the caret after it. */
export const spliceLeaf = (
  state: NoteState,
  id: number,
  from: number,
  to: number,
  inline: readonly Inline[]
): NoteState => {
  let length = 0;
  const blocks = replaceLeaf(state.blocks, id, ({ ghost: _, ...leaf }) => {
    const next = fitting(state.blocks, leaf, inline);
    length = lengthOf(next);
    return { ...leaf, inline: spliceInline(leaf.inline, from, to, next) };
  });
  return stateAt(blocks, { leaf: id, offset: from + length });
};

/** The note without what is between two leaves' offsets, the first one's kept. */
const joinLeaves = (blocks: Blocks, from: Point, to: Point): Blocks => {
  const last = leafAt(blocks, to.leaf);
  const rest = last ? sliceInline(last.inline, to.offset) : [];
  let place: "after" | "before" | "inside" = "before";
  // What was under an item whose own line has joined another block.
  const orphans: Block[] = [];
  const cut = (block: Block): Blocks => {
    if (isLeaf(block)) {
      if (block.id === from.leaf) {
        place = "inside";
        const kept = sliceInline(block.inline, 0, from.offset);
        const added = isPlain(block) ? [text(plainText(rest))] : rest;
        return [{ ...block, inline: joinInline(kept, added) }];
      }
      if (block.id === to.leaf) {
        place = "after";
        return [];
      }
      return place === "inside" ? [] : [block];
    }
    if (!isGroup(block)) {
      return place === "inside" ? [] : [block];
    }
    const startedAs = place;
    const children = block.children.flatMap(cut);
    if (children.length === block.children.length && startedAs === place) {
      return place === "inside" ? [] : [block];
    }
    if (children.length === 0) {
      return [];
    }
    if (
      block.type === "item" &&
      startedAs === "inside" &&
      children[0].type !== "paragraph"
    ) {
      orphans.push(...children);
      return [];
    }
    return [{ ...block, children }];
  };
  const joined = blocks.flatMap(cut);
  return orphans.length > 0
    ? replaceBlock(joined, from.leaf, (leaf) => [leaf, ...orphans])
    : joined;
};

/** Two lists of a kind left side by side are one. */
export const joinLists = (blocks: Blocks, around: number): Blocks => {
  const siblings = siblingsOf(blocks, around);
  const index = siblings.findIndex(({ id }) => id === around);
  const pair = [siblings[index], siblings[index + 1]];
  const [one, other] = pair;
  if (!(isList(one) && isList(other)) || one.type !== other.type) {
    return blocks;
  }
  const without = replaceBlock(blocks, other.id, () => []);
  return replaceBlock(without, one.id, () => [
    { ...one, children: [...one.children, ...other.children] },
  ]);
};

export const listBefore = (blocks: Blocks, id: number) => {
  const siblings = siblingsOf(blocks, id);
  return siblings[siblings.findIndex((block) => block.id === id) - 1];
};

/** Joins the list a removed block stood after to the one it stood before. */
const removeBlock = (blocks: Blocks, id: number): Blocks => {
  const before = listBefore(blocks, id);
  const without = replaceBlock(blocks, id, () => []);
  return isList(before) ? joinLists(without, before.id) : without;
};

export const deleteSelection = (state: NoteState): NoteState => {
  if (isCollapsed(state)) {
    return state;
  }
  const { from, to } = rangeOf(state);
  const marks = isPlain(headLeaf(state)) ? null : typingMarks(state);
  if (from.leaf === to.leaf) {
    const next = spliceLeaf(state, from.leaf, from.offset, to.offset, []);
    return { ...next, marks: marks?.link ? null : marks };
  }
  const cells = selectedCells(state);
  if (cells.length > 0) {
    return stateAt(
      clearCells(state.blocks, cells),
      startOf(cellLeaf(cells[0]))
    );
  }
  if (coversAll(state)) {
    const empty = paragraph();
    return stateAt([empty], startOf(empty));
  }
  const first = cellAt(state.blocks, from.leaf);
  const last = cellAt(state.blocks, to.leaf);
  if (first || last) {
    return deleteAroundTable(state, from, to, first, last);
  }
  const blocks = joinLeaves(state.blocks, from, to);
  const list = pathTo(blocks, from.leaf)[0];
  return stateAt(list ? joinLists(blocks, list.id) : blocks, from);
};

/** A selection that starts or ends in a table empties its cells instead. */
const deleteAroundTable = (
  state: NoteState,
  from: Point,
  to: Point,
  first: CellPlace | null,
  last: CellPlace | null
): NoteState => {
  let { blocks } = state;
  const wholeTable = (place: CellPlace) =>
    selectedLeaves(state).filter(
      ({ id }) => cellAt(state.blocks, id)?.table === place.table
    ).length === leavesOf(place.table.children).length;
  const isWhole = {
    first: first !== null && from.offset === 0 && wholeTable(first),
    last:
      last !== null &&
      wholeTable(last) &&
      to.offset === lengthOf(cellLeaf(last.cell).inline),
  };
  for (const { end, leaf, start } of selectedParts(state)) {
    const place = cellAt(state.blocks, leaf.id);
    const isEnd = leaf.id === from.leaf || leaf.id === to.leaf;
    if (
      place &&
      (place.table === first?.table || place.table === last?.table)
    ) {
      blocks = replaceLeaf(blocks, leaf.id, (cell) => ({
        ...cell,
        inline: spliceInline(cell.inline, start, end, []),
      }));
    } else if (isEnd) {
      blocks = replaceLeaf(blocks, leaf.id, (line) => ({
        ...line,
        inline: spliceInline(line.inline, start, end, []),
      }));
    } else {
      blocks = replaceBlock(blocks, leaf.id, () => []);
    }
  }
  let caret = from;
  if (first && isWhole.first) {
    blocks = replaceBlock(blocks, first.table.id, () => []);
    caret = { leaf: to.leaf, offset: 0 };
  }
  if (last && isWhole.last) {
    blocks = replaceBlock(blocks, last.table.id, () => []);
  }
  if (leavesOf(blocks).length === 0) {
    const empty = paragraph();
    return stateAt([empty], startOf(empty));
  }
  return stateAt(
    blocks,
    leafAt(blocks, caret.leaf) ? caret : startOf(leavesOf(blocks)[0])
  );
};

export const insertInline = (
  state: NoteState,
  inline: readonly Inline[]
): NoteState => {
  const { blocks, head, marks } = deleteSelection(state);
  const next = spliceLeaf(
    { ...state, blocks },
    head.leaf,
    head.offset,
    head.offset,
    inline
  );
  return { ...next, marks };
};

export const insertText = (state: NoteState, value: string): NoteState => {
  const marks = typingMarks(state);
  return { ...insertInline(state, [text(value, marks)]), marks: null };
};

// Lines

export const itemAround = (blocks: Blocks, id: number) => {
  const holder = holderOf(blocks, id);
  return holder?.type === "item" ? holder : undefined;
};

export const isFirstIn = (group: Group, id: number) =>
  group.children[0].id === id;

/** The list an item is in. */
export const listOf = (blocks: Blocks, item: Group) =>
  holderOf(blocks, item.id) as Group;

const itemOf = (list: Group, children: Blocks): Group => ({
  children,
  id: newId(),
  type: "item",
  ...(list.type === "taskList" ? { checked: false } : {}),
});

/** An item as one of another kind of list. */
export const itemFor = (type: ListType, { checked, ...item }: Group): Group =>
  type === "taskList" ? { ...item, checked: checked ?? false } : item;

/** Moves an item out one level: into the list around, or out of all of them. */
export const liftItem = (blocks: Blocks, id: number): Blocks => {
  const item = pathTo(blocks, id).at(-1) as Group;
  const list = listOf(blocks, item);
  const index = list.children.indexOf(item);
  const before = list.children.slice(0, index);
  const after = list.children.slice(index + 1);
  const outer = itemAround(blocks, list.id);
  if (!outer) {
    return replaceBlock(blocks, list.id, () => [
      ...(before.length > 0 ? [{ ...list, children: before }] : []),
      ...item.children,
      ...(after.length > 0
        ? [
            {
              ...list,
              children: after,
              id: before.length > 0 ? newId() : list.id,
              ...(list.type === "orderedList"
                ? { start: (list.start ?? 1) + before.length }
                : {}),
            },
          ]
        : []),
    ]);
  }
  // The items after it stay below it, now one level in.
  const last = item.children.at(-1);
  let { children } = item;
  if (after.length > 0) {
    children =
      isList(last) && last.type === list.type
        ? [
            ...children.slice(0, -1),
            { ...last, children: [...last.children, ...after] },
          ]
        : [...children, { ...list, children: after, id: newId() }];
  }
  const outerList = listOf(blocks, outer);
  const without = replaceBlock(blocks, list.id, () =>
    before.length > 0 ? [{ ...list, children: before }] : []
  );
  return replaceBlock(without, outer.id, (holder) => [
    holder,
    itemFor(outerList.type as ListType, { ...item, children }),
  ]);
};

const sinkItem = (blocks: Blocks, id: number): Blocks | null => {
  const item = pathTo(blocks, id).at(-1) as Group;
  const list = listOf(blocks, item);
  const above = list.children[list.children.indexOf(item) - 1];
  if (!(above && isGroup(above))) {
    return null;
  }
  const last = above.children.at(-1);
  const without = replaceBlock(blocks, id, () => []);
  return replaceBlock(without, above.id, () => [
    {
      ...above,
      children: isList(last)
        ? [
            ...above.children.slice(0, -1),
            {
              ...last,
              children: [
                ...last.children,
                itemFor(last.type as ListType, item),
              ],
            },
          ]
        : [
            ...above.children,
            { children: [item], id: newId(), type: list.type },
          ],
    },
  ]);
};

/** The items the selection is in, not those inside another of them. */
const selectedItems = (state: NoteState): readonly number[] => {
  const items: number[] = [];
  for (const leaf of selectedLeaves(state)) {
    const path = pathTo(state.blocks, leaf.id);
    if (path.some(({ id }) => items.includes(id))) {
      continue;
    }
    const item = path.findLast(({ type }) => type === "item");
    if (item) {
      items.push(item.id);
    }
  }
  return items;
};

export const indent: Edit = (state) => {
  let { blocks } = state;
  for (const id of selectedItems(state)) {
    blocks = sinkItem(blocks, id) ?? blocks;
  }
  return blocks === state.blocks ? null : { ...state, blocks };
};

export const outdent: Edit = (state) => {
  const items = selectedItems(state);
  return items.length > 0
    ? { ...state, blocks: items.reduce(liftItem, state.blocks) }
    : null;
};

/** Takes a block out of the quote right around it. */
export const liftFromQuote = (
  blocks: Blocks,
  quote: Group,
  id: number
): Blocks => {
  const index = quote.children.findIndex((child) => child.id === id);
  const part = (children: Blocks, first: boolean): Blocks =>
    children.length > 0
      ? [{ ...quote, children, id: first ? quote.id : newId() }]
      : [];
  return replaceBlock(blocks, quote.id, () => [
    ...part(quote.children.slice(0, index), true),
    quote.children[index],
    ...part(quote.children.slice(index + 1), index === 0),
  ]);
};

/** Takes a line out of the list or quote it starts or ends. */
const liftOut = (state: NoteState, id: number): NoteState | null => {
  const holder = holderOf(state.blocks, id);
  if (holder?.type === "item") {
    return { ...state, blocks: liftItem(state.blocks, holder.id) };
  }
  return holder?.type === "quote"
    ? { ...state, blocks: liftFromQuote(state.blocks, holder, id) }
    : null;
};

export const insertAfter = (blocks: Blocks, id: number, next: Blocks) =>
  replaceBlock(blocks, id, (block) => [block, ...next]);

/** Starts a new line, as Enter does everywhere but in a table. */
export const splitLine: Edit = (before) => {
  const state = deleteSelection(before);
  const leaf = headLeaf(state);
  const { offset } = state.head;
  if (isPlain(leaf)) {
    const value = textOf(leaf.inline);
    // A third line break in a row at the end leaves the code.
    if (
      leaf.type === "code" &&
      offset === value.length &&
      value.endsWith("\n\n")
    ) {
      const next = paragraph();
      const blocks = replaceLeaf(state.blocks, leaf.id, () => ({
        ...leaf,
        inline: joinInline([text(value.slice(0, -2))]),
      }));
      return stateAt(insertAfter(blocks, leaf.id, [next]), startOf(next));
    }
    return insertInline(state, [text("\n")]);
  }
  const length = lengthOf(leaf.inline);
  const holder = holderOf(state.blocks, leaf.id);
  if (length === 0 && holder?.children.at(-1)?.id === leaf.id) {
    const lifted = liftOut(state, leaf.id);
    if (lifted) {
      return lifted;
    }
  }
  const typed = typingMarks(state);
  const marks = withLink(typed, undefined);
  const { ghost: _, ...line } = leaf;
  const above: Leaf =
    offset === 0 && length > 0
      ? { id: leaf.id, inline: [], type: "paragraph" }
      : { ...line, inline: sliceInline(leaf.inline, 0, offset) };
  const below: Leaf =
    offset === length
      ? paragraph()
      : { ...line, id: newId(), inline: sliceInline(leaf.inline, offset) };
  const next = { ...stateAt(state.blocks, startOf(below)), marks };
  if (holder?.type === "item") {
    const index = holder.children.findIndex(({ id }) => id === leaf.id);
    const list = listOf(state.blocks, holder);
    const item = itemOf(list, [below, ...holder.children.slice(index + 1)]);
    return {
      ...next,
      blocks: replaceBlock(state.blocks, holder.id, () => [
        { ...holder, children: [...holder.children.slice(0, index), above] },
        item,
      ]),
    };
  }
  return {
    ...next,
    blocks: replaceBlock(state.blocks, leaf.id, () => [above, below]),
  };
};

/** Shift+Enter: a line break in the same block. */
export const breakLine: Edit = (state) => {
  const leaf = headLeaf(state);
  if (leaf.type !== "paragraph") {
    return splitLine(state);
  }
  const marks = typingMarks(state);
  return {
    ...insertInline(state, [
      { marks: withLink(marks, undefined), type: "break" },
    ]),
    marks,
  };
};

// Deleting

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** Where the character before or after a place ends. */
export const nextOffset = (value: string, offset: number, back: boolean) => {
  // Only the text nearby matters, and a note can be long.
  const near = back
    ? value.slice(Math.max(0, offset - 64), offset)
    : value.slice(offset, offset + 64);
  const found = Array.from(graphemes.segment(near), ({ segment }) => segment);
  return back
    ? offset - (found.at(-1)?.length ?? 0)
    : offset + (found[0]?.length ?? 0);
};

/** The block before or after a leaf that isn't one of those around it. */
const neighbour = (blocks: Blocks, id: number, back: boolean): Block | null => {
  const path = pathTo(blocks, id);
  for (let depth = path.length - 1; depth >= 0; depth -= 1) {
    const holder = path[depth - 1];
    const siblings = holder && isGroup(holder) ? holder.children : blocks;
    const beside = siblings[siblings.indexOf(path[depth]) + (back ? -1 : 1)];
    if (beside) {
      return beside;
    }
  }
  return null;
};

const isEmptyTable = ({ table }: CellPlace) =>
  leavesOf(table.children).every(({ inline }) => !textOf(inline).trim());

export const deleteTable: Edit = (state) => {
  const place = cellAt(state.blocks, state.head.leaf);
  if (!place) {
    return null;
  }
  const next = paragraph();
  return stateAt(
    replaceBlock(state.blocks, place.table.id, () => [next]),
    startOf(next)
  );
};

const asParagraph = (state: NoteState, leaf: Leaf): NoteState => ({
  ...state,
  blocks: replaceBlock(state.blocks, leaf.id, () => [
    { id: leaf.id, inline: leaf.inline, type: "paragraph" },
  ]),
});

/** Backspace with the caret at the start of a line. */
const joinBackward: Edit = (state) => {
  const leaf = headLeaf(state);
  const { blocks } = state;
  const cell = cellAt(blocks, leaf.id);
  if (cell) {
    return isEmptyTable(cell) ? deleteTable(state) : null;
  }
  const isEmpty = leaf.inline.length === 0;
  if (leaf.type === "literal") {
    return null;
  }
  if (leaf.type === "code" && isEmpty) {
    return asParagraph(state, leaf);
  }
  const holder = holderOf(blocks, leaf.id);
  if (holder && isFirstIn(holder, leaf.id)) {
    return liftOut(state, leaf.id);
  }
  const before = neighbour(blocks, leaf.id, true);
  if (!before) {
    return leaf.type === "heading" && isEmpty ? asParagraph(state, leaf) : null;
  }
  if (before.type === "divider") {
    return { ...state, blocks: replaceBlock(blocks, before.id, () => []) };
  }
  const last = isLeaf(before) ? before : leavesOf([before]).at(-1);
  if (!last) {
    return null;
  }
  if (isEmpty) {
    return stateAt(removeBlock(blocks, leaf.id), endOf(last));
  }
  if (
    last.type === "paragraph" &&
    last.inline.length === 0 &&
    last === before
  ) {
    return { ...state, blocks: removeBlock(blocks, last.id) };
  }
  if (isPlain(last) || isPlain(leaf) || before.type === "table") {
    return null;
  }
  const joined = joinLeaves(blocks, endOf(last), startOf(leaf));
  const top = pathTo(joined, last.id).findLast(isList);
  return stateAt(top ? joinLists(joined, top.id) : joined, endOf(last));
};

/** Delete with the caret at the end of a line. */
const joinForward: Edit = (state) => {
  const leaf = headLeaf(state);
  const { blocks } = state;
  const after = neighbour(blocks, leaf.id, false);
  if (cellAt(blocks, leaf.id) || leaf.type === "literal" || !after) {
    return null;
  }
  if (after.type === "divider") {
    return { ...state, blocks: replaceBlock(blocks, after.id, () => []) };
  }
  const [first] = isLeaf(after) ? [after] : leavesOf([after]);
  if (!first) {
    return null;
  }
  const holder = holderOf(blocks, leaf.id);
  if (leaf.type === "paragraph" && leaf.inline.length === 0 && !holder) {
    return stateAt(removeBlock(blocks, leaf.id), startOf(first));
  }
  if (isPlain(leaf) || isPlain(first) || after.type === "table") {
    return null;
  }
  return { ...state, blocks: joinLeaves(blocks, state.head, startOf(first)) };
};

const deleteCharacter =
  (back: boolean): Edit =>
  (state) => {
    if (!isCollapsed(state)) {
      return deleteSelection(state);
    }
    const leaf = headLeaf(state);
    const { offset } = state.head;
    const value = textOf(leaf.inline);
    if (offset === (back ? 0 : value.length)) {
      return (back ? joinBackward : joinForward)(state);
    }
    const other = nextOffset(value, offset, back);
    return deleteBetween(state, leaf.id, offset, other);
  };

/** Deletes part of a line, keeping its formatting for what is typed next. */
export const deleteBetween = (
  state: NoteState,
  leaf: number,
  one: number,
  other: number
): NoteState =>
  deleteSelection({
    ...state,
    anchor: { leaf, offset: Math.min(one, other) },
    head: { leaf, offset: Math.max(one, other) },
    marks: null,
  });

export const deleteBackward = deleteCharacter(true);
export const deleteForward = deleteCharacter(false);

// Formatting

export const hasMark = (state: NoteState, name: MarkName): boolean => {
  if (isCollapsed(state)) {
    return Boolean(typingMarks(state)[name]);
  }
  const parts = selectedParts(state).flatMap(({ end, leaf, start }) =>
    isPlain(leaf) ? [] : sliceInline(leaf.inline, start, end)
  );
  return parts.length > 0 && parts.every(({ marks }) => Boolean(marks[name]));
};

const changeMarks = (
  state: NoteState,
  change: (marks: Marks) => Marks
): NoteState => {
  let { blocks } = state;
  for (const { end, leaf, start } of selectedParts(state)) {
    if (!isPlain(leaf) && end > start) {
      const changed = sliceInline(leaf.inline, start, end).map((part) => ({
        ...part,
        marks: change(part.marks),
      }));
      blocks = replaceLeaf(blocks, leaf.id, () => ({
        ...leaf,
        inline: spliceInline(leaf.inline, start, end, changed),
      }));
    }
  }
  return { ...state, blocks, marks: null };
};

export const toggleMark =
  (name: MarkName): Edit =>
  (state) => {
    if (selectedLeaves(state).every(isPlain)) {
      return null;
    }
    const on = !hasMark(state, name);
    return isCollapsed(state)
      ? { ...state, marks: withMark(typingMarks(state), name, on) }
      : changeMarks(state, (marks) => withMark(marks, name, on));
  };

/** The link the selection starts in. */
export const linkAt = (state: NoteState): Link | undefined => {
  const { from } = rangeOf(state);
  const leaf = leafAt(state.blocks, from.leaf);
  if (!leaf) {
    return undefined;
  }
  const after = sliceInline(leaf.inline, from.offset, from.offset + 1)[0];
  const before = sliceInline(leaf.inline, from.offset - 1, from.offset)[0];
  return (
    after?.marks.link ?? (isCollapsed(state) ? before?.marks.link : undefined)
  );
};

/** The selection made as long as the link it is in. */
const aroundLink = (state: NoteState): NoteState => {
  const { from, to } = rangeOf(state);
  const link = linkAt(state);
  const leaf = leafAt(state.blocks, from.leaf);
  if (!(link && leaf) || from.leaf !== to.leaf) {
    return state;
  }
  const isPart = (offset: number) =>
    sliceInline(leaf.inline, offset, offset + 1)[0]?.marks.link?.href ===
    link.href;
  let start = from.offset;
  let end = to.offset;
  while (start > 0 && isPart(start - 1)) {
    start -= 1;
  }
  while (isPart(end)) {
    end += 1;
  }
  return {
    ...state,
    anchor: { leaf: leaf.id, offset: start },
    head: { leaf: leaf.id, offset: end },
  };
};

export const setLink =
  (href: string | null): Edit =>
  (state) => {
    const around = aroundLink(state);
    if (isCollapsed(around) || selectedLeaves(around).every(isPlain)) {
      return null;
    }
    const link = href ? { href, title: null } : undefined;
    return changeMarks(around, (marks) => withLink(marks, link));
  };

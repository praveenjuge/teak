import {
  type NoteState,
  deleteSelection,
  endOf,
  headLeaf,
  insertAfter,
  insertInline,
  isFirstIn,
  itemAround,
  itemFor,
  listOf,
  rangeOf,
  selectedParts,
  stateAt,
} from "./edits";
import {
  type Block,
  type Blocks,
  type Leaf,
  type ListType,
  isGroup,
  isLeaf,
  isList,
  isPlain,
  joinInline,
  leavesOf,
  lengthOf,
  newId,
  paragraph,
  pathTo,
  replaceBlock,
  sliceInline,
  textOf,
} from "./note";

/** Parts of a note, as copied from it and pasted into it. */

const withFreshIds = (block: Block): Block =>
  isGroup(block)
    ? { ...block, children: block.children.map(withFreshIds), id: newId() }
    : { ...block, id: newId() };

/** Puts another note's blocks at the caret, in place of the selection. */
export const insertBlocks = (before: NoteState, pasted: Blocks): NoteState => {
  const state = deleteSelection(before);
  const blocks = pasted.map(withFreshIds);
  const leaf = headLeaf(state);
  const [first] = blocks;
  if (blocks.length === 1 && first.type === "paragraph" && isLeaf(first)) {
    return insertInline(state, first.inline);
  }
  const last = leavesOf(blocks).at(-1);
  if (!last || blocks.length === 0) {
    return state;
  }
  const { ghost: _, ...line } = leaf;
  const start = sliceInline(leaf.inline, 0, state.head.offset);
  const end = sliceInline(leaf.inline, state.head.offset);
  const holder = itemAround(state.blocks, leaf.id);
  // Items pasted at the end of an item, or in an empty one, join its list.
  if (
    holder &&
    isFirstIn(holder, leaf.id) &&
    blocks.length === 1 &&
    isList(first) &&
    end.length === 0
  ) {
    const type = listOf(state.blocks, holder).type as ListType;
    const items = first.children
      .filter(isGroup)
      .map((item) => itemFor(type, item));
    const isEmpty = start.length === 0 && holder.children.length === 1;
    return stateAt(
      replaceBlock(state.blocks, holder.id, () =>
        isEmpty ? items : [holder, ...items]
      ),
      endOf(last)
    );
  }
  const holdsTable = blocks.some(({ type }) => type === "table");
  const [top] = pathTo(state.blocks, leaf.id);
  if (top !== leaf && holdsTable) {
    // A table can only stand on its own in the note.
    return stateAt(insertAfter(state.blocks, top.id, blocks), endOf(last));
  }
  const middle = [...blocks];
  let caret = endOf(last);
  let above: Leaf = { ...line, inline: start };
  if (first.type === "paragraph" && isLeaf(first) && start.length > 0) {
    above = { ...above, inline: joinInline(start, first.inline) };
    middle.shift();
  }
  const tail = middle.at(-1);
  let below: Leaf | null =
    end.length > 0 ? { ...line, id: newId(), inline: end } : null;
  if (below && tail && tail.type === "paragraph" && isLeaf(tail)) {
    middle[middle.length - 1] = {
      ...tail,
      inline: joinInline(tail.inline, end),
    };
    below = null;
  }
  const keepsAbove = start.length > 0 || Boolean(holder);
  if (holder && start.length === 0 && middle[0]?.type === "paragraph") {
    // The item keeps its line, which takes the first one pasted.
    const line1 = middle.shift() as Leaf;
    above = { ...above, inline: line1.inline };
    if (caret.leaf === line1.id) {
      caret = { leaf: above.id, offset: caret.offset };
    }
  }
  return stateAt(
    replaceBlock(state.blocks, leaf.id, () => [
      ...(keepsAbove ? [above] : []),
      ...middle,
      ...(below ? [below] : []),
    ]),
    caret
  );
};

/** The selected part of the note as blocks of its own. */
export const selectedBlocks = (state: NoteState): Blocks => {
  const { from, to } = rangeOf(state);
  const parts = new Map(
    selectedParts(state).map((part) => [part.leaf.id, part] as const)
  );
  const leaves = [...parts.values()];
  if (leaves.length === 1) {
    const [{ end, leaf, start }] = leaves;
    const isWhole = start === 0 && end === lengthOf(leaf.inline);
    const inline = sliceInline(leaf.inline, start, end);
    return [isWhole || isPlain(leaf) ? { ...leaf, inline } : paragraph(inline)];
  }
  let place: "after" | "before" | "inside" = "before";
  const cut = (block: Block): Blocks => {
    if (isLeaf(block)) {
      const part = parts.get(block.id);
      if (block.id === from.leaf) {
        place = "inside";
      }
      if (block.id === to.leaf) {
        place = "after";
      }
      return part
        ? [
            {
              ...block,
              inline: sliceInline(block.inline, part.start, part.end),
            },
          ]
        : [];
    }
    if (!isGroup(block)) {
      return place === "inside" ? [block] : [];
    }
    const children = block.children.flatMap(cut);
    return children.length > 0 ? [{ ...block, children }] : [];
  };
  return state.blocks.flatMap(cut);
};

/** What the selection reads as, for other apps. */
export const blocksText = (blocks: Blocks): string =>
  blocks
    .map((block): string => {
      if (isLeaf(block)) {
        return block.inline
          .map((part) => (part.type === "card" ? part.title : textOf([part])))
          .join("");
      }
      if (!isGroup(block)) {
        return "";
      }
      if (block.type === "row") {
        return block.children.map((cell) => blocksText([cell])).join("\t");
      }
      return isList(block) || block.type === "table" || block.type === "item"
        ? block.children.map((child) => blocksText([child])).join("\n")
        : blocksText(block.children);
    })
    .join("\n\n");

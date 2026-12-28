/**
 * A note as the editor holds it: a tree of blocks that is never changed in
 * place. Every block has an id it keeps while it is edited or moved, so a
 * place in the note is a block's id and an offset in its text.
 */

export interface Link {
  /** The address as the note writes it, for a link that is only its address. */
  readonly bare?: string;
  readonly href: string;
  readonly title: string | null;
}

export type MarkName = "bold" | "code" | "italic" | "strike";

export interface Marks {
  readonly bold?: true;
  readonly code?: true;
  readonly italic?: true;
  readonly link?: Link;
  readonly strike?: true;
}

export interface TextRun {
  readonly marks: Marks;
  readonly text: string;
  readonly type: "text";
}

export interface LineBreak {
  readonly marks: Marks;
  readonly type: "break";
}

export interface CardPill {
  readonly cardId: string;
  readonly marks: Marks;
  readonly title: string;
  readonly type: "card";
}

/** What a line holds. A line break and a card link count as one character. */
export type Inline = CardPill | LineBreak | TextRun;

/** A block that holds text. */
export interface Leaf {
  /** Shown where a caret has nowhere to go; not part of the note until typed in. */
  readonly ghost?: true;
  readonly id: number;
  readonly inline: readonly Inline[];
  readonly language?: string | null;
  readonly level?: number;
  /** `literal` is a whole note kept as its Markdown source. */
  readonly type: "code" | "heading" | "literal" | "paragraph";
}

export interface Divider {
  readonly id: number;
  readonly type: "divider";
}

export type ListType = "bulletList" | "orderedList" | "taskList";

/** A block that holds blocks. */
export interface Group {
  /** A task's state. */
  readonly checked?: boolean;
  readonly children: Blocks;
  readonly header?: boolean;
  readonly id: number;
  /** A list written with blank lines between its items. */
  readonly spaced?: boolean;
  readonly start?: number;
  readonly type: ListType | "cell" | "item" | "quote" | "row" | "table";
}

export type Block = Divider | Group | Leaf;
export type Blocks = readonly Block[];

export interface Point {
  readonly leaf: number;
  readonly offset: number;
}

export const NO_MARKS: Marks = {};
export const MARK_NAMES: readonly MarkName[] = [
  "bold",
  "italic",
  "strike",
  "code",
];

let lastId = 0;
export const newId = () => {
  lastId += 1;
  return lastId;
};

export const text = (value: string, marks: Marks = NO_MARKS): TextRun => ({
  marks,
  text: value,
  type: "text",
});

export const paragraph = (inline: readonly Inline[] = []): Leaf => ({
  id: newId(),
  inline,
  type: "paragraph",
});

export const isLeaf = (block: Block): block is Leaf => "inline" in block;
export const isGroup = (block: Block): block is Group => "children" in block;
export type List = Group & { readonly type: ListType };
export const isList = (block: Block | undefined): block is List =>
  block?.type === "bulletList" ||
  block?.type === "orderedList" ||
  block?.type === "taskList";
/** Text kept exactly as typed: no formatting, line breaks as they are. */
export const isPlain = (leaf: Leaf) =>
  leaf.type === "code" || leaf.type === "literal";

const sameLink = (left: Link | undefined, right: Link | undefined) =>
  left === right ||
  (left !== undefined &&
    right !== undefined &&
    left.href === right.href &&
    left.title === right.title &&
    left.bare === right.bare);

export const sameMarks = (left: Marks, right: Marks): boolean =>
  left === right ||
  (left.bold === right.bold &&
    left.italic === right.italic &&
    left.strike === right.strike &&
    left.code === right.code &&
    sameLink(left.link, right.link));

export const withMark = (marks: Marks, name: MarkName, on: boolean): Marks => {
  const { [name]: _, ...rest } = marks;
  return on ? { ...rest, [name]: true } : rest;
};

export const withLink = (
  { link: _, ...rest }: Marks,
  link: Link | undefined
): Marks => (link ? { ...rest, link } : rest);

/** What a card link and a line break are in `textOf`. */
export const PILL_CHARACTER = "\uFFFC";
export const BREAK_CHARACTER = "\n";

const characterOf = (inline: Inline) => {
  if (inline.type === "text") {
    return inline.text;
  }
  return inline.type === "card" ? PILL_CHARACTER : BREAK_CHARACTER;
};

/** A line's text, one character for every place in it. */
export const textOf = (inline: readonly Inline[]): string =>
  inline.length === 1 && inline[0].type === "text"
    ? inline[0].text
    : inline.map(characterOf).join("");

export const lengthOf = (inline: readonly Inline[]): number =>
  inline.reduce(
    (length, part) => length + (part.type === "text" ? part.text.length : 1),
    0
  );

/** Runs side by side with the same formatting made one; empty ones dropped. */
export const joinInline = (
  ...parts: readonly (readonly Inline[])[]
): readonly Inline[] => {
  const joined: Inline[] = [];
  for (const part of parts.flat()) {
    const last = joined.at(-1);
    if (part.type !== "text") {
      joined.push(part);
    } else if (last?.type === "text" && sameMarks(last.marks, part.marks)) {
      joined[joined.length - 1] = text(last.text + part.text, last.marks);
    } else if (part.text) {
      joined.push(part);
    }
  }
  return joined;
};

export const sliceInline = (
  inline: readonly Inline[],
  from: number,
  to: number = Number.POSITIVE_INFINITY
): readonly Inline[] => {
  const kept: Inline[] = [];
  let start = 0;
  for (const part of inline) {
    const length = part.type === "text" ? part.text.length : 1;
    const end = start + length;
    if (end > from && start < to) {
      kept.push(
        part.type === "text" && (start < from || end > to)
          ? text(
              part.text.slice(Math.max(0, from - start), to - start),
              part.marks
            )
          : part
      );
    }
    start = end;
  }
  return kept;
};

export const spliceInline = (
  inline: readonly Inline[],
  from: number,
  to: number,
  next: readonly Inline[]
): readonly Inline[] =>
  joinInline(sliceInline(inline, 0, from), next, sliceInline(inline, to));

const leafCache = new WeakMap<Blocks, readonly Leaf[]>();

/** Every block of text, in the order it is read. */
export const leavesOf = (blocks: Blocks): readonly Leaf[] => {
  const known = leafCache.get(blocks);
  if (known) {
    return known;
  }
  const leaves: Leaf[] = [];
  for (const block of blocks) {
    if (isLeaf(block)) {
      leaves.push(block);
    } else if (isGroup(block)) {
      for (const leaf of leavesOf(block.children)) {
        leaves.push(leaf);
      }
    }
  }
  leafCache.set(blocks, leaves);
  return leaves;
};

/** The block with this id and all that hold it, the outermost first. */
export const pathTo = (blocks: Blocks, id: number): readonly Block[] => {
  for (const block of blocks) {
    if (block.id === id) {
      return [block];
    }
    if (isGroup(block)) {
      const inside = pathTo(block.children, id);
      if (inside.length > 0) {
        return [block, ...inside];
      }
    }
  }
  return [];
};

export const leafAt = (blocks: Blocks, id: number): Leaf | undefined =>
  leavesOf(blocks).find((leaf) => leaf.id === id);

/** The nearest block around `id` that `matches`, itself not counted. */
export const holderOf = (
  blocks: Blocks,
  id: number,
  matches: (group: Group) => boolean = () => true
): Group | undefined => {
  const path = pathTo(blocks, id);
  for (let depth = path.length - 2; depth >= 0; depth -= 1) {
    const block = path[depth];
    if (isGroup(block) && matches(block)) {
      return block;
    }
  }
  return undefined;
};

/** The blocks `id` is one of: its holder's, or the note's own. */
export const siblingsOf = (blocks: Blocks, id: number): Blocks =>
  holderOf(blocks, id)?.children ?? blocks;

const putInPlace = (blocks: Blocks, block: Block, next: Blocks): Blocks =>
  blocks.flatMap((other) => (other === block ? next : [other]));

/**
 * The note with other blocks where `id` was. A group left with none goes too.
 */
export const replaceBlock = (
  blocks: Blocks,
  id: number,
  next: (block: Block) => Blocks
): Blocks => {
  const path = pathTo(blocks, id);
  const target = path.at(-1);
  if (!target) {
    return blocks;
  }
  let replacement = next(target);
  for (let depth = path.length - 1; depth > 0; depth -= 1) {
    const holder = path[depth - 1] as Group;
    const children = putInPlace(holder.children, path[depth], replacement);
    replacement = children.length > 0 ? [{ ...holder, children }] : [];
  }
  return putInPlace(blocks, path[0], replacement);
};

export const replaceLeaf = (
  blocks: Blocks,
  id: number,
  next: (leaf: Leaf) => Leaf
): Blocks =>
  replaceBlock(blocks, id, (block) =>
    isLeaf(block) ? [next(block)] : [block]
  );

const sameInline = (left: readonly Inline[], right: readonly Inline[]) =>
  left.length === right.length &&
  left.every((part, index) => {
    const other = right[index];
    if (part === other) {
      return true;
    }
    const { link } = part.marks;
    const { link: otherLink } = other.marks;
    return (
      part.type === other.type &&
      characterOf(part) === characterOf(other) &&
      sameMarks(
        withLink(part.marks, undefined),
        withLink(other.marks, undefined)
      ) &&
      link?.href === otherLink?.href &&
      link?.title === otherLink?.title &&
      (part.type !== "card" ||
        (other.type === "card" &&
          part.cardId === other.cardId &&
          part.title === other.title))
    );
  });

/** Whether two notes say the same, however each was written. */
export const sameBlocks = (left: Blocks, right: Blocks): boolean =>
  left.length === right.length &&
  left.every((block, index) => sameBlock(block, right[index]));

export const sameBlock = (left: Block, right: Block): boolean => {
  if (left === right) {
    return true;
  }
  if (left.type !== right.type) {
    return false;
  }
  if (isLeaf(left) && isLeaf(right)) {
    return (
      left.level === right.level &&
      (left.language ?? "") === (right.language ?? "") &&
      sameInline(left.inline, right.inline)
    );
  }
  if (isGroup(left) && isGroup(right)) {
    return (
      left.checked === right.checked &&
      (left.start ?? 1) === (right.start ?? 1) &&
      Boolean(left.header) === Boolean(right.header) &&
      sameBlocks(left.children, right.children)
    );
  }
  return true;
};

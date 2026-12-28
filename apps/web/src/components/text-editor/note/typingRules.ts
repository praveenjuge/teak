import { insertDivider, setBlock, toggleQuote, wrapInList } from "./blockEdits";
import {
  headLeaf,
  isCollapsed,
  type NoteState,
  spliceLeaf,
  stateAt,
} from "./edits";
import {
  type Group,
  holderOf,
  isGroup,
  isPlain,
  type ListType,
  leafAt,
  type MarkName,
  pathTo,
  replaceBlock,
  replaceLeaf,
  sliceInline,
  spliceInline,
  textOf,
  withMark,
} from "./note";

/**
 * Markdown typed in a line becomes what it says: `# ` a heading, `**bold**`
 * bold text. Each rule reads the line up to the caret, right after a
 * character was typed.
 */

type Rule = (
  state: NoteState,
  match: RegExpExecArray,
  leaf: number
) => NoteState | null;

/** The line without the characters that said what it is. */
const without = (state: NoteState, leaf: number, length: number): NoteState =>
  spliceLeaf(state, leaf, 0, length, []);

const list =
  (type: ListType): Rule =>
  (state, match, leaf) => {
    const { blocks, head } = without(state, leaf, match[0].length);
    return stateAt(
      wrapInList(
        blocks,
        leaf,
        type,
        type === "orderedList" ? Number(match[1]) : 1,
        type === "taskList" && match[1].toLowerCase() === "x"
      ),
      head
    );
  };

const BLOCK_RULES: readonly (readonly [RegExp, Rule])[] = [
  [
    /^(#{1,6})\s$/u,
    (state, match, leaf) =>
      setBlock({ level: match[1].length, type: "heading" })(
        without(state, leaf, match[0].length)
      ),
  ],
  [/^\s*([-+*])\s$/u, list("bulletList")],
  [/^(\d{1,9})\.\s$/u, list("orderedList")],
  [/^\s*\[([ xX]?)\]\s$/u, list("taskList")],
  [
    /^\s*>\s$/u,
    (state, match, leaf) => toggleQuote(without(state, leaf, match[0].length)),
  ],
  [
    /^(?:```|~~~)([a-z]*)[\s\n]$/u,
    (state, match, leaf) =>
      setBlock({ language: match[1] || null, type: "code" })(
        without(state, leaf, match[0].length)
      ),
  ],
  [
    /^(?:---|—-|___\s|\*\*\*\s)$/u,
    (state, match, leaf) =>
      insertDivider(without(state, leaf, match[0].length)),
  ],
];

/** `- [ ] ` in a list of plain items makes them to-dos. */
const taskInList = (
  state: NoteState,
  leaf: number,
  item: Group
): NoteState | null => {
  const typed = textOf(
    sliceInline(leafAt(state.blocks, leaf)?.inline ?? [], 0, state.head.offset)
  );
  const match = /^\[([ xX])\]\s$/u.exec(typed);
  const around = holderOf(state.blocks, item.id);
  if (!(match && around) || around.type !== "bulletList") {
    return null;
  }
  const { blocks, head } = without(state, leaf, match[0].length);
  return stateAt(
    replaceBlock(blocks, around.id, (block) =>
      isGroup(block)
        ? [
            {
              ...block,
              children: block.children.map((child) => ({
                ...child,
                checked: child.id === item.id && match[1] !== " ",
              })),
              type: "taskList",
            },
          ]
        : [block]
    ),
    head
  );
};

const MARK_RULES: readonly (readonly [RegExp, MarkName])[] = [
  [/(?:^|\s)(\*\*(?!\s+\*\*)([^*]+)\*\*(?!\s+\*\*))$/u, "bold"],
  [/(?:^|\s)(__(?!\s+__)([^_]+)__(?!\s+__))$/u, "bold"],
  [/(?:^|\s)(\*(?!\s+\*)([^*]+)\*(?!\s+\*))$/u, "italic"],
  [/(?:^|\s)(_(?!\s+_)([^_]+)_(?!\s+_))$/u, "italic"],
  [/(?:^|\s)(~~(?!\s+~~)([^~]+)~~(?!\s+~~))$/u, "strike"],
  [/(?:^|[^`])(`([^`]+)`)(?!`)$/u, "code"],
];

const applyMarkRule = (state: NoteState, leafId: number): NoteState | null => {
  const leaf = leafAt(state.blocks, leafId);
  if (!leaf) {
    return null;
  }
  const { offset } = state.head;
  const before = sliceInline(leaf.inline, 0, offset);
  const typed = textOf(before);
  for (const [pattern, name] of MARK_RULES) {
    const match = pattern.exec(typed);
    if (match) {
      const start = offset - match[1].length;
      const sign = (match[1].length - match[2].length) / 2;
      const written = sliceInline(before, start, offset);
      if (written.some(({ marks }) => marks.code)) {
        return null;
      }
      const marked = sliceInline(written, sign, sign + match[2].length).map(
        (part) => ({ ...part, marks: withMark(part.marks, name, true) })
      );
      const caret = { leaf: leafId, offset: start + match[2].length };
      const blocks = replaceLeaf(state.blocks, leafId, (one) => ({
        ...one,
        inline: spliceInline(one.inline, start, offset, marked),
      }));
      const marks = written[0]?.marks ?? {};
      return stateAt(blocks, caret, caret, withMark(marks, name, false));
    }
  }
  return null;
};

/** The note after the rule that what was just typed completes, if any. */
export const applyTypingRules = (state: NoteState): NoteState | null => {
  const leaf = headLeaf(state);
  if (!isCollapsed(state) || isPlain(leaf)) {
    return null;
  }
  const typed = textOf(sliceInline(leaf.inline, 0, state.head.offset));
  const path = pathTo(state.blocks, leaf.id);
  const holder = path.at(-2);
  const isItemLine =
    holder?.type === "item" &&
    isGroup(holder) &&
    holder.children[0].id === leaf.id;
  if (isItemLine) {
    const task = taskInList(state, leaf.id, holder);
    if (task) {
      return task;
    }
  } else if (
    holder?.type !== "cell" &&
    typed.length < 32 &&
    !sliceInline(leaf.inline, 0, typed.length).some(
      (part) => part.type !== "text" || part.marks.code
    )
  ) {
    for (const [pattern, rule] of BLOCK_RULES) {
      const match = pattern.exec(typed);
      // Only headings change their level; other rules are for plain lines.
      if (match && (leaf.type === "paragraph" || match[1]?.startsWith("#"))) {
        return rule(state, match, leaf.id);
      }
    }
  }
  return applyMarkRule(state, leaf.id);
};

/** Enter after ``` starts a code block. */
export const fenceOnEnter = (state: NoteState): NoteState | null => {
  const leaf = headLeaf(state);
  const match = /^(?:```|~~~)([a-z]*)$/u.exec(textOf(leaf.inline));
  return match &&
    leaf.type === "paragraph" &&
    isCollapsed(state) &&
    state.head.offset === match[0].length &&
    !holderOf(state.blocks, leaf.id)
    ? setBlock({ language: match[1] || null, type: "code" })(
        without(state, leaf.id, match[0].length)
      )
    : null;
};

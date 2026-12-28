import {
  cellAt,
  type Edit,
  headLeaf,
  insertInline,
  isCollapsed,
  typingMarks,
} from "./edits";
import { blocksText, insertBlocks, selectedBlocks } from "./fragments";
import {
  type Blocks,
  type Inline,
  isLeaf,
  isPlain,
  joinInline,
  paragraph,
  text,
} from "./note";
import type { NoteEditor } from "./noteEditor";
import { isLiteral, noteMarkdown, openNote } from "./noteMarkdown";

/**
 * The note's own Markdown on the clipboard, next to its plain text: what is
 * copied from one note keeps its formatting in another.
 */
const MARKDOWN = "text/markdown";

/** Puts the selection on the clipboard; false when nothing is selected. */
export const copySelection = (
  { state, view }: NoteEditor,
  data: DataTransfer
): boolean => {
  const now = state();
  if (isCollapsed(now)) {
    return false;
  }
  const blocks = selectedBlocks(now);
  data.clearData();
  data.setData("text/plain", blocksText(blocks));
  const [first] = blocks;
  if (!(blocks.length === 1 && first && isLeaf(first) && isPlain(first))) {
    data.setData(MARKDOWN, noteMarkdown(blocks));
    data.setData("text/html", view.selectedHtml());
  }
  return true;
};

/** One pasted line keeps the space before it, which Markdown drops. */
const withSpaceBefore = (
  inline: readonly Inline[],
  source: string
): readonly Inline[] =>
  joinInline([text(/^[ \t]*/u.exec(source)?.[0] ?? "")], inline);

/** Text no block can hold, a paragraph for each part between blank lines. */
const asParagraphs = (source: string): Blocks =>
  source
    .trim()
    .split(/\n[ \t]*\n\s*/u)
    .map((part) => paragraph([text(part)]));

/** Puts what was copied at the caret: Markdown as what it says. */
export const pasteNote =
  (data: DataTransfer): Edit =>
  (state) => {
    const plain = data.getData("text/plain").replace(/\r\n?/gu, "\n");
    const leaf = headLeaf(state);
    if (isPlain(leaf) && isCollapsed(state)) {
      return insertInline(state, [text(plain)]);
    }
    if (isLiteral(state.blocks)) {
      return insertInline(state, [text(plain)]);
    }
    const source = data.getData(MARKDOWN) || plain;
    const opened = openNote(source);
    const blocks = isLiteral(opened) ? asParagraphs(plain) : opened;
    const [first] = blocks;
    if (blocks.length === 1 && first?.type === "paragraph" && isLeaf(first)) {
      const marks = typingMarks(state);
      const isUnmarked = first.inline.every(
        (part) => part.type === "text" && Object.keys(part.marks).length === 0
      );
      const inline = isUnmarked
        ? first.inline.map((part) => ({ ...part, marks }))
        : first.inline;
      return insertInline(state, withSpaceBefore(inline, source));
    }
    if (cellAt(state.blocks, leaf.id)) {
      return blocks.some(({ type }) => type === "table")
        ? insertBlocks(state, blocks)
        : insertInline(state, [text(plain.trimEnd())]);
    }
    return insertBlocks(state, blocks);
  };

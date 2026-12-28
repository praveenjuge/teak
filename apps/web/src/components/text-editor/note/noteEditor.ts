import { Effect, type Scope } from "effect";
import { listen, resource } from "@/lib/scoped";
import { setBlock, toggleList, toggleQuote, toggleTask } from "./blockEdits";
import {
  breakLine,
  cellAt,
  deleteBackward,
  deleteBetween,
  deleteForward,
  deleteSelection,
  type Edit,
  endOf,
  headLeaf,
  indent,
  insertText,
  isCollapsed,
  marksAt,
  nextOffset,
  type NoteState,
  outdent,
  rangeOf,
  selectAll,
  spliceLeaf,
  splitLine,
  startOf,
  stateAt,
  toggleMark,
  typingMarks,
} from "./edits";
import { moveInTable } from "./tableChanges";
import {
  type History,
  NO_HISTORY,
  rebased,
  recorded,
  stepped,
} from "./history";
import { mergeBlocks, movedPoint, settled } from "./merge";
import {
  type Block,
  type Blocks,
  isGroup,
  isLeaf,
  isPlain,
  type Leaf,
  leafAt,
  leavesOf,
  lengthOf,
  type Marks,
  type Point,
  paragraph,
  pathTo,
  sameMarks,
  sliceInline,
  text,
  textOf,
  withMark,
} from "./note";
import { isWithinMarkdownLimit, noteMarkdown } from "./noteMarkdown";
import { makeNoteView, type NoteViewOptions } from "./noteView";
import { slideFrom } from "./taskSlide";
import { applyTypingRules, fenceOnEnter } from "./typingRules";

/**
 * The note being edited on the page: takes what the browser says was typed,
 * pressed or composed, changes the note, and draws it.
 */

export interface NoteEditorOptions extends Omit<NoteViewOptions, "editable"> {
  readonly blocks: Blocks;
  readonly editable: boolean;
  readonly element: HTMLElement;
  readonly maxTableRows: number;
  /** An edit, in the same turn as the key that made it. */
  readonly onEdit: (markdown: string) => void;
  readonly onLimitExceeded: () => void;
}

/** What to do with a key before the editor does; true once it has done it. */
export type KeyHandler = (key: EditorKey) => boolean;

export interface EditorKey {
  readonly alt: boolean;
  readonly event: Event;
  readonly key: string;
  /** Cmd on a Mac, Ctrl elsewhere. */
  readonly mod: boolean;
  readonly shift: boolean;
}

const SCROLL_MARGIN = 8;

const isMac = () => /Mac|iP(?:hone|ad|od)/u.test(navigator.platform);

const HEADING_KEY = /^Digit([1-6])$/u;

/** The edit a key with Mod held makes. */
const editForKey = (
  { alt, key, shift }: EditorKey,
  code: string
): Edit | null => {
  if (alt) {
    const level = HEADING_KEY.exec(code)?.[1] ?? /^[1-6]$/u.exec(key)?.[0];
    if (level) {
      return setBlock({ level: Number(level), type: "heading" }, true);
    }
    if (code === "Digit0" || key === "0") {
      return setBlock({ type: "paragraph" });
    }
    return code === "KeyC" || key === "c"
      ? setBlock({ language: null, type: "code" }, true)
      : null;
  }
  if (shift) {
    switch (code || key) {
      case "Digit7":
      case "7":
        return toggleList("orderedList");
      case "Digit8":
      case "8":
        return toggleList("bulletList");
      case "Digit9":
      case "9":
        return toggleList("taskList");
      default:
    }
    switch (key.toLowerCase()) {
      case "b":
        return toggleQuote;
      case "s":
        return toggleMark("strike");
      default:
        return null;
    }
  }
  switch (key.toLowerCase()) {
    case "b":
      return toggleMark("bold");
    case "i":
      return toggleMark("italic");
    default:
      return null;
  }
};

let lastInstance = 0;

export const makeNoteEditor = Effect.fnUntraced(function* (
  options: NoteEditorOptions
): Effect.fn.Return<NoteEditor, never, Scope.Scope> {
  const { element } = options;
  const document = element.ownerDocument;
  const dom = element.appendChild(document.createElement("div"));
  lastInstance += 1;
  const id = `note-${lastInstance}`;

  let editable = options.editable;
  let isClosed = false;
  let history: History = NO_HISTORY;
  let state: NoteState = stateAt(
    options.blocks,
    startOf(leavesOf(options.blocks)[0])
  );
  let markdown = noteMarkdown(state.blocks);
  /** The leaf an input method is writing in, which is the browser's till done. */
  let composing: { readonly leaf: number; readonly marks: Marks } | null = null;
  /** The note as typed, right after a rule changed it. */
  let beforeRule: NoteState | null = null;
  /** An edit the browser made anyway: done again once it has. */
  let uncancelled: Edit | null = null;
  let prevented: string | null = null;
  let composed = "";
  /** The word an Android keyboard sent together with Return. */
  let returned: string | null = null;
  let isTripleClick = false;
  let isMovingBack = false;
  const listeners = new Set<() => void>();
  const keyHandlers: KeyHandler[] = [];

  const view = makeNoteView(dom, { ...options, editable: () => editable });
  const isFocused = () => dom.contains(document.activeElement);
  const hasCaret = () => document.activeElement === dom;

  const tell = () => {
    for (const listener of listeners) {
      listener();
    }
  };

  // Changing the note

  const draw = () => {
    // Moving a to-do takes the focus from its checkbox.
    const focused = isFocused() ? document.activeElement : null;
    if (!composing) {
      view.draw(state.blocks);
    }
    if (focused instanceof HTMLElement && !isFocused()) {
      (focused.isConnected ? focused : dom).focus({ preventScroll: true });
    }
    view.decorate(state);
    if (hasCaret() && !composing) {
      view.showSelection(state);
    }
  };

  /** A line shown only for the caret goes once the caret has left it. */
  const withoutGhosts = (next: NoteState): NoteState => {
    const isLeft = (block: Block) =>
      isLeaf(block) &&
      block.ghost &&
      block.id !== next.head.leaf &&
      block.id !== next.anchor.leaf;
    return next.blocks.some(isLeft)
      ? { ...next, blocks: next.blocks.filter((block) => !isLeft(block)) }
      : next;
  };

  /**
   * Takes the next state. `kind` names a step that joins others of its kind,
   * such as typing; `composed` leaves the text on the page as it is.
   */
  const commit = (next: NoteState, kind: string | null = null): boolean => {
    if (isClosed) {
      return false;
    }
    const tidy = withoutGhosts(settled(next));
    const isEdit = tidy.blocks !== state.blocks;
    beforeRule = null;
    if (!isEdit) {
      state = tidy;
      draw();
      tell();
      return true;
    }
    const written = noteMarkdown(tidy.blocks);
    if (!(editable && isWithinMarkdownLimit(written))) {
      if (editable) {
        queueMicrotask(options.onLimitExceeded);
      }
      view.redraw(state.blocks);
      draw();
      return false;
    }
    history = recorded(history, state, kind, performance.now());
    state = tidy;
    draw();
    if (written !== markdown) {
      markdown = written;
      options.onEdit(markdown);
    }
    tell();
    return true;
  };

  /** Runs an edit; false when it can't be made here. */
  const run = (edit: Edit, kind: string | null = null): boolean => {
    if (!editable || isClosed) {
      return false;
    }
    const next = edit(state);
    if (!next) {
      return false;
    }
    commit(next, kind);
    showCaret();
    return true;
  };

  const applyRules = () => {
    const typed = state;
    const next = editable ? applyTypingRules(state) : null;
    if (next && commit(next)) {
      beforeRule = typed;
    }
  };

  const type = (value: string) => {
    if (!editable) {
      return;
    }
    if (commit(insertText(state, value), "type")) {
      applyRules();
    }
    showCaret();
  };

  const step = (back: boolean) => {
    const next = editable ? stepped(history, state, back) : null;
    if (!next) {
      return;
    }
    const [steps, earlier] = next;
    commit(earlier);
    history = steps;
    showCaret();
  };

  const select = (anchor: Point, head: Point = anchor) => {
    commit({ ...state, anchor, head, marks: null });
  };

  // The caret

  /** Scrolls whatever holds the note until the caret is in view. */
  const showCaret = () => {
    if (!hasCaret()) {
      return;
    }
    const caret = view.rectOf(state.head);
    if (!caret || (caret.height === 0 && caret.top === 0)) {
      return;
    }
    let { bottom, top } = caret;
    for (
      let holder: HTMLElement | null = dom.parentElement;
      holder;
      holder = holder.parentElement
    ) {
      const isPage = holder === document.documentElement;
      if (!isPage && holder.scrollHeight <= holder.clientHeight) {
        continue;
      }
      const { overflowY } = getComputedStyle(holder);
      if (!isPage && overflowY !== "auto" && overflowY !== "scroll") {
        continue;
      }
      const room = isPage
        ? { bottom: window.innerHeight, top: 0 }
        : holder.getBoundingClientRect();
      const above = room.top + SCROLL_MARGIN - top;
      const below = bottom + SCROLL_MARGIN - room.bottom;
      const by = above > 0 ? -above : Math.max(0, below);
      if (by !== 0) {
        holder.scrollBy({ behavior: "instant", top: by });
        top -= by;
        bottom -= by;
      }
    }
  };

  /** Takes the caret from the page, where a click or an arrow key moved it. */
  const readCaret = () => {
    if (composing || !hasCaret()) {
      return;
    }
    const read = view.readSelection();
    if (!read) {
      return;
    }
    let { head } = read;
    const { anchor } = read;
    // A triple click takes in the start of the next line too.
    if (isTripleClick && head.offset === 0 && head.leaf !== anchor.leaf) {
      const line = leafAt(state.blocks, anchor.leaf);
      head = line ? endOf(line) : head;
    }
    if (
      anchor.leaf !== state.anchor.leaf ||
      anchor.offset !== state.anchor.offset ||
      head.leaf !== state.head.leaf ||
      head.offset !== state.head.offset
    ) {
      history = { ...history, open: null };
      select(anchor, head);
    } else if (head === anchor) {
      // Safari and Chrome can leave the caret beside a divider, or an iPhone
      // at a to-do's checkbox, where they take no typing.
      const leaves = leavesOf(state.blocks);
      const before = leaves[leaves.indexOf(headLeaf(state)) - 1];
      if (isMovingBack && before && !view.isCaretInText()) {
        select(endOf(before));
      } else {
        view.showSelection(state);
      }
    }
    isMovingBack = false;
  };

  const focus = () => {
    dom.focus({ preventScroll: true });
    view.showSelection(state);
    showCaret();
  };

  // Text the browser wrote

  /** Takes a leaf's text from the page after the browser changed it. */
  const readText = () => {
    const at = composing?.leaf ?? view.readSelection()?.head.leaf;
    const leaf = at === undefined ? undefined : leafAt(state.blocks, at);
    const page = leaf && view.textOnPage(leaf.id);
    if (!(leaf && page)) {
      view.redraw(state.blocks);
      draw();
      return;
    }
    const old = textOf(leaf.inline);
    const now = page.text;
    const caret = page.caret ?? now.length;
    // What follows the caret didn't change, unless the browser says so.
    const isAfterSame = old.endsWith(now.slice(caret));
    let end = 0;
    const most = Math.min(
      old.length,
      isAfterSame ? now.length - caret : now.length
    );
    while (end < most && old.at(-1 - end) === now.at(-1 - end)) {
      end += 1;
    }
    let start = 0;
    while (
      start < Math.min(old.length, now.length) - end &&
      old[start] === now[start]
    ) {
      start += 1;
    }
    const typed = now.slice(start, now.length - end);
    const isEdit = typed !== "" || start < old.length - end;
    if (isEdit) {
      const marks = composing?.marks ?? state.marks ?? marksAt(leaf, start);
      const next = spliceLeaf(
        state,
        leaf.id,
        start,
        old.length - end,
        typed ? [text(typed, isPlain(leaf) ? {} : marks)] : []
      );
      const point = { leaf: leaf.id, offset: caret };
      const isTaken = commit(
        { ...next, anchor: point, head: point },
        composing ? "compose" : "type"
      );
      if (!isTaken) {
        composing = null;
        return;
      }
    }
    if (!composing) {
      const taken = leafAt(state.blocks, leaf.id);
      if (taken) {
        view.adopt(taken);
        draw();
      }
      if (typed) {
        applyRules();
      }
    }
  };

  // Keys

  const isLastLine = (back: boolean) => {
    const leaf = headLeaf(state);
    const caret = view.rectOf(state.head);
    const line = view.elementOf(leaf.id)?.getBoundingClientRect();
    if (!(caret && line)) {
      return true;
    }
    const lineHeight = Math.max(caret.height, 1);
    return back
      ? caret.top - line.top < lineHeight
      : line.bottom - caret.bottom < lineHeight;
  };

  /**
   * An arrow key past a table, code or a divider at either end of the note,
   * where there is no line to go to, shows one.
   */
  const leaveBlock = (back: boolean): boolean => {
    const { blocks } = state;
    const leaf = headLeaf(state);
    const [top] = pathTo(blocks, leaf.id);
    const index = blocks.indexOf(top);
    const beside = blocks[index + (back ? -1 : 1)];
    const isEnd = (at: number) => at === (back ? 0 : blocks.length - 1);
    const cell = cellAt(blocks, leaf.id);
    const isAtEdge =
      beside?.type === "divider"
        ? isEnd(index + (back ? -1 : 1))
        : isEnd(index) &&
          (leaf.type === "code" ||
            (cell !== null && cell.row === (back ? 0 : cell.rows.length - 1)));
    const value = textOf(leaf.inline);
    const isOnEdgeLine =
      leaf.type === "code"
        ? !(
            back
              ? value.slice(0, state.head.offset)
              : value.slice(state.head.offset)
          ).includes("\n")
        : isLastLine(back);
    if (!(editable && isCollapsed(state) && isAtEdge && isOnEdgeLine)) {
      return false;
    }
    const ghost: Leaf = { ...paragraph(), ghost: true };
    commit(
      stateAt(back ? [ghost, ...blocks] : [...blocks, ghost], startOf(ghost))
    );
    showCaret();
    return true;
  };

  /** An arrow key next to a card link selects it before going past. */
  const besidePill = (back: boolean): boolean => {
    if (!isCollapsed(state)) {
      return false;
    }
    const { leaf, offset } = state.head;
    const { inline } = headLeaf(state);
    const from = back ? offset - 1 : offset;
    if (from < 0) {
      return false;
    }
    const [part] = sliceInline(inline, from, from + 1);
    if (part?.type === "card") {
      select({ leaf, offset: from }, { leaf, offset: from + 1 });
      return true;
    }
    // Past the end of a line that ends in code: what comes next isn't.
    const marks = typingMarks(state);
    if (!back && offset === lengthOf(inline) && marks.code) {
      commit({ ...state, marks: withMark(marks, "code", false) });
      return true;
    }
    return false;
  };

  const enter: Edit = (now) => {
    const down = cellAt(now.blocks, now.head.leaf)
      ? moveInTable("down", options.maxTableRows)(now)
      : null;
    return down ?? fenceOnEnter(now) ?? splitLine(now);
  };

  const newLine: Edit = (now) =>
    cellAt(now.blocks, now.head.leaf) ? enter(now) : breakLine(now);

  const undoRule = () => {
    const typed = beforeRule;
    if (typed) {
      commit(typed);
    }
    return typed !== null;
  };

  const handled = (key: EditorKey) =>
    keyHandlers.some((handler) => handler(key));

  const keyFrom = (event: KeyboardEvent): EditorKey => ({
    alt: event.altKey,
    event,
    key: event.key,
    mod: isMac() ? event.metaKey : event.ctrlKey,
    shift: event.shiftKey,
  });

  const plainKey = (key: string, event: Event): EditorKey => ({
    alt: false,
    event,
    key,
    mod: false,
    shift: false,
  });

  const pressed = (key: EditorKey, code: string): boolean => {
    const { alt, mod, shift } = key;
    if (mod) {
      const name = key.key.toLowerCase();
      if (name === "a" && !(alt || shift)) {
        commit(selectAll(state));
        return true;
      }
      if (name === "z" || (name === "y" && !isMac())) {
        step(name === "z" && !shift);
        return true;
      }
      const edit = editForKey(key, code);
      if (edit) {
        run(edit);
      }
      return edit !== null;
    }
    if (alt || (key.event as KeyboardEvent).ctrlKey) {
      return false;
    }
    switch (key.key) {
      case "ArrowDown":
      case "ArrowUp":
        return !shift && leaveBlock(key.key === "ArrowUp");
      case "ArrowLeft":
      case "ArrowRight":
        return !shift && besidePill(key.key === "ArrowLeft");
      case "Backspace":
      case "Delete": {
        // Safari says nothing of a deletion where it has nothing to delete.
        const back = key.key === "Backspace";
        const edge = back ? 0 : endOf(headLeaf(state)).offset;
        if (shift || !isCollapsed(state) || state.head.offset !== edge) {
          return false;
        }
        if (!(back && undoRule())) {
          run(back ? deleteBackward : deleteForward, "delete");
        }
        return true;
      }
      case "Tab": {
        if (!editable) {
          return false;
        }
        const move = moveInTable(
          shift ? "previous" : "next",
          options.maxTableRows
        );
        return run(move) || run(shift ? outdent : indent);
      }
      default:
        return false;
    }
  };

  const onKeyDown = (event: KeyboardEvent) => {
    // An input method's own keys, and the Enter that ends it in Safari.
    if (
      event.defaultPrevented ||
      event.isComposing ||
      event.keyCode === 229 ||
      (event.target !== dom && !/^[yz]$/iu.test(event.key))
    ) {
      return;
    }
    readCaret();
    const key = keyFrom(event);
    if (handled(key) || pressed(key, event.code)) {
      event.preventDefault();
    } else {
      isMovingBack = event.key === "ArrowLeft" || event.key === "ArrowUp";
    }
  };

  // Input

  const textOfEvent = (event: InputEvent) =>
    event.data ?? event.dataTransfer?.getData("text/plain") ?? "";

  /** The part of one line the browser says it will change. */
  const targetOf = (event: InputEvent) => {
    const [range] = event.getTargetRanges?.() ?? [];
    if (!range) {
      return null;
    }
    const from = view.pointAt(range.startContainer, range.startOffset);
    const to = view.pointAt(range.endContainer, range.endOffset);
    return from && to && from.leaf === to.leaf ? { from, to } : null;
  };

  const deletion =
    (event: InputEvent, back: boolean): Edit =>
    (now) => {
      const character = back ? deleteBackward : deleteForward;
      if (!isCollapsed(now)) {
        return deleteSelection(now);
      }
      const target = targetOf(event);
      if (
        target &&
        target.from.leaf === now.head.leaf &&
        target.from.offset < target.to.offset
      ) {
        // Firefox means to take only part of some emoji.
        const { leaf, offset } = now.head;
        const next = nextOffset(textOf(headLeaf(now).inline), offset, back);
        const from = Math.min(target.from.offset, offset, next);
        const to = Math.max(target.to.offset, offset, next);
        return deleteBetween(now, leaf, from, to);
      }
      const isCharacter = event.inputType.startsWith("deleteContent");
      const end = back ? 0 : endOf(headLeaf(now)).offset;
      return isCharacter || now.head.offset === end
        ? character(now)
        : deleteBetween(now, now.head.leaf, now.head.offset, end);
    };

  const FORMATS: Record<string, Edit> = {
    formatBold: toggleMark("bold"),
    formatItalic: toggleMark("italic"),
    formatStrikeThrough: toggleMark("strike"),
  };

  /** What an input event asks for; null for one that is typed text. */
  const editFor = (event: InputEvent): Edit | null => {
    const { inputType } = event;
    if (inputType === "insertParagraph") {
      return enter;
    }
    if (inputType === "insertLineBreak") {
      return newLine;
    }
    return inputType.startsWith("delete")
      ? deletion(event, !inputType.endsWith("Forward"))
      : (FORMATS[inputType] ?? null);
  };

  /**
   * Whether the browser can write this itself: a character typed in the
   * middle of text that gets that text's formatting. Phones correct what was
   * typed only where they typed it.
   */
  const canWriteItself = (event: InputEvent) => {
    const selection = document.getSelection();
    const node = selection?.anchorNode;
    if (
      event.inputType !== "insertText" ||
      !(isCollapsed(state) && node instanceof Text) ||
      !event.data ||
      event.data.includes("\n") ||
      targetOf(event)?.from.offset !== state.head.offset
    ) {
      return false;
    }
    const leaf = headLeaf(state);
    const offset = selection?.anchorOffset ?? 0;
    const inside = marksAt(leaf, state.head.offset);
    return (
      offset > 0 &&
      node.data.length > 0 &&
      !leaf.ghost &&
      (!state.marks || sameMarks(state.marks, inside)) &&
      sameMarks(
        inside,
        sliceInline(leaf.inline, state.head.offset - 1, state.head.offset)[0]
          ?.marks ?? {}
      )
    );
  };

  const onBeforeInput = (event: InputEvent) => {
    if (event.target !== dom) {
      return;
    }
    const { inputType } = event;
    const edit = editFor(event);
    prevented = null;
    if (composing || event.isComposing) {
      // The browser writes; only what reaches past the line is done again.
      const target = targetOf(event);
      uncancelled =
        edit && !(target && inputType.startsWith("delete")) ? edit : null;
      const written = event.data ?? "";
      returned =
        inputType === "insertCompositionText" && written.endsWith("\n")
          ? written.slice(0, -1)
          : null;
      return;
    }
    readCaret();
    if (inputType === "insertCompositionText" || !editable) {
      return;
    }
    if (inputType === "historyUndo" || inputType === "historyRedo") {
      event.preventDefault();
      step(inputType === "historyUndo");
      return;
    }
    if (edit && !event.cancelable) {
      uncancelled = edit;
      return;
    }
    if (!edit && (canWriteItself(event) || !textOfEvent(event))) {
      return;
    }
    event.preventDefault();
    prevented = inputType;
    if (inputType === "insertParagraph" && handled(plainKey("Enter", event))) {
      return;
    }
    if (
      inputType === "deleteContentBackward" &&
      isCollapsed(state) &&
      undoRule()
    ) {
      return;
    }
    if (edit) {
      run(edit, inputType.startsWith("delete") ? "delete" : null);
      return;
    }
    if (!inputType.startsWith("insert")) {
      return;
    }
    const value = textOfEvent(event);
    const target = targetOf(event);
    if (target && isCollapsed(state) && target.from.offset < target.to.offset) {
      select(target.from, target.to);
    }
    type(value);
  };

  const onInput = (event: Event) => {
    if (event.target !== dom) {
      return;
    }
    const edit = uncancelled;
    uncancelled = null;
    if (edit) {
      composing = null;
      view.redraw(state.blocks);
      draw();
      run(edit);
      return;
    }
    if (prevented && (event as InputEvent).inputType === prevented) {
      // Chrome on Android deletes a letter although it was told not to.
      prevented = null;
      view.redraw(state.blocks);
      draw();
      return;
    }
    if (composing && returned !== null) {
      return;
    }
    composed = (event as InputEvent).data ?? "";
    readText();
  };

  /** Ends a word that came with Return: the word first, then a new line. */
  const endWithReturn = (word: string, event: Event) => {
    composing = null;
    view.redraw(state.blocks);
    draw();
    const { leaf, offset } = state.head;
    const start = offset - composed.length;
    const before = textOf(headLeaf(state).inline).slice(0, offset);
    if (word !== composed && before.endsWith(composed)) {
      select({ leaf, offset: start }, state.head);
      commit(insertText(state, word), "compose");
    }
    applyRules();
    if (!handled(plainKey("Enter", event))) {
      run(enter);
    }
  };

  const onCompositionStart = () => {
    composed = "";
    returned = null;
    readCaret();
    const { from, to } = rangeOf(state);
    const marks = typingMarks(state);
    if (from.leaf !== to.leaf) {
      // The browser would join the lines its own way.
      commit(deleteSelection(state));
    }
    composing = { leaf: state.head.leaf, marks };
    history = { ...history, open: null };
  };

  const onCompositionEnd = (event: Event) => {
    if (!composing) {
      return;
    }
    if (returned !== null) {
      const word = returned;
      returned = null;
      endWithReturn(word, event);
      return;
    }
    readText();
    const leaf = composing && leafAt(state.blocks, composing.leaf);
    composing = null;
    history = { ...history, open: null };
    if (leaf) {
      view.adopt(leaf);
    }
    draw();
    applyRules();
    tell();
  };

  // To-dos

  const onChange = (event: Event) => {
    const checkbox = event.target;
    if (!(checkbox instanceof HTMLInputElement)) {
      return;
    }
    const item = checkbox.closest("li");
    const task = item ? view.idOf(item) : undefined;
    if (task === undefined || !editable) {
      return;
    }
    const tops = new Map(
      Array.from(item?.parentElement?.children ?? [], (one) => [
        one as HTMLElement,
        one.getBoundingClientRect().top,
      ])
    );
    commit(toggleTask(task)(state) ?? state);
    slideFrom(tops);
    checkbox.focus({ preventScroll: true });
  };

  // The mouse

  const onMouseDown = (event: MouseEvent) => {
    isTripleClick = event.detail >= 3;
    const { target } = event;
    if (!(target instanceof Element)) {
      return;
    }
    const pill = target.closest("[data-card-link-pill]");
    if (pill?.parentNode) {
      const index = Array.from(pill.parentNode.childNodes).indexOf(
        pill as ChildNode
      );
      const from = view.pointAt(pill.parentNode, index);
      if (from) {
        event.preventDefault();
        dom.focus({ preventScroll: true });
        select(from, { ...from, offset: from.offset + 1 });
      }
      return;
    }
    const last = state.blocks.at(-1);
    const below = last && view.elementOf(last.id)?.getBoundingClientRect();
    if (
      target === dom &&
      editable &&
      last &&
      below &&
      event.clientY > below.bottom &&
      last.type !== "paragraph" &&
      (isGroup(last) ? last.type === "table" : last.type !== "literal")
    ) {
      // Below a table, code or a divider that ends the note there is no line.
      event.preventDefault();
      const ghost: Leaf = { ...paragraph(), ghost: true };
      dom.focus({ preventScroll: true });
      commit(stateAt([...state.blocks, ghost], startOf(ghost)));
    }
  };

  // Living on the page

  dom.className = "note-editor";
  dom.setAttribute("translate", "no");
  dom.tabIndex = 0;
  const setEditable = (next: boolean) => {
    editable = next;
    dom.contentEditable = String(next);
    view.refreshTasks();
  };
  setEditable(editable);
  draw();
  yield* resource(() => () => {
    isClosed = true;
    listeners.clear();
    view.clear();
    dom.remove();
  });
  yield* listen(dom, "keydown", onKeyDown);
  yield* listen(dom, "beforeinput", onBeforeInput);
  yield* listen(dom, "input", onInput);
  yield* listen(dom, "compositionstart", onCompositionStart);
  yield* listen(dom, "compositionend", onCompositionEnd);
  yield* listen(dom, "change", onChange);
  yield* listen(dom, "mousedown", onMouseDown);
  yield* listen(dom, "focusin", tell);
  yield* listen(dom, "focusout", () => {
    queueMicrotask(() => {
      if (!isClosed) {
        tell();
      }
    });
  });
  yield* listen(document, "selectionchange", readCaret);

  return {
    dom,
    focus,
    id,
    isClosed: () => isClosed,
    isEditable: () => editable,
    isFocused,
    markdown: () => markdown,
    onChange: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    onKey: (handler) => {
      keyHandlers.push(handler);
      return () => {
        keyHandlers.splice(keyHandlers.indexOf(handler), 1);
      };
    },
    replace: (blocks) => {
      const merged = mergeBlocks(state.blocks, blocks);
      const next = {
        ...state,
        anchor: movedPoint(state.blocks, merged, state.anchor),
        blocks: merged,
        head: movedPoint(state.blocks, merged, state.head),
      };
      history = rebased(history, state.blocks, merged);
      state = next;
      beforeRule = null;
      markdown = noteMarkdown(state.blocks);
      draw();
      tell();
    },
    redecorate: () => view.decorate(state),
    run,
    select,
    setEditable: (next) => {
      setEditable(next);
      tell();
    },
    state: () => state,
    step,
    type,
    view,
  };
});

export interface NoteEditor {
  readonly dom: HTMLElement;
  readonly focus: () => void;
  readonly id: string;
  readonly isClosed: () => boolean;
  readonly isEditable: () => boolean;
  readonly isFocused: () => boolean;
  readonly markdown: () => string;
  /** Called after every change to the note, the selection or the focus. */
  readonly onChange: (listener: () => void) => () => void;
  /** Gets keys before the editor does, the first added first. */
  readonly onKey: (handler: KeyHandler) => () => void;
  /** Draws the placeholders again, for another language. */
  readonly redecorate: () => void;
  /** The note as written elsewhere, which undo leaves alone. */
  readonly replace: (blocks: Blocks) => void;
  readonly run: (edit: Edit, kind?: string | null) => boolean;
  readonly select: (anchor: Point, head?: Point) => void;
  readonly setEditable: (editable: boolean) => void;
  readonly state: () => NoteState;
  readonly step: (back: boolean) => void;
  /** Writes text at the caret as if it were typed. */
  readonly type: (value: string) => void;
  readonly view: ReturnType<typeof makeNoteView>;
}

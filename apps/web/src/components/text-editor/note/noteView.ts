import "../editor.css";
import { isCollapsed, type NoteState, rangeOf, selectedCells } from "./edits";
import {
  type Block,
  type Blocks,
  BREAK_CHARACTER,
  type CardPill,
  type Group,
  holderOf,
  type Inline,
  isGroup,
  isLeaf,
  isPlain,
  type Leaf,
  leafAt,
  type Marks,
  PILL_CHARACTER,
  type Point,
  sameMarks,
  textOf,
} from "./note";

/**
 * The note on the page. Each block has an element it keeps, and drawing the
 * note changes only what differs, so the browser's caret, spelling marks and
 * input method are left alone.
 */

/** One card link's element, drawn by whoever knows the cards. */
export interface PillElement {
  readonly close: () => void;
  readonly element: HTMLElement;
  readonly select: (selected: boolean) => void;
}

export interface NoteViewOptions {
  /** To-dos can be ticked, also in a note that is only read. */
  readonly canTick: () => boolean;
  readonly editable: () => boolean;
  readonly headerPlaceholder: () => string;
  readonly makePill: (pill: CardPill) => PillElement;
  readonly placeholder: () => string;
  readonly taskLabel: (text: string) => string;
}

interface PillView extends PillElement {
  readonly pill: CardPill;
}

interface BlockView {
  block: Block;
  /** Where the block's text or its blocks go. */
  readonly content: HTMLElement;
  readonly element: HTMLElement;
  readonly kind: string;
  nodes: readonly Node[];
  pills: readonly PillView[];
  /** Elements in the text, to tell when the browser has added some. */
  size: number;
}

const WRAPPERS = [
  ["bold", "strong"],
  ["italic", "em"],
  ["strike", "s"],
  ["code", "code"],
] as const;

/** What an element is drawn as; another kind needs another element. */
const kindOf = (block: Block): string => {
  if (isLeaf(block)) {
    return `${block.type}${block.level ?? ""}`;
  }
  return isGroup(block)
    ? `${block.type}${block.checked === undefined ? "" : "-task"}${block.header ? "-header" : ""}`
    : block.type;
};

const wrapperTags = (marks: Marks) => [
  ...(marks.link ? [marks.link] : []),
  ...WRAPPERS.filter(([name]) => marks[name]).map(([, tag]) => tag),
];

export const makeNoteView = (root: HTMLElement, options: NoteViewOptions) => {
  const document = root.ownerDocument;
  const views = new Map<number, BlockView>();
  const leafIds = new WeakMap<Node, number>();
  /** Line breaks in the text; any other `br` only holds a line open. */
  const breaks = new WeakSet<Node>();
  const pillNodes = new WeakSet<Node>();
  let selectedPill: PillView | null = null;
  let marked: readonly HTMLElement[] = [];

  const create = <Tag extends keyof HTMLElementTagNameMap>(
    tag: Tag,
    ...children: Node[]
  ) => {
    const element = document.createElement(tag);
    element.append(...children);
    return element;
  };

  // Text

  const filler = () => {
    const element = create("br");
    element.className = "note-filler";
    return element;
  };

  /** Browsers put no caret after a card link that ends a line without this. */
  const afterPill = () => {
    const element = create("img");
    element.alt = "";
    element.className = "note-filler";
    return element;
  };

  const wrapperFor = (wrapper: ReturnType<typeof wrapperTags>[number]) => {
    if (typeof wrapper === "string") {
      return create(wrapper);
    }
    const link = create("a");
    link.href = wrapper.href;
    link.rel = "noopener noreferrer nofollow";
    link.target = "_blank";
    if (wrapper.title) {
      link.title = wrapper.title;
    }
    return link;
  };

  const isSameShape = (view: BlockView, inline: readonly Inline[]) => {
    const old = isLeaf(view.block) ? view.block.inline : [];
    const needsFiller = (parts: readonly Inline[]) =>
      parts.at(-1)?.type !== "text" || textOf(parts).endsWith("\n");
    return (
      inline.length > 0 &&
      old.length === inline.length &&
      needsFiller(old) === needsFiller(inline) &&
      old.every((part, index) => {
        const next = inline[index];
        return (
          part === next ||
          (part.type === next.type &&
            part.type !== "card" &&
            sameMarks(part.marks, next.marks))
        );
      })
    );
  };

  /** Changes only the characters that differ, so spelling marks stay. */
  const setText = (node: Text, value: string) => {
    const old = node.data;
    if (old === value) {
      return;
    }
    let start = 0;
    while (start < old.length && old[start] === value[start]) {
      start += 1;
    }
    let end = 0;
    while (
      end < Math.min(old.length, value.length) - start &&
      old.at(-1 - end) === value.at(-1 - end)
    ) {
      end += 1;
    }
    node.replaceData(
      start,
      old.length - start - end,
      value.slice(start, value.length - end)
    );
  };

  const drawInline = (view: BlockView, leaf: Leaf) => {
    const { inline } = leaf;
    if (isSameShape(view, inline) && isUntouched(view)) {
      inline.forEach((part, index) => {
        const node = view.nodes[index];
        if (part.type === "text" && node instanceof Text) {
          setText(node, part.text);
        }
      });
      return;
    }
    const spare = [...view.pills];
    const pills: PillView[] = [];
    const nodes: Node[] = [];
    const tops: Node[] = [];
    let open: { element: HTMLElement; wrapper: unknown }[] = [];
    for (const part of inline) {
      const wrappers = wrapperTags(part.marks);
      let shared = 0;
      while (
        shared < open.length &&
        open[shared].wrapper === wrappers[shared]
      ) {
        shared += 1;
      }
      open = open.slice(0, shared);
      const add = (node: Node) =>
        open.length > 0
          ? open[open.length - 1].element.append(node)
          : tops.push(node);
      for (const wrapper of wrappers.slice(shared)) {
        const element = wrapperFor(wrapper);
        add(element);
        open.push({ element, wrapper });
      }
      let node: Node;
      if (part.type === "text") {
        node = document.createTextNode(part.text);
      } else if (part.type === "break") {
        node = create("br");
        breaks.add(node);
      } else {
        const kept = spare.findIndex(
          ({ pill }) => pill.cardId === part.cardId && pill.title === part.title
        );
        const [pill] =
          kept >= 0
            ? spare.splice(kept, 1)
            : [{ ...options.makePill(part), pill: part }];
        pills.push(pill);
        node = pill.element;
        pillNodes.add(node);
      }
      add(node);
      nodes.push(node);
    }
    const last = inline.at(-1);
    if (last?.type === "card") {
      tops.push(afterPill(), filler());
    } else if (last?.type !== "text" || textOf([last]).endsWith("\n")) {
      tops.push(filler());
    }
    view.content.replaceChildren(...tops);
    for (const pill of spare) {
      pill.close();
    }
    view.nodes = nodes;
    view.pills = pills;
    view.size = elementsIn(view.content);
  };

  /** Elements in a line, a card link's own left out: it draws those later. */
  const elementsIn = (node: Node): number =>
    Array.from(node.childNodes).reduce(
      (count, child) =>
        child instanceof Element
          ? count + 1 + (pillNodes.has(child) ? 0 : elementsIn(child))
          : count,
      0
    );

  /** Whether the text on the page is still as it was drawn. */
  const isUntouched = (view: BlockView) =>
    view.nodes.length > 0 &&
    view.nodes.every((node) => view.content.contains(node)) &&
    elementsIn(view.content) === view.size &&
    textIn(view.content) === textOf(view.nodes.map(inlineIn));

  const inlineIn = (node: Node): Inline => {
    if (node instanceof Text) {
      return { marks: {}, text: node.data, type: "text" };
    }
    return pillNodes.has(node)
      ? { cardId: "", marks: {}, title: "", type: "card" }
      : { marks: {}, type: "break" };
  };

  // Blocks

  const drawTask = (view: BlockView, item: Group) => {
    const checkbox = view.element.querySelector("input");
    if (checkbox) {
      const line = item.children[0];
      checkbox.checked = Boolean(item.checked);
      checkbox.disabled = !options.canTick();
      checkbox.ariaLabel = options.taskLabel(
        isLeaf(line) ? textOf(line.inline) : ""
      );
    }
    view.element.dataset.checked = String(Boolean(item.checked));
  };

  const makeView = (block: Block): BlockView => {
    let element: HTMLElement;
    let content: HTMLElement;
    if (isLeaf(block)) {
      if (block.type === "code") {
        content = create("code");
        element = create("pre", content);
      } else if (block.type === "literal") {
        element = create("div");
        element.dataset.literalMarkdown = "";
        content = element;
      } else {
        element = document.createElement(
          block.type === "heading" ? `h${block.level ?? 1}` : "p"
        );
        content = element;
      }
      leafIds.set(content, block.id);
    } else if (!isGroup(block)) {
      element = create("hr");
      element.contentEditable = "false";
      content = element;
    } else if (block.type === "table") {
      content = create("tbody");
      element = create("div", create("table", content));
      element.className = "tableWrapper";
    } else if (block.type === "item" && block.checked !== undefined) {
      const checkbox = create("input");
      checkbox.type = "checkbox";
      // Only the box itself: a caret that slides on to a label that can't be
      // edited closes the keyboard on Android.
      checkbox.contentEditable = "false";
      const label = create("label", checkbox, create("span"));
      content = create("div");
      element = create("li", label, content);
      element.dataset.type = "taskItem";
    } else {
      const tags = {
        bulletList: "ul",
        cell: block.header ? "th" : "td",
        item: "li",
        orderedList: "ol",
        quote: "blockquote",
        row: "tr",
        taskList: "ul",
      } as const;
      element = create(tags[block.type]);
      if (block.type === "taskList") {
        element.dataset.type = "taskList";
      }
      content = element;
    }
    return {
      block,
      content,
      element,
      kind: kindOf(block),
      nodes: [],
      pills: [],
      size: 0,
    };
  };

  /** `drawn` is every block on the page, to find those that have gone. */
  const drawBlock = (block: Block, drawn: Set<number>): BlockView => {
    const kept = views.get(block.id);
    const isNew = kept?.kind !== kindOf(block);
    const view = kept && !isNew ? kept : makeView(block);
    if (isNew) {
      for (const pill of kept?.pills ?? []) {
        pill.close();
      }
      views.set(block.id, view);
    }
    drawn.add(block.id);
    const isSame = !isNew && view.block === block;
    if (isLeaf(block)) {
      if (!isSame) {
        drawInline(view, block);
        view.block = block;
        if (block.type === "code") {
          view.content.className = block.language
            ? `language-${block.language}`
            : "";
        }
      }
      return view;
    }
    if (isGroup(block)) {
      if (isSame) {
        for (const child of block.children) {
          drawBlock(child, drawn);
        }
        return view;
      }
      if (block.checked !== undefined) {
        drawTask(view, block);
      }
      if (block.type === "orderedList") {
        (view.element as HTMLOListElement).start = block.start ?? 1;
      }
      drawChildren(view.content, block.children, drawn);
    }
    view.block = block;
    return view;
  };

  const drawChildren = (
    holder: HTMLElement,
    blocks: Blocks,
    drawn: Set<number>
  ) => {
    // Drawing a block can take others out of here, into a new list or quote.
    let last: ChildNode | null = null;
    const next = () => (last ? last.nextSibling : holder.firstChild);
    for (const block of blocks) {
      const { element } = drawBlock(block, drawn);
      if (element !== next()) {
        holder.insertBefore(element, next());
      }
      last = element;
    }
    for (let extra = next(); extra; extra = next()) {
      extra.remove();
    }
  };

  const draw = (blocks: Blocks) => {
    const drawn = new Set<number>();
    drawChildren(root, blocks, drawn);
    for (const [id, view] of views) {
      if (!drawn.has(id)) {
        for (const pill of view.pills) {
          pill.close();
        }
        views.delete(id);
      }
    }
  };

  /** Draws everything again, after the browser changed what it shouldn't. */
  const redraw = (blocks: Blocks) => {
    clear();
    draw(blocks);
  };

  const clear = () => {
    for (const { pills } of views.values()) {
      for (const pill of pills) {
        pill.close();
      }
    }
    views.clear();
    selectedPill = null;
    marked = [];
    root.replaceChildren();
  };

  /** Draws a leaf whose text the browser wrote, if it isn't as we'd draw it. */
  const adopt = (leaf: Leaf) => {
    const view = views.get(leaf.id);
    if (!view) {
      return;
    }
    const isAsDrawn =
      isUntouched(view) &&
      isSameShape(view, leaf.inline) &&
      view.nodes.every(
        (node, index) =>
          textOf([inlineIn(node)]) === textOf([leaf.inline[index]])
      );
    if (!isAsDrawn) {
      view.nodes = [];
      drawInline(view, leaf);
    }
    view.block = leaf;
  };

  // Places

  /** The text's characters before a place on the page, or all of them. */
  const textIn = (
    content: Node,
    stop?: { readonly node: Node; readonly offset: number }
  ): string => {
    let found = "";
    const visit = (node: Node): boolean => {
      if (pillNodes.has(node)) {
        const isInside = stop !== undefined && node.contains(stop.node);
        if (!isInside || stop.offset > 0) {
          found += PILL_CHARACTER;
        }
        return isInside;
      }
      if (node instanceof Text) {
        const isStop = node === stop?.node;
        found += isStop ? node.data.slice(0, stop.offset) : node.data;
        return isStop;
      }
      if (breaks.has(node)) {
        if (node === stop?.node) {
          return true;
        }
        found += BREAK_CHARACTER;
        return false;
      }
      const children = Array.from(node.childNodes);
      const end = node === stop?.node ? stop.offset : children.length;
      return children.slice(0, end).some(visit) || node === stop?.node;
    };
    visit(content);
    return found;
  };

  const leafElementAround = (node: Node): Node | null => {
    for (let at: Node | null = node; at && at !== root; at = at.parentNode) {
      if (leafIds.has(at)) {
        return at;
      }
    }
    return null;
  };

  const contentsIn = (node: Node | null | undefined): readonly Node[] => {
    if (!node) {
      return [];
    }
    return leafIds.has(node)
      ? [node]
      : Array.from(node.childNodes).flatMap(contentsIn);
  };

  /** The place in the note that is at a place on the page. */
  const pointAt = (node: Node, offset: number): Point | null => {
    if (!root.contains(node)) {
      return null;
    }
    const content = leafElementAround(node);
    if (content) {
      return {
        leaf: leafIds.get(content) as number,
        offset: textIn(content, { node, offset }).length,
      };
    }
    // Between blocks: the start of the next one, or the end of the last.
    let at: Node | null = node;
    let next: Node | null = node.childNodes[offset] ?? null;
    while (at && root.contains(at)) {
      for (; next; next = next.nextSibling) {
        const [first] = contentsIn(next);
        if (first) {
          return { leaf: leafIds.get(first) as number, offset: 0 };
        }
      }
      next = at.nextSibling;
      at = at === root ? null : at.parentNode;
    }
    const last = contentsIn(root).at(-1);
    return last
      ? { leaf: leafIds.get(last) as number, offset: textIn(last).length }
      : null;
  };

  /** Where a place in the note is on the page. */
  const placeOf = ({ leaf, offset }: Point): readonly [Node, number] | null => {
    const content = views.get(leaf)?.content;
    if (!content) {
      return null;
    }
    let left = offset;
    const visit = (node: Node): readonly [Node, number] | null => {
      const children = Array.from(node.childNodes);
      for (const [index, child] of children.entries()) {
        if (child instanceof Text) {
          if (left <= child.data.length) {
            return [child, left];
          }
          left -= child.data.length;
        } else if (pillNodes.has(child) || breaks.has(child)) {
          if (left === 0) {
            return [node, index];
          }
          left -= 1;
        } else if (child.childNodes.length > 0) {
          const inside = visit(child);
          if (inside) {
            return inside;
          }
        } else if (left === 0) {
          return [node, index];
        }
      }
      return null;
    };
    return visit(content) ?? [content, content.childNodes.length];
  };

  const rangeBetween = (from: Point, to: Point): Range | null => {
    const start = placeOf(from);
    const end = placeOf(to);
    if (!(start && end)) {
      return null;
    }
    const range = document.createRange();
    range.setStart(...start);
    range.setEnd(...end);
    return range;
  };

  /** Where the text between two places is shown; an empty line has none. */
  const rectOf = (from: Point, to: Point = from): DOMRect | null => {
    const range = rangeBetween(from, to);
    const rects = Array.from(range?.getClientRects?.() ?? []);
    const [first] = rects;
    if (first && from === to) {
      return first;
    }
    if (range && rects.length > 0) {
      return range.getBoundingClientRect();
    }
    return views.get(from.leaf)?.element.getBoundingClientRect() ?? null;
  };

  // The selection

  /** The page's selection as places in the note, if it is in the note. */
  const readSelection = () => {
    const selection = document.getSelection();
    if (!(selection?.anchorNode && selection.focusNode)) {
      return null;
    }
    const anchor = pointAt(selection.anchorNode, selection.anchorOffset);
    const head = selection.isCollapsed
      ? anchor
      : pointAt(selection.focusNode, selection.focusOffset);
    return anchor && head ? { anchor, head } : null;
  };

  /** False beside a divider or at a checkbox, where typing does nothing. */
  const isCaretInText = () => {
    const selection = document.getSelection();
    return [selection?.anchorNode, selection?.focusNode].every(
      (node) => node && leafElementAround(node)
    );
  };

  const showSelection = ({ anchor, head }: NoteState) => {
    const shown = readSelection();
    if (
      isCaretInText() &&
      shown?.anchor.leaf === anchor.leaf &&
      shown.anchor.offset === anchor.offset &&
      shown.head.leaf === head.leaf &&
      shown.head.offset === head.offset
    ) {
      return;
    }
    const start = placeOf(anchor);
    const end = placeOf(head);
    if (start && end) {
      document.getSelection()?.setBaseAndExtent(...start, ...end);
    }
  };

  const pillAt = (state: NoteState): PillView | null => {
    const { from, to } = rangeOf(state);
    const view = views.get(from.leaf);
    if (from.leaf !== to.leaf || to.offset !== from.offset + 1 || !view) {
      return null;
    }
    let at = 0;
    let index = 0;
    for (const part of isLeaf(view.block) ? view.block.inline : []) {
      if (part.type === "card") {
        if (at === from.offset) {
          return view.pills[index] ?? null;
        }
        index += 1;
      }
      at += part.type === "text" ? part.text.length : 1;
    }
    return null;
  };

  const mark = (id: number, className: string, placeholder?: string) => {
    const element = views.get(id)?.element;
    if (!element) {
      return [];
    }
    element.classList.add(...className.split(" "));
    if (placeholder !== undefined) {
      element.dataset.placeholder = placeholder;
    }
    return [element];
  };

  /** What depends on the selection: placeholders, chosen cells and links. */
  const decorate = (state: NoteState) => {
    for (const element of marked) {
      element.classList.remove("is-empty", "is-editor-empty", "selectedCell");
      delete element.dataset.placeholder;
    }
    const { blocks } = state;
    const [only] = blocks;
    const next: HTMLElement[] = [];
    if (
      blocks.length === 1 &&
      isLeaf(only) &&
      !isPlain(only) &&
      only.inline.length === 0
    ) {
      next.push(
        ...mark(only.id, "is-empty is-editor-empty", options.placeholder())
      );
    }
    for (const cell of selectedCells(state)) {
      next.push(...mark(cell.id, "selectedCell"));
    }
    const leaf = leafAt(blocks, state.head.leaf);
    if (
      leaf?.inline.length === 0 &&
      isCollapsed(state) &&
      holderOf(blocks, leaf.id)?.header
    ) {
      next.push(...mark(leaf.id, "is-empty", options.headerPlaceholder()));
    }
    marked = next;
    const pill = pillAt(state);
    if (pill !== selectedPill) {
      selectedPill?.select(false);
      pill?.select(true);
      selectedPill = pill;
    }
  };

  return {
    adopt,
    clear,
    decorate,
    draw,
    elementOf: (id: number) => views.get(id)?.element,
    /** The block an element on the page belongs to. */
    idOf: (element: Element): number | undefined => {
      for (const [id, view] of views) {
        if (view.element === element) {
          return id;
        }
      }
      return undefined;
    },
    pillAt,
    isCaretInText,
    pointAt,
    readSelection,
    rectOf,
    redraw,
    refreshTasks: () => {
      for (const view of views.values()) {
        if (isGroup(view.block) && view.block.checked !== undefined) {
          drawTask(view, view.block);
        }
      }
    },
    /** What is selected on the page, for apps that take HTML. */
    selectedHtml: () => {
      const selection = document.getSelection();
      const holder = create("div");
      if (selection && selection.rangeCount > 0) {
        holder.append(selection.getRangeAt(0).cloneContents());
      }
      for (const element of holder.querySelectorAll(".note-filler, svg")) {
        element.remove();
      }
      return holder.innerHTML;
    },
    showSelection,
    /** The text on the page for a leaf, and what is before the caret in it. */
    textOnPage: (id: number) => {
      const content = views.get(id)?.content;
      if (!content?.isConnected) {
        return null;
      }
      const selection = document.getSelection();
      const node = selection?.focusNode;
      const before =
        node && content.contains(node)
          ? textIn(content, { node, offset: selection.focusOffset }).length
          : null;
      return { caret: before, text: textIn(content) };
    },
  };
};

export type NoteView = ReturnType<typeof makeNoteView>;

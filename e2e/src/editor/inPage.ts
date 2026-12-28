/**
 * What the test list does inside the page. Each function is sent to the
 * browser on its own, so it can't use anything outside itself.
 */

declare global {
  interface Window {
    /** `apps/web/src/components/text-editor/__tests__/editorPage.ts` */
    teakEditor: {
      clipboardEvent: (type: string, data: DataTransfer) => ClipboardEvent;
      open: (note: string, options: { cardLinks?: boolean }) => void;
      read: () => { told: string[]; value: string };
      sync: (next: string) => void;
    };
  }
}

/** Puts the caret at the `|` of `at`, or selects from it to the `|` of `to`. */
export const placeCaret = ([at, to]: [string, string | null]) => {
  const editor = document.querySelector<HTMLElement>('[role="textbox"]');
  const selection = document.getSelection();
  if (!(editor && selection)) {
    throw new Error("No editor");
  }
  const blocks = [
    ...editor.querySelectorAll<HTMLElement>(
      "p, h1, h2, h3, h4, h5, h6, pre, [data-literal-markdown]"
    ),
  ];
  const pointOf = (marked: string): [Node, number] => {
    const [before, after] = marked.split("|") as [string, string];
    const text = before + after;
    const block = text
      ? blocks.find((element) => element.textContent?.includes(text))
      : blocks.find((element) => !element.textContent);
    if (!block) {
      throw new Error(`Nothing in the note reads ${JSON.stringify(text)}`);
    }
    let left = (block.textContent?.indexOf(text) ?? 0) + before.length;
    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const { length } = node.textContent ?? "";
      // A caret before the text belongs to what follows it, not to the end of
      // what came before.
      if (left < length || (left === length && before)) {
        return [node, left];
      }
      left -= length;
    }
    return [block, 0];
  };
  editor.focus();
  const [node, offset] = pointOf(at);
  const [endNode, endOffset] = to === null ? [node, offset] : pointOf(to);
  selection.setBaseAndExtent(node, offset, endNode, endOffset);
  return null;
};

/** Leaves the caret at the start of an element that may hold no text. */
export const slideCaret = (selector: string) => {
  const element = document.querySelector(`[role="textbox"] ${selector}`);
  if (!element) {
    throw new Error(`No ${selector} in the note`);
  }
  document.getSelection()?.setBaseAndExtent(element, 0, element, 0);
  return null;
};

/** The caret's block with a `|` where the caret is, or both ends of a range. */
export const readCaret = () => {
  const selection = document.getSelection();
  const inBlock = (node: Node | null, offset: number) => {
    const element = node instanceof Element ? node : node?.parentElement;
    const block = element?.closest(
      "p, h1, h2, h3, h4, h5, h6, pre, [data-literal-markdown]"
    );
    if (!(node && block)) {
      return `outside: ${element?.tagName ?? "nothing"}`;
    }
    const range = document.createRange();
    range.selectNodeContents(block);
    range.setEnd(node, offset);
    const before = range.toString();
    return `${before}|${(block.textContent ?? "").slice(before.length)}`;
  };
  if (!selection) {
    return null;
  }
  const { anchorNode, anchorOffset, focusNode, focusOffset } = selection;
  const from = inBlock(anchorNode, anchorOffset);
  return selection.isCollapsed ? from : [from, inBlock(focusNode, focusOffset)];
};

/** Pastes as the browser would: a headless one has no clipboard. */
export const paste = ([text, html]: [string, string]) => {
  const data = new DataTransfer();
  data.setData("text/plain", text);
  if (html) {
    data.setData("text/html", html);
  }
  document.activeElement?.dispatchEvent(
    window.teakEditor.clipboardEvent("paste", data)
  );
  return null;
};

/** Cuts or copies, and pastes what the editor put on the clipboard. */
export const takeClipboard = (type: "copy" | "cut") => {
  const data = new DataTransfer();
  document.activeElement?.dispatchEvent(
    window.teakEditor.clipboardEvent(type, data)
  );
  Object.assign(window, { teakClipboard: data });
  return data.getData("text/plain");
};

export const pasteClipboard = () => {
  const { teakClipboard } = window as unknown as {
    teakClipboard: DataTransfer;
  };
  document.activeElement?.dispatchEvent(
    window.teakEditor.clipboardEvent("paste", teakClipboard)
  );
  return null;
};

/**
 * A phone keyboard's correction: the word before the caret is replaced with
 * no key press, as iOS and macOS tell the page.
 */
export const correctWord = ([wrong, right]: [string, string]) => {
  const editor = document.querySelector<HTMLElement>('[role="textbox"]');
  const selection = document.getSelection();
  const { anchorNode, anchorOffset } = selection ?? {};
  if (!(editor && anchorNode && anchorOffset !== undefined)) {
    throw new Error("No caret");
  }
  const start = (anchorNode.textContent ?? "").lastIndexOf(wrong, anchorOffset);
  const target = new StaticRange({
    endContainer: anchorNode,
    endOffset: start + wrong.length,
    startContainer: anchorNode,
    startOffset: start,
  });
  const data = new DataTransfer();
  data.setData("text/plain", right);
  const event = new InputEvent("beforeinput", {
    bubbles: true,
    cancelable: true,
    dataTransfer: data,
    inputType: "insertReplacementText",
    targetRanges: [target],
  });
  if (event.getTargetRanges().length === 0) {
    Object.defineProperty(event, "getTargetRanges", { value: () => [target] });
  }
  const taken = !editor.dispatchEvent(event);
  if (!taken) {
    // The browser changes the page itself when nobody took the event.
    const { textContent } = anchorNode;
    anchorNode.textContent = `${textContent?.slice(0, start)}${right}${textContent?.slice(start + wrong.length)}`;
    selection?.collapse(anchorNode, start + right.length);
    editor.dispatchEvent(
      new InputEvent("input", {
        bubbles: true,
        inputType: "insertReplacementText",
      })
    );
  }
  return null;
};

/**
 * Backspace from Gboard with the caret inside a word: Chrome deletes at the
 * place it had in mind and says so, even when `beforeinput` was prevented.
 */
export const deleteAnyway = () => {
  const editor = document.querySelector<HTMLElement>('[role="textbox"]');
  const selection = document.getSelection();
  const { anchorNode, anchorOffset } = selection ?? {};
  if (!(editor && anchorNode?.parentElement && anchorOffset)) {
    throw new Error("No letter before the caret");
  }
  const block = anchorNode.parentElement;
  const input = { bubbles: true, inputType: "deleteContentBackward" };
  editor.dispatchEvent(
    new InputEvent("beforeinput", { ...input, cancelable: true })
  );
  const text = [...block.childNodes].find((node) => node instanceof Text);
  text?.deleteData(anchorOffset - 1, 1);
  editor.dispatchEvent(new InputEvent("input", input));
  return null;
};

/**
 * Typing through an input method where the browser can't be told to: the
 * events and page changes Safari and Firefox make, in their order.
 */
export const compose = ([steps, final]: [string[], string]) => {
  const editor = document.querySelector<HTMLElement>('[role="textbox"]');
  const selection = document.getSelection();
  if (!(editor && selection)) {
    throw new Error("No editor");
  }
  const tell = (event: Event) => editor.dispatchEvent(event);
  const composition = (type: string, data: string) =>
    tell(new CompositionEvent(type, { bubbles: true, cancelable: true, data }));
  const input = (type: string, inputType: string, data: string) =>
    tell(
      new InputEvent(type, {
        bubbles: true,
        cancelable: false,
        data,
        inputType,
        isComposing: true,
      })
    );
  tell(
    new KeyboardEvent("keydown", {
      bubbles: true,
      cancelable: true,
      key: "Process",
      keyCode: 229,
    } as KeyboardEventInit)
  );
  composition("compositionstart", "");
  if (!selection.isCollapsed) {
    selection.deleteFromDocument();
  }
  let text: Text;
  let start: number;
  const { anchorNode, anchorOffset } = selection;
  if (anchorNode instanceof Text) {
    text = anchorNode;
    start = anchorOffset;
  } else {
    text = document.createTextNode("");
    const filler = anchorNode?.childNodes[anchorOffset];
    if (filler instanceof HTMLBRElement) {
      filler.replaceWith(text);
    } else {
      anchorNode?.insertBefore(text, filler ?? null);
    }
    start = 0;
  }
  let shown = "";
  const show = (next: string, inputType: string) => {
    input("beforeinput", inputType, next);
    text.replaceData(start, shown.length, next);
    shown = next;
    selection.collapse(text, start + next.length);
    input("input", inputType, next);
  };
  for (const step of steps) {
    composition("compositionupdate", step);
    show(step, "insertCompositionText");
  }
  show(final, "insertCompositionText");
  composition("compositionend", final);
  return null;
};

export const open = ([note, cardLinks]: [string, boolean]) => {
  window.teakEditor.open(note, { cardLinks });
  return null;
};

/** Types a word at the end of a line's text and leaves it underlined. */
export const underline = (word: string) => {
  const editor = document.querySelector<HTMLElement>('[role="textbox"]');
  const selection = document.getSelection();
  const text = selection?.anchorNode;
  if (!(editor && text instanceof Text)) {
    throw new Error("The caret isn't in text");
  }
  const start = selection?.anchorOffset ?? 0;
  const input = {
    bubbles: true,
    data: word,
    inputType: "insertCompositionText",
    isComposing: true,
  };
  editor.dispatchEvent(new CompositionEvent("compositionstart", { data: "" }));
  editor.dispatchEvent(new InputEvent("beforeinput", input));
  editor.dispatchEvent(
    new CompositionEvent("compositionupdate", { data: word })
  );
  text.insertData(start, word);
  selection?.collapse(text, start + word.length);
  editor.dispatchEvent(new InputEvent("input", input));
  return null;
};

/**
 * Gboard after a tap on another word: its underline moves there with no
 * `compositionend`, and the next key changes that word.
 */
export const rewrite = ([before, after]: [string, string]) => {
  const editor = document.querySelector<HTMLElement>('[role="textbox"]');
  const selection = document.getSelection();
  const text = selection?.anchorNode;
  if (!(editor && text instanceof Text)) {
    throw new Error("The caret isn't in text");
  }
  const start = text.data.indexOf(before);
  const input = {
    bubbles: true,
    data: after,
    inputType: "insertCompositionText",
    isComposing: true,
  };
  const update = (data: string) =>
    editor.dispatchEvent(new CompositionEvent("compositionupdate", { data }));
  update(before);
  editor.dispatchEvent(new InputEvent("beforeinput", input));
  update(after);
  text.replaceData(start, before.length, after);
  selection?.collapse(text, start + after.length);
  editor.dispatchEvent(new InputEvent("input", input));
  editor.dispatchEvent(new CompositionEvent("compositionend", { data: after }));
  return null;
};

/** The editor itself, and not the textarea that stands in for it. */
export const isOpen = () =>
  document.querySelector('[role="textbox"]') !== null &&
  document.querySelector("textarea") === null;

/** The page's own events, such as a moved caret's, come before a frame. */
export const nextFrame = () =>
  // eslint-disable-next-line teak/no-promise-code -- Runs in the page, which has no Effect runtime.
  new Promise<null>((resolve) => {
    requestAnimationFrame(() => setTimeout(() => resolve(null), 0));
  });

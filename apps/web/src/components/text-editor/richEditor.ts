import "./editor.css";
import { cardLinkTokenTitle } from "@teak/shared/cards/cardLinks";
import type { TeakTranslator } from "@teak/shared/i18n";
import { isSafeExternalUrl } from "@teak/shared/utils/safeUrl";
import { Effect } from "effect";
import { toast } from "@/components/ui/toast";
import { cardTypeIcons } from "@/lib/cardTypeIcons";
import { listen, runInScope } from "@/lib/scoped";
import { extractFilesFromDataTransfer } from "@/lib/upload/fileDrop";
import { cardLinkPills } from "./CardLinkPill";
import { avoidedRects, cardLinkMenuBoundary } from "./cardLinkRoom";
import { editorFormatting } from "./EditorControls";
import {
  cellAt,
  endOf,
  headLeaf,
  insertInline,
  isCollapsed,
  type NoteState,
  selectedLeaves,
  setLink,
  typingMarks,
} from "./note/edits";
import { isPlain, leavesOf, NO_MARKS, text } from "./note/note";
import { makeNoteEditor, type NoteEditor } from "./note/noteEditor";
import {
  hasSameMarkdownMeaning,
  isLiteral,
  noteMarkdown,
  openNote,
  pointInNote,
} from "./note/noteMarkdown";
import { copySelection, pasteNote } from "./note/clipboard";
import {
  matchingCommands,
  type SlashCommandSuggestionItem,
} from "./slashCommands";
import { suggestionMenu } from "./suggestionMenu";
import { tableMenu } from "./TableMenu";
import { MAX_TABLE_ROWS } from "./tableEditing";
import type { CardLinkOptions, CardLinkSuggestion } from "./types";

/**
 * Teak's Markdown editor, with no UI framework around it: `attachRichEditor`
 * runs it in an element for as long as a Scope lives.
 */

export interface RichEditorOptions {
  ariaLabel?: string;
  autoFocus?: boolean;
  blurOnEscape?: boolean;
  cardLinks?: Pick<CardLinkOptions, "search" | "targets">;
  disabled?: boolean;
  opensCards?: boolean;
  placeholder?: string;
  t: TeakTranslator<"textEditor">;
  /** To-dos can be ticked while `disabled`. */
  ticks?: boolean;
  value: string;
}

/**
 * What the editor tells its owner, at once: an edit has reached the owner
 * before the key that made it is done. `save` and `pasteFiles`
 * answer whether the owner took them.
 */
export interface RichEditorReports {
  changed: (markdown: string) => void;
  limitExceeded: () => void;
  openCard: (cardId: string) => void;
  pasteFiles: (files: File[]) => boolean;
  save: () => boolean;
}

export interface RichEditor {
  readonly editor: NoteEditor;
  /** Focuses where the caret was in the note's Markdown. */
  readonly focusAt: (markdown: string, caret: number) => void;
  readonly show: (next: RichEditorOptions) => void;
}

const CARD_LINK_SEARCH_DEBOUNCE_MS = 150;
const MAX_UNANSWERED = 50;

const SLASH_COMMAND = /(?:^|\s)(\/([^\s/]*))$/u;
const CARD_LINK = /(\[\[((?:(?!\[\[)[^\]\n\uFFFC])*))$/u;

/** Neither code nor a table's cell, which take no blocks and no card links. */
const isInText = (state: NoteState) =>
  !(isPlain(headLeaf(state)) || cellAt(state.blocks, state.head.leaf));

/** The lists that open at the caret for `/` and `[[`. */
const suggestions = Effect.fnUntraced(function* (
  editor: NoteEditor,
  options: () => RichEditorOptions
) {
  const commands = yield* suggestionMenu<SlashCommandSuggestionItem>(editor, {
    allow: isInText,
    class: "editor-menu-commands",
    edit: ({ edit }) => edit,
    items: (query) => matchingCommands(query, options().t),
    label: () => options().t("slashMenu.label"),
    option: ({ icon, id }) => ({
      icon,
      key: id,
      label: options().t(`slashMenu.commands.${id}`),
    }),
    pattern: SLASH_COMMAND,
    slot: "slash-menu",
  });
  const links = yield* suggestionMenu<CardLinkSuggestion>(editor, {
    allow: (state) =>
      Boolean(options().cardLinks) &&
      isInText(state) &&
      !typingMarks(state).code,
    class: "editor-menu-cards",
    edit:
      ({ id, title }) =>
      (state) =>
        insertInline(state, [
          {
            cardId: id,
            marks: NO_MARKS,
            title: cardLinkTokenTitle(title),
            type: "card",
          },
          text(" "),
        ]),
    label: () => options().t("cardLinkMenu.label"),
    note: (status, query) => {
      const { t } = options();
      if (status === "loading") {
        return { kind: status, text: t("cardLinkMenu.searching") };
      }
      if (status === "error") {
        return { kind: status, text: t("cardLinkMenu.searchFailed") };
      }
      return {
        kind: "none",
        text: t(
          query.trim() ? "cardLinkMenu.noMatches" : "cardLinkMenu.noCards"
        ),
      };
    },
    option: ({ id, title, type }) => ({
      icon: cardTypeIcons[type] ?? cardTypeIcons.text,
      key: id,
      label: title,
      written: true,
    }),
    pattern: CARD_LINK,
    placement: (caret, dom) =>
      cardLinkMenuBoundary(caret, avoidedRects(dom), {
        height: window.innerHeight,
        width: window.innerWidth,
      }),
    search: (query) => {
      const { cardLinks } = options();
      return cardLinks
        ? Effect.sleep(CARD_LINK_SEARCH_DEBOUNCE_MS).pipe(
            Effect.andThen(cardLinks.search(query.trim()))
          )
        : Effect.succeed([]);
    },
    slot: "card-link-menu",
  });
  return () => commands.isOpen() || links.isOpen();
});

/** Copying, cutting, pasting and dropping. */
const clipboard = Effect.fnUntraced(function* (
  editor: NoteEditor,
  options: () => RichEditorOptions,
  reports: RichEditorReports
) {
  const { dom } = editor;
  const isOwn = (event: Event) => event.target !== null && !isInField(event);
  yield* listen(dom, "paste", (event: ClipboardEvent) => {
    if (!isOwn(event)) {
      return;
    }
    event.preventDefault();
    const data = event.clipboardData;
    if (!(editor.isEditable() && data)) {
      return;
    }
    if (!data.getData("text/plain")) {
      const { files } = extractFilesFromDataTransfer(data);
      if (!(files.length > 0 && reports.pasteFiles(files))) {
        toast.info(options().t("note.pasteUnsupported"));
      }
      return;
    }
    const url = data.getData("text/plain").trim();
    const state = editor.state();
    if (
      !(isCollapsed(state) || selectedLeaves(state).every(isPlain)) &&
      isSafeExternalUrl(url) &&
      !/\s/u.test(url)
    ) {
      editor.run(setLink(url));
      return;
    }
    editor.run(pasteNote(data));
  });
  const copy = (event: ClipboardEvent) => {
    if (
      isOwn(event) &&
      event.clipboardData &&
      copySelection(editor, event.clipboardData)
    ) {
      event.preventDefault();
      return true;
    }
    return false;
  };
  yield* listen(dom, "copy", copy);
  yield* listen(dom, "cut", (event: ClipboardEvent) => {
    if (copy(event) && editor.isEditable()) {
      editor.run((state) => insertInline(state, []));
    }
  });
  yield* listen(dom, "dragover", (event: DragEvent) => event.preventDefault());
  yield* listen(dom, "drop", (event: DragEvent) => {
    event.preventDefault();
    toast.info(options().t("note.dropUnsupported"));
  });
});

const isInField = ({ target }: Event) => target instanceof HTMLInputElement;

export const attachRichEditor = Effect.fnUntraced(function* (
  element: HTMLElement,
  initial: RichEditorOptions,
  reports: RichEditorReports
) {
  let current = initial;
  const options = () => current;
  let lastValue = initial.value;
  // Edits the owner hasn't handed back yet. Its answer can arrive after a
  // newer keystroke, and must not undo it.
  let unanswered: string[] = [];
  const linksOf = (from: RichEditorOptions) => ({
    onOpenCard: from.opensCards ? reports.openCard : undefined,
    t: from.t,
    targets: from.cardLinks?.targets,
  });
  const pills = cardLinkPills(linksOf(initial));
  const placeholder = () =>
    current.placeholder ?? current.t("note.placeholder");

  const editor = yield* makeNoteEditor({
    blocks: openNote(initial.value),
    editable: !initial.disabled,
    element,
    headerPlaceholder: () => current.t("table.headerPlaceholder"),
    makePill: pills.makePill,
    maxTableRows: MAX_TABLE_ROWS,
    onEdit: (markdown) => {
      if (markdown !== lastValue) {
        lastValue = markdown;
        unanswered = [...unanswered.slice(-MAX_UNANSWERED), markdown];
        reports.changed(markdown);
      }
    },
    onLimitExceeded: reports.limitExceeded,
    placeholder,
    ticks: () => Boolean(current.ticks),
    taskLabel: (task) =>
      task
        ? current.t("task.checkbox", { task })
        : current.t("task.emptyCheckbox"),
  });
  const { dom } = editor;

  const isSuggesting = yield* suggestions(editor, options);
  yield* clipboard(editor, options, reports);
  yield* Effect.acquireRelease(
    Effect.sync(() =>
      editor.onKey(({ key, mod }) => {
        if (key === "Escape") {
          if (!current.blurOnEscape || isSuggesting()) {
            return false;
          }
          dom.blur();
          return true;
        }
        const pill = editor.view.pillAt(editor.state())?.pill;
        if (key === "Enter" && !mod && pill && current.opensCards) {
          reports.openCard(pill.cardId);
          return true;
        }
        if (!mod || current.disabled) {
          return false;
        }
        return key === "Enter" && reports.save();
      })
    ),
    (remove) => Effect.sync(remove)
  );

  const describe = () => {
    const attributes = {
      "aria-label": current.ariaLabel ?? current.t("note.ariaLabel"),
      "aria-multiline": "true",
      "aria-placeholder": placeholder(),
      "aria-readonly": String(Boolean(current.disabled)),
      role: "textbox",
      spellcheck: "true",
    };
    for (const [name, value] of Object.entries(attributes)) {
      dom.setAttribute(name, value);
    }
    editor.redecorate();
  };
  describe();

  // The menus over the editor, which a read-only note has no use for.
  let closeTools: (() => void) | undefined;
  const showTools = () => {
    closeTools?.();
    closeTools = current.disabled
      ? undefined
      : runInScope(
          Effect.andThen(
            editorFormatting(editor, current.t),
            tableMenu(editor, current.t)
          )
        );
  };
  yield* Effect.acquireRelease(Effect.sync(showTools), () =>
    Effect.sync(() => closeTools?.())
  );

  const goToEnd = () => {
    const last = leavesOf(editor.state().blocks).at(-1);
    if (last) {
      editor.select(endOf(last));
    }
  };
  if (initial.autoFocus) {
    // A dialog that isn't on the page yet gives this the focus as it opens.
    editor.dom.autofocus = true;
    goToEnd();
    editor.focus();
  }

  const showValue = (value: string) => {
    const answered = unanswered.lastIndexOf(value);
    if (answered >= 0) {
      unanswered = unanswered.slice(answered + 1);
      return;
    }
    if (value === lastValue) {
      return;
    }
    lastValue = value;
    // The same note written another way (an older save's escaping) leaves the
    // blocks, and the caret, alone.
    if (
      isLiteral(editor.state().blocks) ||
      !hasSameMarkdownMeaning(value, noteMarkdown(editor.state().blocks))
    ) {
      editor.replace(openNote(value));
    }
  };

  return {
    editor,
    focusAt: (markdown, caret) => {
      editor.select(pointInNote(editor.state().blocks, markdown, caret));
      editor.focus();
    },
    show: (next) => {
      const previous = current;
      current = next;
      if (editor.isClosed()) {
        return;
      }
      pills.show(linksOf(next));
      showValue(next.value);
      const toggled = Boolean(previous.disabled) !== Boolean(next.disabled);
      if (toggled) {
        editor.setEditable(!next.disabled);
      }
      if (toggled || previous.t !== next.t) {
        showTools();
      }
      if (
        toggled ||
        previous.t !== next.t ||
        previous.ariaLabel !== next.ariaLabel ||
        previous.placeholder !== next.placeholder
      ) {
        describe();
      }
    },
  } satisfies RichEditor;
});

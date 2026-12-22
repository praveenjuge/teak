import "./editor.css";
import type { TeakTranslator } from "@teak/i18n";
import { cardLinkTokenTitle } from "@teak/shared/cardLinks";
import { isSafeExternalUrl } from "@teak/shared/utils/safeUrl";
import { Editor, Extension } from "@tiptap/core";
import Placeholder from "@tiptap/extension-placeholder";
import { Markdown } from "@tiptap/markdown";
import type { Node } from "@tiptap/pm/model";
import {
  type EditorState,
  NodeSelection,
  Plugin,
  PluginKey,
  Selection,
} from "@tiptap/pm/state";
import {
  AddMarkStep,
  ReplaceAroundStep,
  ReplaceStep,
} from "@tiptap/pm/transform";
import Suggestion from "@tiptap/suggestion";
import { Effect } from "effect";
import { toast } from "@/components/ui/toast";
import { cardTypeIcons } from "@/lib/cardTypeIcons";
import { runInScope } from "@/lib/scoped";
import { extractFilesFromDataTransfer } from "@/lib/upload/fileDrop";
import { cardLinkPills } from "./CardLinkPill";
import { avoidedRects, cardLinkMenuBoundary } from "./cardLinkRoom";
import { editorFormatting } from "./EditorControls";
import {
  documentExtensions,
  hasSameMarkdownMeaning,
  isWithinMarkdownLimit,
  markdownManager,
  prepareMarkdownDocument,
} from "./markdownDocument";
import {
  matchingCommands,
  type SlashCommandSuggestionItem,
} from "./slashCommands";
import { suggestionMenu } from "./suggestionMenu";
import { tableMenu } from "./TableMenu";
import { pasteIntoTable, TableKeys } from "./tableEditing";
import { TaskListSort } from "./taskListSort";
import type { CardLinkOptions, CardLinkSuggestion } from "./types";

/**
 * Teak's Markdown editor on Tiptap Core, with no UI framework around it:
 * `attachRichEditor` runs it in an element for as long as a Scope lives.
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
  value: string;
}

/**
 * What the editor tells its owner, at once: an edit has reached the owner
 * before the key that made it is done. `save`, `fullScreen` and `pasteFiles`
 * answer whether the owner took them.
 */
export interface RichEditorReports {
  changed: (markdown: string) => void;
  fullScreen: () => boolean;
  limitExceeded: () => void;
  openCard: (cardId: string) => void;
  pasteFiles: (files: File[]) => boolean;
  save: () => boolean;
}

export interface RichEditor {
  readonly editor: Editor;
  /**
   * Focuses now, where the caret was in the note's Markdown; Tiptap's own
   * command waits a frame.
   */
  readonly focusAt: (markdown: string, caret: number) => void;
  readonly show: (next: RichEditorOptions) => void;
}

const slashKey = new PluginKey("teakSlashCommands");
const cardLinkKey = new PluginKey("teakCardLinks");
const isSuggesting = (state: EditorState) =>
  Boolean(
    slashKey.getState(state)?.active || cardLinkKey.getState(state)?.active
  );
const CARD_LINK_SEARCH_DEBOUNCE_MS = 150;
const MAX_UNANSWERED = 50;

const inCode = (editor: Editor) =>
  editor.isActive("codeBlock") ||
  editor.isActive("literalMarkdown") ||
  editor.isActive("code");

const selectedCardLink = ({ selection }: EditorState): string | null =>
  selection instanceof NodeSelection && selection.node.type.name === "cardLink"
    ? String(selection.node.attrs.cardId)
    : null;

const slashCommands = (options: () => RichEditorOptions) =>
  Extension.create({
    name: "teakSlashCommands",
    addProseMirrorPlugins() {
      return [
        Suggestion<SlashCommandSuggestionItem>({
          editor: this.editor,
          char: "/",
          command: ({ editor, range, props }) => props.command(editor, range),
          pluginKey: slashKey,
          render: suggestionMenu({
            class: "max-h-64 w-64",
            key: slashKey,
            label: () => options().t("slashMenu.label"),
            option: ({ icon, id }) => ({
              icon,
              key: id,
              label: options().t(`slashMenu.commands.${id}`),
            }),
            slot: "slash-menu",
          }),
          items: ({ query }) => matchingCommands(query, options().t),
          allow: ({ editor }) =>
            !(
              editor.isActive("codeBlock") ||
              editor.isActive("literalMarkdown") ||
              editor.isActive("table")
            ),
        }),
      ];
    },
  });

const cardLinks = (
  options: () => RichEditorOptions,
  openCard: (cardId: string) => void
) =>
  Extension.create({
    name: "teakCardLinks",
    addKeyboardShortcuts() {
      return {
        Enter: () => {
          const cardId = selectedCardLink(this.editor.state);
          if (!(cardId && options().opensCards)) {
            return false;
          }
          openCard(cardId);
          return true;
        },
      };
    },
    addProseMirrorPlugins() {
      return [
        Suggestion<CardLinkSuggestion>({
          editor: this.editor,
          pluginKey: cardLinkKey,
          char: "[[",
          allowSpaces: true,
          allowedPrefixes: null,
          items: () => [],
          // A link's `|` would need escaping in a table cell, which the
          // card-link parsers outside the editor don't read.
          allow: ({ editor }) =>
            Boolean(options().cardLinks) &&
            !options().disabled &&
            !inCode(editor) &&
            !editor.isActive("table"),
          command: ({ editor, range, props: item }) => {
            editor
              .chain()
              .focus()
              .insertContentAt(range, [
                {
                  type: "cardLink",
                  attrs: {
                    cardId: item.id,
                    title: cardLinkTokenTitle(item.title),
                  },
                },
                { type: "text", text: " " },
              ])
              .run();
          },
          render: suggestionMenu({
            class:
              "max-h-[clamp(80px,var(--available-height,256px),256px)] w-72",
            key: cardLinkKey,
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
                  query.trim()
                    ? "cardLinkMenu.noMatches"
                    : "cardLinkMenu.noCards"
                ),
              };
            },
            option: ({ id, title, type }) => ({
              icon: cardTypeIcons[type] ?? cardTypeIcons.text,
              key: id,
              label: title,
              written: true,
            }),
            placement: (caret, dom) =>
              cardLinkMenuBoundary(caret, avoidedRects(dom), {
                height: window.innerHeight,
                width: window.innerWidth,
              }),
            search: (query) => {
              const { cardLinks: links } = options();
              return links
                ? Effect.sleep(CARD_LINK_SEARCH_DEBOUNCE_MS).pipe(
                    Effect.andThen(
                      Effect.tryPromise(() => links.search(query.trim()))
                    )
                  )
                : Effect.succeed([]);
            },
            slot: "card-link-menu",
          }),
        }),
      ];
    },
  });

const markdownSafety = (
  options: () => RichEditorOptions,
  reports: RichEditorReports
) =>
  Extension.create({
    name: "teakMarkdownSafety",
    addKeyboardShortcuts() {
      return {
        "Mod-Enter": () => !options().disabled && reports.save(),
        "Mod-e": () => !options().disabled && reports.fullScreen(),
        Escape: () => {
          if (!options().blurOnEscape || isSuggesting(this.editor.state)) {
            return false;
          }
          this.editor.view.dom.blur();
          return true;
        },
      };
    },
    addProseMirrorPlugins() {
      return [
        new Plugin({
          filterTransaction(transaction) {
            if (
              !transaction.docChanged ||
              transaction.getMeta("teakExternalSync")
            ) {
              return true;
            }
            if (options().disabled) {
              return false;
            }
            const markdown = markdownManager.serialize(
              transaction.doc.toJSON()
            );
            if (!isWithinMarkdownLimit(markdown)) {
              queueMicrotask(() => reports.limitExceeded());
              return false;
            }
            let safe = true;
            for (const step of transaction.steps) {
              if (
                step instanceof AddMarkStep &&
                step.mark.type.name === "link" &&
                !isSafeExternalUrl(step.mark.attrs.href)
              ) {
                safe = false;
              }
              if (
                step instanceof ReplaceStep ||
                step instanceof ReplaceAroundStep
              ) {
                step.slice.content.descendants((node) => {
                  if (
                    node.marks.some(
                      (mark) =>
                        mark.type.name === "link" &&
                        !isSafeExternalUrl(mark.attrs.href)
                    )
                  ) {
                    safe = false;
                  }
                });
              }
            }
            if (!safe) {
              queueMicrotask(() =>
                toast.error(options().t("note.unsafeChange"))
              );
            }
            if (safe) {
              transaction.setMeta("teakMarkdown", markdown);
            }
            return safe;
          },
        }),
      ];
    },
  });

/**
 * Brings the document to `value`, written elsewhere (processing, another
 * device). Only what differs is replaced, so a caret outside the change stays
 * where it was instead of jumping.
 */
const replaceDocument = (
  editor: Editor,
  document: ReturnType<typeof prepareMarkdownDocument>["document"]
) => {
  const { doc } = editor.state;
  const next = editor.schema.nodeFromJSON(document);
  const start = doc.content.findDiffStart(next.content);
  const end = doc.content.findDiffEnd(next.content);
  if (start === null || !end) {
    return;
  }
  let { a: endA, b: endB } = end;
  const overlap = start - Math.min(endA, endB);
  if (overlap > 0) {
    endA += overlap;
    endB += overlap;
  }
  editor.view.dispatch(
    editor.state.tr
      .replace(start, endA, next.slice(start, endB))
      .setMeta("teakExternalSync", true)
      .setMeta("preventUpdate", true)
      .setMeta("addToHistory", false)
  );
};

/** In no note: Unicode keeps it for private use. */
const CARET = "\uE000";

/** Where a caret in the Markdown is in the document made from it. */
const selectionAt = (doc: Node, markdown: string, caret: number) => {
  if (caret >= markdown.length) {
    return Selection.atEnd(doc);
  }
  const marked = doc.type.schema.nodeFromJSON(
    prepareMarkdownDocument(
      markdown.slice(0, caret) + CARET + markdown.slice(caret)
    ).document
  );
  let at: number | undefined;
  marked.descendants((node, position) => {
    const offset = node.text?.indexOf(CARET) ?? -1;
    if (offset >= 0) {
      at = position + offset;
    }
    return at === undefined;
  });
  return at === undefined
    ? Selection.atEnd(doc)
    : Selection.near(doc.resolve(Math.min(at, doc.content.size)));
};

export const attachRichEditor = Effect.fnUntraced(function* (
  element: HTMLElement,
  initial: RichEditorOptions,
  reports: RichEditorReports
) {
  let current = initial;
  const options = () => current;
  const prepared = prepareMarkdownDocument(initial.value);
  let lastValue = initial.value;
  let lastSerialized = markdownManager.serialize(prepared.document);
  // Edits the owner hasn't handed back yet. Its answer can arrive after a
  // newer keystroke, and must not undo it.
  let unanswered: string[] = [];
  const linksOf = (from: RichEditorOptions) => ({
    onOpenCard: from.opensCards ? reports.openCard : undefined,
    t: from.t,
    targets: from.cardLinks?.targets,
  });
  const pills = cardLinkPills(linksOf(initial));

  const instance = yield* Effect.acquireRelease(
    Effect.sync(() => {
      const editor: Editor = new Editor({
        element,
        content: prepared.document,
        editable: !initial.disabled,
        autofocus: initial.autoFocus ? "end" : false,
        extensions: [
          ...documentExtensions({ cardLinkNode: pills.node }),
          TaskListSort,
          TableKeys(isSuggesting, () => options().t("table.headerPlaceholder")),
          Markdown,
          Placeholder.configure({
            showOnlyWhenEditable: false,
            placeholder: () =>
              options().placeholder ?? options().t("note.placeholder"),
          }),
          slashCommands(options),
          cardLinks(options, reports.openCard),
          markdownSafety(options, reports),
        ],
        editorProps: {
          attributes: () => ({
            role: "textbox",
            "aria-label": options().ariaLabel ?? options().t("note.ariaLabel"),
            "aria-multiline": "true",
            "aria-placeholder":
              options().placeholder ?? options().t("note.placeholder"),
            spellcheck: "true",
            "aria-readonly": String(Boolean(options().disabled)),
          }),
          handleDOMEvents: {
            // ProseMirror cancels every Escape, and a dialog around the
            // editor leaves a cancelled one alone. Unless a list here wants
            // it, let it through to close the dialog.
            keydown: (view, event) =>
              event.key === "Escape" &&
              !event.isComposing &&
              !options().blurOnEscape &&
              !isSuggesting(view.state),
          },
          handleDrop(_view, event) {
            event.preventDefault();
            toast.info(options().t("note.dropUnsupported"));
            return true;
          },
          handlePaste(view, event) {
            const text = event.clipboardData?.getData("text/plain") ?? "";
            const { selection } = view.state;
            if (options().disabled) {
              return true;
            }
            event.preventDefault();
            if (!text) {
              const { files } = extractFilesFromDataTransfer(
                event.clipboardData
              );
              if (files.length > 0 && reports.pasteFiles(files)) {
                return true;
              }
              toast.info(options().t("note.pasteUnsupported"));
              return true;
            }
            if (
              !(selection.empty || editor.isActive("literalMarkdown")) &&
              isSafeExternalUrl(text.trim())
            ) {
              editor.chain().focus().setLink({ href: text.trim() }).run();
              return true;
            }
            const pasted = prepareMarkdownDocument(text);
            if (
              pasteIntoTable(
                editor,
                text,
                pasted.literal ? null : (pasted.document.content ?? [])
              )
            ) {
              return true;
            }
            if (editor.isActive("literalMarkdown") && selection.from === 0) {
              editor.commands.insertContent({
                type: "literalMarkdown",
                content: [{ type: "text", text }],
              });
            } else if (editor.isActive("literalMarkdown") || pasted.literal) {
              editor.commands.insertContent({ type: "text", text });
            } else {
              editor.commands.insertContent(pasted.document.content ?? []);
            }
            return true;
          },
        },
        onUpdate({ editor: updated, transaction, appendedTransactions }) {
          const markdown: string =
            (
              appendedTransactions[appendedTransactions.length - 1] ??
              transaction
            ).getMeta("teakMarkdown") ??
            markdownManager.serialize(updated.getJSON());
          if (markdown === lastSerialized) {
            return;
          }
          lastSerialized = markdown;
          if (markdown !== lastValue) {
            lastValue = markdown;
            unanswered = [...unanswered.slice(-MAX_UNANSWERED), markdown];
            reports.changed(markdown);
          }
        },
      });
      return editor;
    }),
    (editor) => Effect.sync(() => editor.destroy())
  );

  // The menus over the editor, which a read-only note has no use for.
  let closeTools: (() => void) | undefined;
  const showTools = () => {
    closeTools?.();
    closeTools = current.disabled
      ? undefined
      : runInScope(
          Effect.andThen(
            editorFormatting(instance, current.t),
            tableMenu(instance, current.t)
          )
        );
  };
  yield* Effect.acquireRelease(Effect.sync(showTools), () =>
    Effect.sync(() => closeTools?.())
  );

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
    // document, and the caret, alone.
    if (
      !instance.isActive("literalMarkdown") &&
      hasSameMarkdownMeaning(value, lastSerialized)
    ) {
      return;
    }
    const { document } = prepareMarkdownDocument(value);
    replaceDocument(instance, document);
    lastSerialized = markdownManager.serialize(document);
  };

  return {
    editor: instance,
    focusAt: (markdown, caret) => {
      const { state, view } = instance;
      view.dispatch(
        state.tr.setSelection(selectionAt(state.doc, markdown, caret))
      );
      view.focus();
    },
    show: (next) => {
      const previous = current;
      current = next;
      if (instance.isDestroyed) {
        return;
      }
      pills.show(linksOf(next));
      showValue(next.value);
      const toggled = Boolean(previous.disabled) !== Boolean(next.disabled);
      if (toggled) {
        instance.setEditable(!next.disabled, false);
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
        // An empty transaction redraws the attributes and the placeholder.
        instance.view.dispatch(
          instance.state.tr.setMeta("teakEditorAttributes", true)
        );
      }
    },
  } satisfies RichEditor;
});

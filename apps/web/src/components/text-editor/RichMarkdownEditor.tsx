import { useHydrated } from "@tanstack/react-router";
import { useTranslations } from "@teak/i18n/react";
import { cardLinkTokenTitle } from "@teak/shared/cardLinks";
import { isSafeExternalUrl } from "@teak/shared/utils/safeUrl";
import { Editor, Extension } from "@tiptap/core";
import Placeholder from "@tiptap/extension-placeholder";
import { Markdown } from "@tiptap/markdown";
import {
  type EditorState,
  NodeSelection,
  Plugin,
  PluginKey,
} from "@tiptap/pm/state";
import {
  AddMarkStep,
  ReplaceAroundStep,
  ReplaceStep,
} from "@tiptap/pm/transform";

import Suggestion, {
  exitSuggestion,
  type SuggestionProps,
} from "@tiptap/suggestion";
import { Effect } from "effect";
import { step } from "effect/ui/kit/ListNavigation";
import { useMemo, useRef, useState } from "react";
import { toast } from "@/components/ui/toast";
import { listen, resource, useElementScope, useScoped } from "@/lib/scoped";
import { extractFilesFromDataTransfer } from "@/lib/upload/fileDrop";
import { CardLinkMenu, type CardLinkMenuState } from "./CardLinkMenu";
import { useCardLinkPill } from "./CardLinkPill";
import { EditorFormatting } from "./EditorControls";
import {
  documentExtensions,
  hasSameMarkdownMeaning,
  isWithinMarkdownLimit,
  markdownManager,
  prepareMarkdownDocument,
} from "./markdownDocument";
import { SlashMenu, slashCommandTitle } from "./SlashMenu";
import { commands, type SlashCommandSuggestionItem } from "./slashCommands";
import { TableMenu } from "./TableMenu";
import { pasteIntoTable, TableKeys } from "./tableEditing";
import { TaskListSort } from "./taskListSort";
import type { CardLinkSuggestion, MarkdownTextEditorProps } from "./types";

const slashKey = new PluginKey("teakSlashCommands");
const cardLinkKey = new PluginKey("teakCardLinks");
const isSuggesting = (state: EditorState) =>
  Boolean(
    slashKey.getState(state)?.active || cardLinkKey.getState(state)?.active
  );
const CARD_LINK_SEARCH_DEBOUNCE_MS = 150;

const inCode = (editor: Editor) =>
  editor.isActive("codeBlock") ||
  editor.isActive("literalMarkdown") ||
  editor.isActive("code");

const openSelectedCardLink = (
  editor: Editor,
  open?: (cardId: string) => void
): boolean => {
  const { selection } = editor.state;
  if (
    !(open && selection instanceof NodeSelection) ||
    selection.node.type.name !== "cardLink"
  ) {
    return false;
  }
  open(String(selection.node.attrs.cardId));
  return true;
};

export function RichMarkdownEditor({
  onEditorReady,
  ...props
}: MarkdownTextEditorProps & {
  onEditorReady?: (editor: Editor) => void;
}) {
  const callbacks = useRef(props);
  callbacks.current = props;
  const t = useTranslations("textEditor");
  const translate = useRef(t);
  translate.current = t;
  const lastValue = useRef(props.value);
  const lastSerialized = useRef("");
  const hydrated = useHydrated();
  const [editor, setEditor] = useState<Editor | null>(null);
  const [menu, setMenu] =
    useState<SuggestionProps<SlashCommandSuggestionItem> | null>(null);
  const selectedCommand = useRef(0);
  const menuRef = useRef(menu);
  menuRef.current = menu;
  const [linkMenu, setLinkMenu] =
    useState<SuggestionProps<CardLinkSuggestion> | null>(null);
  const linkMenuRef = useRef(linkMenu);
  linkMenuRef.current = linkMenu;
  const [linkState, setLinkState] = useState<CardLinkMenuState>({
    status: "loading",
  });
  const linkStateRef = useRef(linkState);
  linkStateRef.current = linkState;
  const [selectedLink, setSelectedLink] = useState(0);
  const selectedLinkRef = useRef(selectedLink);
  selectedLinkRef.current = selectedLink;
  const linkQuery = linkMenu?.query;
  const cardLinkNode = useCardLinkPill(props.cardLinks);
  const [extensions] = useState(() => [
    ...documentExtensions({ cardLinkNode }),
    TaskListSort,
    TableKeys(isSuggesting, () => translate.current("table.headerPlaceholder")),
    Markdown,
    Placeholder.configure({
      showOnlyWhenEditable: false,
      placeholder: () =>
        callbacks.current.placeholder ?? translate.current("note.placeholder"),
    }),
    Extension.create({
      name: "teakSlashCommands",
      addProseMirrorPlugins() {
        return [
          Suggestion<SlashCommandSuggestionItem>({
            editor: this.editor,
            char: "/",
            command: ({ editor, range, props }) => props.command(editor, range),
            pluginKey: slashKey,
            render: () => ({
              onStart: (next) => {
                selectedCommand.current = 0;
                setMenu(next);
              },
              onUpdate: (next) => {
                selectedCommand.current = 0;
                setMenu(next);
              },
              onExit: () => setMenu(null),
              onKeyDown: ({ event, view }) => {
                const current = menuRef.current;
                if (event.key === "Escape") {
                  exitSuggestion(view, slashKey);
                  return true;
                }
                if (!current?.items.length) {
                  return false;
                }
                if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                  selectedCommand.current = step(
                    selectedCommand.current,
                    current.items.length - 1,
                    event.key === "ArrowDown" ? 1 : -1
                  );
                  setMenu({ ...current });
                  return true;
                }
                if (event.key === "Enter") {
                  current.command(current.items[selectedCommand.current]);
                  return true;
                }
                return false;
              },
            }),
            items: ({ query }) =>
              commands.filter((item) => {
                const title = slashCommandTitle(translate.current, item);
                const titles =
                  title === item.title ? title : `${title} ${item.title}`;
                return `${titles} ${item.keywords.join(" ")}`
                  .toLowerCase()
                  .includes(query.toLowerCase());
              }),
            allow: ({ editor: current }) =>
              !(
                current.isActive("codeBlock") ||
                current.isActive("literalMarkdown") ||
                current.isActive("table")
              ),
          }),
        ];
      },
    }),
    Extension.create({
      name: "teakCardLinks",
      addKeyboardShortcuts() {
        const openSelectedPill = () =>
          openSelectedCardLink(
            this.editor,
            callbacks.current.cardLinks?.onOpenCard
          );
        return { Enter: openSelectedPill };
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
            allow: ({ editor: current }) =>
              Boolean(callbacks.current.cardLinks) &&
              !callbacks.current.disabled &&
              !inCode(current) &&
              !current.isActive("table"),
            command: ({ editor: current, range, props: item }) => {
              current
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
            render: () => ({
              onStart: (next) => {
                setSelectedLink(0);
                setLinkMenu(next);
              },
              onUpdate: (next) => {
                setSelectedLink(0);
                setLinkMenu(next);
              },
              onExit: () => setLinkMenu(null),
              onKeyDown: ({ event, view }) => {
                const current = linkMenuRef.current;
                if (event.key === "Escape") {
                  exitSuggestion(view, cardLinkKey);
                  return true;
                }
                const state = linkStateRef.current;
                const items = state.status === "ready" ? state.items : [];
                if (!(current && items.length)) {
                  return (
                    event.key === "Enter" &&
                    Boolean(current) &&
                    state.status === "loading"
                  );
                }
                if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                  setSelectedLink(
                    step(
                      selectedLinkRef.current,
                      items.length - 1,
                      event.key === "ArrowDown" ? 1 : -1
                    )
                  );
                  return true;
                }
                if (event.key === "Enter") {
                  const item = items[selectedLinkRef.current];
                  if (item) {
                    current.command(item);
                  }
                  return true;
                }
                return false;
              },
            }),
          }),
        ];
      },
    }),
    Extension.create({
      name: "teakMarkdownSafety",
      addKeyboardShortcuts() {
        const leaveOnEscape = () => {
          if (
            !callbacks.current.blurOnEscape ||
            isSuggesting(this.editor.state)
          ) {
            return false;
          }
          this.editor.view.dom.blur();
          return true;
        };
        return {
          "Mod-Enter": () => {
            if (callbacks.current.disabled) {
              return false;
            }
            callbacks.current.onSaveShortcut?.();
            return Boolean(callbacks.current.onSaveShortcut);
          },
          "Mod-e": () => {
            if (callbacks.current.disabled) {
              return false;
            }
            callbacks.current.onOpenFullScreen?.();
            return Boolean(callbacks.current.onOpenFullScreen);
          },
          Escape: leaveOnEscape,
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
              if (callbacks.current.disabled) {
                return false;
              }
              const markdown = markdownManager.serialize(
                transaction.doc.toJSON()
              );
              if (!isWithinMarkdownLimit(markdown)) {
                queueMicrotask(() => callbacks.current.onLimitExceeded?.());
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
                  toast.error(translate.current("note.unsafeChange"))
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
    }),
  ]);
  // A hidden Activity detaches refs. Give each visible editor its own
  // ProseMirror view and start it from the latest value on reveal.
  const mount = useElementScope<HTMLDivElement>(
    (element) =>
      resource(() => {
        const { value, disabled, autoFocus } = callbacks.current;
        const prepared = prepareMarkdownDocument(value);
        lastValue.current = value;
        lastSerialized.current = markdownManager.serialize(prepared.document);
        const instance: Editor = new Editor({
          element,
          content: prepared.document,
          editable: !disabled,
          autofocus: autoFocus ? "end" : false,
          extensions,
          editorProps: {
            attributes: () => ({
              role: "textbox",
              "aria-label":
                callbacks.current.ariaLabel ??
                translate.current("note.ariaLabel"),
              "aria-multiline": "true",
              "aria-placeholder":
                callbacks.current.placeholder ??
                translate.current("note.placeholder"),
              spellcheck: "true",
              "aria-readonly": String(Boolean(callbacks.current.disabled)),
            }),
            handleDrop(_view, event) {
              event.preventDefault();
              toast.info(translate.current("note.dropUnsupported"));
              return true;
            },
            handlePaste(view, event) {
              const text = event.clipboardData?.getData("text/plain") ?? "";
              const current = view.state.selection;
              if (callbacks.current.disabled) {
                return true;
              }
              event.preventDefault();
              if (!text) {
                const { files } = extractFilesFromDataTransfer(
                  event.clipboardData
                );
                const { onPasteFiles } = callbacks.current;
                if (onPasteFiles && files.length > 0) {
                  onPasteFiles(files);
                  return true;
                }
                toast.info(translate.current("note.pasteUnsupported"));
                return true;
              }
              if (
                !(current.empty || instance.isActive("literalMarkdown")) &&
                isSafeExternalUrl(text.trim())
              ) {
                instance.chain().focus().setLink({ href: text.trim() }).run();
                return true;
              }
              const prepared = prepareMarkdownDocument(text);
              if (
                pasteIntoTable(
                  instance,
                  text,
                  prepared.literal ? null : (prepared.document.content ?? [])
                )
              ) {
                return true;
              }
              if (instance.isActive("literalMarkdown") && current.from === 0) {
                instance.commands.insertContent({
                  type: "literalMarkdown",
                  content: [{ type: "text", text }],
                });
              } else if (
                instance.isActive("literalMarkdown") ||
                prepared.literal
              ) {
                instance.commands.insertContent({ type: "text", text });
              } else {
                instance.commands.insertContent(
                  prepared.document.content ?? []
                );
              }
              return true;
            },
          },
          onUpdate({ editor: current, transaction, appendedTransactions }) {
            const markdown: string =
              (
                appendedTransactions[appendedTransactions.length - 1] ??
                transaction
              ).getMeta("teakMarkdown") ??
              markdownManager.serialize(current.getJSON());
            if (markdown === lastSerialized.current) {
              return;
            }
            lastSerialized.current = markdown;
            if (markdown !== lastValue.current) {
              lastValue.current = markdown;
              callbacks.current.onChange(markdown);
            }
          },
        });
        setEditor(instance);
        return () => {
          instance.destroy();
          setEditor(null);
        };
      }),
    [extensions]
  );

  useScoped(
    () =>
      Effect.sync(() => {
        if (!editor || editor.isDestroyed) {
          return;
        }
        if (props.value === lastValue.current) {
          return;
        }
        // The same note written another way (an older save's escaping) leaves
        // the document, and the caret, alone.
        if (
          !editor.isActive("literalMarkdown") &&
          hasSameMarkdownMeaning(props.value, lastSerialized.current)
        ) {
          lastValue.current = props.value;
          return;
        }
        const prepared = prepareMarkdownDocument(props.value);
        // A note changed elsewhere (processing, another device) replaces only
        // what differs, so a caret outside the change stays where it was
        // instead of jumping.
        const { doc } = editor.state;
        const next = editor.schema.nodeFromJSON(prepared.document);
        const start = doc.content.findDiffStart(next.content);
        const end = doc.content.findDiffEnd(next.content);
        if (start !== null && end) {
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
        }
        lastValue.current = props.value;
        lastSerialized.current = markdownManager.serialize(prepared.document);
      }),
    [editor, props.value]
  );

  useScoped(
    () =>
      Effect.sync(() => {
        if (editor && !editor.isDestroyed) {
          onEditorReady?.(editor);
        }
      }),
    [editor, onEditorReady]
  );

  useScoped(() => {
    const search = callbacks.current.cardLinks?.search;
    if (linkQuery === undefined || !search) {
      return Effect.void;
    }
    const searched = Effect.sleep(CARD_LINK_SEARCH_DEBOUNCE_MS).pipe(
      Effect.andThen(Effect.tryPromise(() => search(linkQuery.trim()))),
      Effect.matchEffect({
        onFailure: () => Effect.sync(() => setLinkState({ status: "error" })),
        onSuccess: (items) =>
          Effect.sync(() => {
            setSelectedLink(0);
            setLinkState({ items, status: "ready" });
          }),
      })
    );
    return Effect.sync(() => setLinkState({ status: "loading" })).pipe(
      Effect.andThen(Effect.forkScoped(searched))
    );
  }, [linkQuery]);

  // A dialog around the editor sees Esc first and prevents it to stay open
  // (Focus does, while the slash menu is up), and ProseMirror ignores
  // prevented events, so the menu listens for that Esc itself.
  useScoped(() => {
    if (!editor || editor.isDestroyed) {
      return Effect.void;
    }
    const view = editor.view;
    // The view is gone by the time this cleanup runs when a hidden
    // <Activity> unmounts the editor, so keep its DOM node.
    const dom = view.dom;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && event.defaultPrevented && menuRef.current) {
        exitSuggestion(view, slashKey);
      }
      if (
        event.key === "Escape" &&
        event.defaultPrevented &&
        linkMenuRef.current
      ) {
        exitSuggestion(view, cardLinkKey);
      }
    };
    return listen(dom, "keydown", onKeyDown);
  }, [editor]);

  useScoped(
    () =>
      Effect.sync(() => {
        if (editor && !editor.isDestroyed) {
          if (editor.isEditable !== !props.disabled) {
            editor.setEditable(!props.disabled, false);
          }
          editor.view.dispatch(
            editor.state.tr.setMeta("teakEditorAttributes", {
              label: props.ariaLabel ?? t("note.ariaLabel"),
              placeholder: props.placeholder ?? t("note.placeholder"),
            })
          );
        }
      }),
    [editor, props.disabled, props.placeholder, props.ariaLabel, t]
  );

  const linkAnchor = useMemo(
    () =>
      linkMenu && !linkMenu.editor.isDestroyed
        ? { clientRect: linkMenu.clientRect, dom: linkMenu.editor.view.dom }
        : undefined,
    [linkMenu]
  );

  if (!hydrated) {
    return null;
  }
  const showTools = editor && !editor.isDestroyed && !props.disabled;
  return (
    <div className="block-editor relative w-full">
      {showTools ? <EditorFormatting editor={editor} /> : null}
      <div
        className="block-editor-content editorcn-content"
        data-preset="block"
        ref={mount}
      />
      {showTools ? <TableMenu editor={editor} /> : null}
      {menu && menu.editor === editor ? (
        <SlashMenu menu={menu} selected={selectedCommand.current} />
      ) : null}
      {linkMenu && linkMenu.editor === editor ? (
        <CardLinkMenu
          anchor={linkAnchor}
          onChoose={(item) => linkMenu.command(item)}
          query={linkMenu.query}
          selected={selectedLink}
          state={linkState}
        />
      ) : null}
    </div>
  );
}

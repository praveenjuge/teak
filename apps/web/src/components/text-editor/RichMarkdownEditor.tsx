import {
  BlockEditor,
  DEFAULT_ICONS,
  defaultSlashCommandItems,
  SlashCommand,
  type SlashCommandSuggestionItem,
} from "@editorcn/block-editor";
import { useTranslations } from "@teak/i18n/react";
import { cardLinkTokenTitle } from "@teak/shared/cardLinks";
import { isSafeExternalUrl } from "@teak/shared/utils/safeUrl";
import { type Editor, Extension } from "@tiptap/core";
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
import { EditorContent, useEditor } from "@tiptap/react";
import Suggestion, {
  exitSuggestion,
  type SuggestionProps,
} from "@tiptap/suggestion";
import { Effect } from "effect";
import { type ReactNode, useMemo, useRef, useState } from "react";
import { Table as TableIcon } from "vadivam-react";
import { toast } from "@/components/ui/toast";
import { listen, useScoped, useScopedLayout } from "@/lib/scoped";
import { extractFilesFromDataTransfer } from "@/lib/upload/fileDrop";
import { CardLinkMenu, type CardLinkMenuState } from "./CardLinkMenu";
import { CardLinkPillNode, CardLinkViewContext } from "./CardLinkPill";
import { EditorFormatting } from "./EditorControls";
import {
  documentExtensions,
  hasSameMarkdownMeaning,
  isWithinMarkdownLimit,
  markdownManager,
  prepareMarkdownDocument,
} from "./markdownDocument";
import { SlashMenu, slashCommandTitle } from "./SlashMenu";
import { TableMenu } from "./TableMenu";
import { insertNewTable, pasteIntoTable, TableKeys } from "./tableEditing";
import { TaskListSort } from "./taskListSort";
import type { CardLinkSuggestion, MarkdownTextEditorProps } from "./types";

// editorcn 0.6 leaves most default items without an icon and adds it only in
// its own slash menu, which Teak doesn't render.
const slashIcons: Partial<Record<string, ReactNode>> = {
  text: DEFAULT_ICONS.slashTextIcon,
  bulletList: DEFAULT_ICONS.slashBulletListIcon,
  orderedList: DEFAULT_ICONS.slashOrderedListIcon,
  taskList: DEFAULT_ICONS.slashTaskListIcon,
  blockquote: DEFAULT_ICONS.slashBlockquoteIcon,
  codeBlock: DEFAULT_ICONS.slashCodeBlockIcon,
  divider: DEFAULT_ICONS.slashDividerIcon,
};

const commands: SlashCommandSuggestionItem[] = [
  ...defaultSlashCommandItems.map((item) => {
    const icon = slashIcons[item.id];
    return item.icon || !icon ? item : { ...item, icon };
  }),
  {
    id: "table",
    title: "Table",
    description: "A table with a header row",
    keywords: ["grid", "columns", "rows"],
    icon: <TableIcon />,
    command: ({ editor, range }) => {
      insertNewTable(editor, range);
    },
  },
];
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
  const [initial] = useState(() => {
    const prepared = prepareMarkdownDocument(props.value);
    return {
      ...prepared,
      serialized: markdownManager.serialize(prepared.document),
      value: props.value,
    };
  });
  const lastSerialized = useRef(initial.serialized);
  const syncedEditor = useRef<Editor | null>(null);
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
  const [extensions] = useState(() => [
    ...documentExtensions({ cardLinkNode: CardLinkPillNode }),
    TaskListSort,
    TableKeys(isSuggesting, () => translate.current("table.headerPlaceholder")),
    Markdown,
    Placeholder.configure({
      showOnlyWhenEditable: false,
      placeholder: () =>
        callbacks.current.placeholder ?? translate.current("note.placeholder"),
    }),
    SlashCommand.configure({
      suggestion: {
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
              selectedCommand.current =
                (selectedCommand.current +
                  (event.key === "ArrowDown" ? 1 : -1) +
                  current.items.length) %
                current.items.length;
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
        // A cell holds one line of text, so block commands (and a table in a
        // table) don't apply there.
        allow: ({ editor: current }) =>
          !(
            current.isActive("codeBlock") ||
            current.isActive("literalMarkdown") ||
            current.isActive("table")
          ),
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
                    (selectedLinkRef.current +
                      (event.key === "ArrowDown" ? 1 : -1) +
                      items.length) %
                      items.length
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
        // An open slash or `[[` menu closes on Esc first.
        const leaveOnEscape = () => {
          if (
            !callbacks.current.blurOnEscape ||
            isSuggesting(this.editor.state)
          ) {
            return false;
          }
          // At once, not a frame later as the blur command does, so the
          // next key already goes to the page's shortcuts.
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
  const editor = useEditor({
    immediatelyRender: false,
    shouldRerenderOnTransaction: false,
    content: initial.document,
    editable: !props.disabled,
    autofocus: props.autoFocus ? "end" : false,
    extensions,
    editorProps: {
      attributes: () => ({
        role: "textbox",
        "aria-label":
          callbacks.current.ariaLabel ?? translate.current("note.ariaLabel"),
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
          const { files } = extractFilesFromDataTransfer(event.clipboardData);
          const { onPasteFiles } = callbacks.current;
          if (onPasteFiles && files.length > 0) {
            onPasteFiles(files);
            return true;
          }
          toast.info(translate.current("note.pasteUnsupported"));
          return true;
        }
        if (
          !(current.empty || editor?.isActive("literalMarkdown")) &&
          isSafeExternalUrl(text.trim())
        ) {
          editor?.chain().focus().setLink({ href: text.trim() }).run();
          return true;
        }
        const prepared = prepareMarkdownDocument(text);
        if (
          editor &&
          pasteIntoTable(
            editor,
            text,
            prepared.literal ? null : (prepared.document.content ?? [])
          )
        ) {
          return true;
        }
        if (editor?.isActive("literalMarkdown") && current.from === 0) {
          editor.commands.insertContent({
            type: "literalMarkdown",
            content: [{ type: "text", text }],
          });
        } else if (editor?.isActive("literalMarkdown") || prepared.literal) {
          editor?.commands.insertContent({ type: "text", text });
        } else {
          editor?.commands.insertContent(prepared.document.content ?? []);
        }
        return true;
      },
    },
    onUpdate({ editor: current, transaction, appendedTransactions }) {
      // A plugin's appended change (a ticked item moving down) comes last,
      // and carries the Markdown of the final document.
      const markdown: string =
        (
          appendedTransactions[appendedTransactions.length - 1] ?? transaction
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

  // Effects can run with an editor useEditor has already destroyed: it
  // destroys the instance when a hidden <Activity> disconnects its effects
  // and makes a new one when they reconnect, after this render.
  useScoped(
    () =>
      Effect.sync(() => {
        if (!editor || editor.isDestroyed) {
          return;
        }
        if (syncedEditor.current !== editor) {
          // Every editor instance starts from `initial`; a new one after an
          // <Activity> reveal must catch up with the current value.
          syncedEditor.current = editor;
          lastValue.current = initial.value;
          lastSerialized.current = initial.serialized;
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
    [editor, initial, props.value]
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
    // A newer query interrupts this one, waiting or searching.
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

  // The editor is destroyed before Tiptap's EditorContent unmounts. Given a
  // live editor, EditorContent resets its node views as it goes, which
  // redraws the document and lays out the whole page that's going away: on
  // a long library, every click away from it waited for that. React closes
  // this Scope before its children unmount, and useEditor makes a new editor
  // if the page comes back, as it does after an <Activity> hides it.
  useScopedLayout(
    () =>
      Effect.addFinalizer(() =>
        Effect.sync(() => {
          if (editor && !editor.isDestroyed) {
            editor.destroy();
          }
        })
      ),
    [editor]
  );

  useScoped(
    () =>
      Effect.sync(() => {
        if (editor && !editor.isDestroyed) {
          editor.setEditable(!props.disabled);
          editor.view.dispatch(
            editor.state.tr.setMeta("teakPlaceholder", props.placeholder)
          );
        }
      }),
    [editor, props.disabled, props.placeholder]
  );

  const onOpenCard = props.cardLinks?.onOpenCard;
  const targets = props.cardLinks?.targets;
  const cardLinkView = useMemo(
    () => ({ onOpenCard, targets }),
    [onOpenCard, targets]
  );
  const linkAnchor = useMemo(
    () =>
      linkMenu
        ? { clientRect: linkMenu.clientRect, dom: linkMenu.editor.view.dom }
        : undefined,
    [linkMenu]
  );

  if (!editor) {
    return null;
  }
  return (
    <CardLinkViewContext.Provider value={cardLinkView}>
      <BlockEditor editor={editor}>
        {!props.disabled && <EditorFormatting editor={editor} />}
        <EditorContent
          className="block-editor-content editorcn-content"
          data-preset="block"
          editor={editor}
        />
        {props.disabled ? null : <TableMenu editor={editor} />}
        {menu ? (
          <SlashMenu menu={menu} selected={selectedCommand.current} />
        ) : null}
        {linkMenu ? (
          <CardLinkMenu
            anchor={linkAnchor}
            onChoose={(item) => linkMenu.command(item)}
            query={linkMenu.query}
            selected={selectedLink}
            state={linkState}
          />
        ) : null}
      </BlockEditor>
    </CardLinkViewContext.Provider>
  );
}

import type { englishMessages, TeakTranslator } from "@teak/shared/i18n";
import {
  Code,
  Heading1,
  Heading2,
  Heading3,
  type IconNode,
  List,
  ListChecks,
  ListOrdered,
  Minus,
  Quote,
  Table,
  Type,
} from "vadivam";
import {
  insertDivider,
  insertTable,
  setBlock,
  toggleList,
  toggleQuote,
} from "./note/blockEdits";
import { type Edit } from "./note/edits";

type SlashCommandId =
  keyof (typeof englishMessages)["textEditor"]["slashMenu"]["commands"];

export interface SlashCommandSuggestionItem {
  edit: Edit;
  icon: IconNode;
  id: SlashCommandId;
  keywords: string[];
  title: string;
}

const block = (
  id: SlashCommandId,
  title: string,
  keywords: string[],
  icon: IconNode,
  edit: Edit
): SlashCommandSuggestionItem => ({ edit, icon, id, keywords, title });

const heading = (level: number) => setBlock({ level, type: "heading" });

export const commands: SlashCommandSuggestionItem[] = [
  block(
    "text",
    "Text",
    ["p", "paragraph"],
    Type,
    setBlock({ type: "paragraph" })
  ),
  block("h1", "Heading 1", ["title", "big", "large"], Heading1, heading(1)),
  block("h2", "Heading 2", ["subtitle", "medium"], Heading2, heading(2)),
  block("h3", "Heading 3", ["subtitle", "small"], Heading3, heading(3)),
  block(
    "bulletList",
    "Bullet List",
    ["unordered"],
    List,
    toggleList("bulletList")
  ),
  block(
    "orderedList",
    "Numbered List",
    ["ordered"],
    ListOrdered,
    toggleList("orderedList")
  ),
  block(
    "taskList",
    "Task List",
    ["todo", "checkbox"],
    ListChecks,
    toggleList("taskList")
  ),
  block("blockquote", "Quote", ["blockquote"], Quote, toggleQuote),
  block(
    "codeBlock",
    "Code",
    ["codeblock"],
    Code,
    setBlock({ language: "plaintext", type: "code" }, true)
  ),
  block("divider", "Divider", [], Minus, insertDivider),
  block(
    "table",
    "Table",
    ["grid", "columns", "rows"],
    Table,
    insertTable(3, 3)
  ),
];

/** The commands whose name, in the reader's language or English, or whose keywords hold `query`. */
export const matchingCommands = (
  query: string,
  t: TeakTranslator<"textEditor">
): SlashCommandSuggestionItem[] => {
  const wanted = query.toLowerCase();
  return commands.filter(({ id, title, keywords }) =>
    [t(`slashMenu.commands.${id}`), title, ...keywords]
      .join(" ")
      .toLowerCase()
      .includes(wanted)
  );
};

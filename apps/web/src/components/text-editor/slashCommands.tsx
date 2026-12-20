import type { ChainedCommands, Editor, Range } from "@tiptap/core";
import type { ReactNode } from "react";
import {
  Code,
  Heading1,
  Heading2,
  Heading3,
  List,
  ListChecks,
  ListOrdered,
  Minus,
  Quote,
  Table,
  Type,
} from "vadivam-react";
import { insertNewTable } from "./tableEditing";

export interface SlashCommandSuggestionItem {
  command: (editor: Editor, range: Range) => boolean;
  icon: ReactNode;
  id: string;
  keywords: string[];
  title: string;
}

function block(
  id: string,
  title: string,
  keywords: string[],
  icon: ReactNode,
  apply: (chain: ChainedCommands) => ChainedCommands
): SlashCommandSuggestionItem {
  return {
    id,
    title,
    keywords,
    icon,
    command: (editor, range) =>
      apply(editor.chain().focus().deleteRange(range)).run(),
  };
}

export const commands: SlashCommandSuggestionItem[] = [
  block("text", "Text", ["p", "paragraph"], <Type />, (chain) =>
    chain.setParagraph()
  ),
  block("h1", "Heading 1", ["title", "big", "large"], <Heading1 />, (chain) =>
    chain.setHeading({ level: 1 })
  ),
  block("h2", "Heading 2", ["subtitle", "medium"], <Heading2 />, (chain) =>
    chain.setHeading({ level: 2 })
  ),
  block("h3", "Heading 3", ["subtitle", "small"], <Heading3 />, (chain) =>
    chain.setHeading({ level: 3 })
  ),
  block("bulletList", "Bullet List", ["unordered"], <List />, (chain) =>
    chain.toggleBulletList()
  ),
  block("orderedList", "Numbered List", ["ordered"], <ListOrdered />, (chain) =>
    chain.toggleOrderedList()
  ),
  block(
    "taskList",
    "Task List",
    ["todo", "checkbox"],
    <ListChecks />,
    (chain) => chain.toggleTaskList()
  ),
  block("blockquote", "Quote", ["blockquote"], <Quote />, (chain) =>
    chain.setParagraph().toggleBlockquote()
  ),
  block("codeBlock", "Code", ["codeblock"], <Code />, (chain) =>
    chain.toggleCodeBlock({ language: "plaintext" })
  ),
  block("divider", "Divider", [], <Minus />, (chain) =>
    chain.setHorizontalRule()
  ),
  {
    id: "table",
    title: "Table",
    keywords: ["grid", "columns", "rows"],
    icon: <Table />,
    command: insertNewTable,
  },
];

import type { Token, Tokens } from "marked";
import { lexMarkdown, plainText } from "./markdownTokens";

/**
 * The tasks in a note's Markdown, and ticking one as the web's editor does:
 * flip that one line, then move the item within its own list, below the open
 * items when ticked or to the end of them when unticked. Children move with
 * their item, and every other line stays as written. Apple and Android run
 * the same rows (`__tests__/fixtures/taskLists.json`).
 */

/** How much of a task's text names it, so a cut note can still name one. */
export const TASK_NAME_LENGTH = 200;

export interface NoteTask {
  readonly checked: boolean;
  /** 0 for a task that isn't inside another list. */
  readonly depth: number;
  /** The line it starts on, from 0. */
  readonly line: number;
  /** Its text as written after the box, on its own line. */
  readonly text: string;
}

/** A task to tick or untick. `line` tells apart tasks with the same text. */
export interface TaskEdit {
  readonly checked: boolean;
  readonly line?: number;
  readonly text: string;
}

interface Found extends NoteTask {
  readonly list: { readonly end: number; readonly starts: readonly number[] };
}

const TASK_LINE = /^(\s*[-*+]\s+\[)([ xX])(\]\s+)(.*)$/u;
const LINE_BREAK = /\r\n|\r|\n/u;

const linesOf = (markdown: string) => markdown.split(LINE_BREAK);
const isBlank = (line: string | undefined) => !line?.trim();
const lineCount = (raw: string) => raw.split("\n").length - 1;
const indentOf = (line: string) => line.length - line.trimStart().length;

const findTasks = (
  tokens: readonly Token[],
  lines: readonly string[],
  first = 0,
  depth = 0
): Found[] => {
  const found: Found[] = [];
  let line = first;
  for (const token of tokens) {
    if (token.type === "list") {
      const starts: number[] = [];
      const list = { end: line + lineCount(token.raw.trimEnd()) + 1, starts };
      let start = line;
      for (const item of (token as Tokens.List).items) {
        starts.push(start);
        const task = item.task ? TASK_LINE.exec(lines[start] ?? "") : null;
        if (task) {
          found.push({
            checked: task[2] !== " ",
            depth,
            line: start,
            list,
            text: task[4]?.trim() ?? "",
          });
        }
        found.push(...findTasks(item.tokens, lines, start, depth + 1));
        start += lineCount(item.raw);
      }
    }
    line += lineCount(token.raw);
  }
  return found;
};

const tasksIn = (markdown: string, lines: readonly string[]) =>
  findTasks(lexMarkdown(markdown), lines);

/** Every task in a note, top to bottom. */
export const noteTasks = (markdown: string): NoteTask[] =>
  tasksIn(markdown, linesOf(markdown)).map(
    ({ checked, depth, line, text }) => ({ checked, depth, line, text })
  );

/** Where a list's items go once item `index` is toggled to its `checked`. */
export const sortedTaskOrder = (
  checked: readonly boolean[],
  index: number
): number[] => {
  const others = checked.map((_, at) => at).filter((at) => at !== index);
  let target = 0;
  for (const [position, at] of others.entries()) {
    if (!checked[at]) {
      target = position + 1;
    }
  }
  return [...others.slice(0, target), index, ...others.slice(target)];
};

const nameOf = (text: string) => text.trim().slice(0, TASK_NAME_LENGTH).trim();
const wordsOf = (text: string) =>
  nameOf(plainText(lexMarkdown(text)).replace(/\s+/gu, " ")).toLowerCase();

/** The task an edit means: the one on its line, else the nearest that matches. */
const taskFor = (tasks: readonly Found[], edit: TaskEdit) => {
  const name = nameOf(edit.text);
  const exact = tasks.filter((task) => nameOf(task.text) === name);
  const words = wordsOf(edit.text);
  const matches =
    exact.length > 0 || !words
      ? exact
      : tasks.filter((task) => wordsOf(task.text) === words);
  if (edit.line === undefined) {
    return (
      matches.find((task) => task.checked !== edit.checked) ?? matches.at(0)
    );
  }
  const away = (task: Found) => Math.abs(task.line - (edit.line ?? 0));
  return matches.reduce<Found | undefined>(
    (nearest, task) =>
      nearest && away(nearest) <= away(task) ? nearest : task,
    undefined
  );
};

/** The list's lines with item `index` in its new place; blank lines stay put. */
const reordered = (
  lines: readonly string[],
  { list: { end, starts } }: Found,
  index: number,
  checked: readonly boolean[]
): string[] | null => {
  const items = starts.map((start, at) =>
    lines.slice(start, starts[at + 1] ?? end)
  );
  const indent = indentOf(items[0]?.[0] ?? "");
  // Text that runs on without an indent, or an item indented unlike the rest,
  // would join another item once moved.
  const uneven = items.some((item) =>
    item.some((line, at) =>
      at === 0
        ? indentOf(line) !== indent
        : !isBlank(line) && indentOf(line) <= indent
    )
  );
  if (uneven) {
    return null;
  }
  const parts = items.map((item) => {
    let end = item.length;
    while (end > 0 && isBlank(item[end - 1])) {
      end -= 1;
    }
    return { gap: item.slice(end), item: item.slice(0, end) };
  });
  return sortedTaskOrder(checked, index).flatMap((from, to) => [
    ...(parts[from]?.item ?? []),
    ...(parts[to]?.gap ?? []),
  ]);
};

/**
 * A note with one task ticked or unticked; the note itself when the task is
 * that way already, and null when it has no such task.
 */
export const withTask = (markdown: string, edit: TaskEdit): string | null => {
  const lines = linesOf(markdown);
  const tasks = tasksIn(markdown, lines);
  const task = taskFor(tasks, edit);
  if (!task) {
    return null;
  }
  if (task.checked === edit.checked) {
    return markdown;
  }
  lines[task.line] = (lines[task.line] ?? "").replace(
    TASK_LINE,
    (_, before, _box, after, text) =>
      `${before}${edit.checked ? "x" : " "}${after}${text}`
  );
  const { end, starts } = task.list;
  const siblings = tasks.filter(({ list }) => list === task.list);
  if (starts.length > 1 && siblings.length === starts.length) {
    const moved = reordered(
      lines,
      task,
      starts.indexOf(task.line),
      siblings.map((other) => (other === task ? edit.checked : other.checked))
    );
    if (moved) {
      lines.splice(starts[0] ?? 0, end - (starts[0] ?? 0), ...moved);
    }
  }
  return lines.join(markdown.includes("\r\n") ? "\r\n" : "\n");
};

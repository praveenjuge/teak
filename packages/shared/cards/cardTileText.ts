import {
  markdownToPlainText,
  startsWithTable,
} from "../text/markdownPlainText";
import { noteTasks, TASK_NAME_LENGTH } from "../text/taskLists";

/** A task a tile shows with its checkbox; `line` and `name` say which it is. */
export interface TileTask {
  checked: boolean;
  depth?: number;
  line: number;
  /** Its text in the note, when that isn't `text`. */
  name?: string;
  text: string;
}

export type TileRow = TileTask | { text: string };

/**
 * A card's words as its grid tile shows them, in plain text: `title` (the
 * first line, for its name and screen-reader label), `heading` and `body`
 * (a note's first line and the rest; any other card's whole text in
 * `body`). A note with tasks near its top also has `rows`: what's under the
 * heading, line by line, so each task can be ticked. The backend sends it with grid pages so the web app can draw
 * tiles without its Markdown parser; the app works it out itself for a card
 * that came without it.
 */
export interface CardTileText {
  body?: string;
  heading?: string;
  rows?: TileRow[];
  title?: string;
}

const MAX_NOTE_PREVIEW_SOURCE = 4000;

/** A note's first line as its heading and the rest as its body. */
export function splitNotePreview(content?: string | null): {
  body: string;
  heading?: string;
} {
  const source = (content ?? "").slice(0, MAX_NOTE_PREVIEW_SOURCE).trim();
  const breakAt = source.search(/\n\s*\n|\n/);
  if (
    breakAt === -1 ||
    startsWithTable(source) ||
    startsWithTask(source.slice(0, breakAt))
  ) {
    return { body: source };
  }
  const heading = source.slice(0, breakAt).trim();
  const body = source.slice(breakAt).trim();
  return body ? { heading, body } : { body: heading };
}

// The rows stop well before a grid page cuts a note's content (1,200
// characters), so the app can always tick a task a tile shows.
const MAX_ROWS_SOURCE = 1000;
const MAX_ROWS = 14;

/** Whether a line of a note is a task. */
const startsWithTask = (line: string) => noteTasks(line).length > 0;

const noteRows = (
  content: string,
  hasHeading: boolean
): TileRow[] | undefined => {
  const source = content.slice(0, MAX_NOTE_PREVIEW_SOURCE);
  const tasks = new Map(noteTasks(source).map((task) => [task.line, task]));
  if (tasks.size === 0) {
    return;
  }
  const rows: TileRow[] = [];
  let words: string[] = [];
  let shown = false;
  const addWords = () => {
    const text = markdownToPlainText(words.join("\n"));
    words = [];
    if (text) {
      rows.push({ text });
    }
  };
  const lines = source.split(/\r\n|\r|\n/u);
  const first = lines.findIndex((line) => line.trim());
  let read = 0;
  for (const [index, line] of lines.entries()) {
    if (read >= MAX_ROWS_SOURCE || rows.length >= MAX_ROWS) {
      break;
    }
    read += line.length + 1;
    const task = tasks.get(index);
    if (task) {
      addWords();
      const name = task.text.slice(0, TASK_NAME_LENGTH);
      const text = markdownToPlainText(name) || name;
      rows.push({
        checked: task.checked,
        ...(task.depth > 0 ? { depth: task.depth } : {}),
        line: index,
        ...(name === text ? {} : { name }),
        text,
      });
      shown = true;
    } else if (!(hasHeading && index === first)) {
      words.push(line);
    }
  }
  addWords();
  return shown ? rows : undefined;
};

/** The plain-text name a card without a title of its own goes by. */
export const contentTitle = (content?: string | null): string =>
  markdownToPlainText(content?.trim().split("\n", 1)[0]).trim();

const WORD_TILE_TYPES = new Set(["text", "quote", "palette"]);

/**
 * The tile text for a card whose tile shows its words (notes, quotes, a
 * palette without colours); undefined for every other card.
 */
export const cardTileText = (card: {
  content?: string | null;
  type?: string;
}): CardTileText | undefined => {
  if (!(card.type && WORD_TILE_TYPES.has(card.type) && card.content)) {
    return;
  }
  const tile: CardTileText = {};
  const title = contentTitle(card.content);
  if (title) {
    tile.title = title;
  }
  if (card.type === "text") {
    const { heading, body } = splitNotePreview(card.content);
    const headingText = markdownToPlainText(heading);
    if (headingText) {
      tile.heading = headingText;
    }
    const bodyText = markdownToPlainText(body);
    if (bodyText) {
      tile.body = bodyText;
    }
    const rows = noteRows(card.content, heading !== undefined);
    if (rows) {
      tile.rows = rows;
    }
  } else {
    const bodyText = markdownToPlainText(card.content);
    if (bodyText) {
      tile.body = bodyText;
    }
  }
  return tile;
};

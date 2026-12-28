import { setBlock, toggleList, toggleQuote } from "./blockEdits";
import { type Edit, toggleMark } from "./edits";

export interface EditorKey {
  readonly alt: boolean;
  readonly event: Event;
  readonly key: string;
  /** Cmd on a Mac, Ctrl elsewhere. */
  readonly mod: boolean;
  readonly shift: boolean;
}

const HEADING_KEY = /^Digit([1-6])$/u;

/** The edit a key with Mod held makes. */
export const editForKey = (
  { alt, key, shift }: EditorKey,
  code: string
): Edit | null => {
  if (alt) {
    const level = HEADING_KEY.exec(code)?.[1] ?? /^[1-6]$/u.exec(key)?.[0];
    if (level) {
      return setBlock({ level: Number(level), type: "heading" }, true);
    }
    if (code === "Digit0" || key === "0") {
      return setBlock({ type: "paragraph" });
    }
    return code === "KeyC" || key === "c"
      ? setBlock({ language: null, type: "code" }, true)
      : null;
  }
  if (shift) {
    switch (code || key) {
      case "Digit7":
      case "7":
        return toggleList("orderedList");
      case "Digit8":
      case "8":
        return toggleList("bulletList");
      case "Digit9":
      case "9":
        return toggleList("taskList");
      default:
    }
    switch (key.toLowerCase()) {
      case "b":
        return toggleQuote;
      case "s":
        return toggleMark("strike");
      default:
        return null;
    }
  }
  switch (key.toLowerCase()) {
    case "b":
      return toggleMark("bold");
    case "i":
      return toggleMark("italic");
    default:
      return null;
  }
};

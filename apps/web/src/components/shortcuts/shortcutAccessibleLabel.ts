import type { englishMessages, TeakTranslator } from "@teak/shared/i18n";
import type { ShortcutRow } from "@/lib/keyboardShortcuts";

type ShortcutsTranslator = TeakTranslator<"modals.shortcuts">;
type KeyName = keyof typeof englishMessages.modals.shortcuts.keyNames;

const KEY_NAMES: Record<string, KeyName> = {
  "←": "leftArrow",
  "↑": "upArrow",
  "→": "rightArrow",
  "↓": "downArrow",
  "/": "slash",
  "?": "questionMark",
  "⌥": "option",
  "⌘": "command",
  "⇧": "shift",
  "↩": "return",
};

export function shortcutAccessibleLabel(
  row: ShortcutRow,
  t: ShortcutsTranslator
): string {
  if (row.syntax) {
    return t("typeKeys", { keys: row.keys.join(" ") });
  }
  const names = row.keys.map((key) => {
    const name = KEY_NAMES[key];
    return name ? t(`keyNames.${name}`) : key;
  });
  if (row.combo) {
    return names.join(t("comboSeparator"));
  }
  return names.join(
    row.sequence ? t("sequenceSeparator") : t("alternativeSeparator")
  );
}

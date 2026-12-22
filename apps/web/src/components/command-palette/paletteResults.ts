import { platformKey } from "@/lib/keyboardShortcuts";
import type { AppCommand } from "@/lib/shortcutOverlays";
import {
  APP_ACTIONS,
  appActionKeys,
  GO_TO,
  GO_TO_TARGETS,
  type GoToTarget,
  goToKeys,
  isLibraryViewTarget,
} from "../../lib/appCommands";
import {
  PALETTE_MIN_CARD_QUERY_LENGTH,
  type PaletteCard,
  paletteActions,
  paletteCardHost,
  paletteCardTitle,
} from "../../lib/commandPalette";
import {
  FOLDER_DOT_CLASSES,
  FOLDER_ICON_CLASSES,
  type FolderSummary,
  folderPath,
} from "../../lib/folders";
import type { Translations } from "../../lib/i18n";
import { libraryViewLabel } from "../../lib/libraryViews";
import {
  SETTINGS_SECTION_KEYWORDS,
  type SettingsSection,
} from "../../lib/settingsSections";
import type { Option } from "./PaletteView";

export type PaletteCardsState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "error" }
  | { status: "ready"; cards: PaletteCard[] };

const CARD_SCORE = 0.5;
const SEARCH_ALL_SCORE = 0.01;

const isSubsequence = (text: string, search: string): boolean => {
  let at = 0;
  for (const char of text) {
    if (char === search[at]) {
      at += 1;
      if (at === search.length) {
        return true;
      }
    }
  }
  return false;
};

export function scorePaletteMatch(
  label: string,
  search: string,
  keywords: readonly string[] = []
): number {
  const query = search.trim().toLowerCase();
  if (!query) {
    return 1;
  }
  const text = label.toLowerCase();
  if (text === query) {
    return 1;
  }
  if (text.startsWith(query)) {
    return 0.9;
  }
  if (text.split(/[\s\-_/:]+/u).some((word) => word.startsWith(query))) {
    return 0.8;
  }
  if (text.includes(query)) {
    return 0.7;
  }
  const others = keywords.map((keyword) => keyword.toLowerCase());
  if (others.some((keyword) => keyword.startsWith(query))) {
    return 0.6;
  }
  if (others.some((keyword) => keyword.includes(query))) {
    return 0.55;
  }
  if (isSubsequence(text, query)) {
    return 0.3;
  }
  if (others.some((keyword) => isSubsequence(keyword, query))) {
    return 0.1;
  }
  return 0;
}

export function filterPaletteItem(
  value: string,
  search: string,
  keywords?: string[]
): number {
  if (value.startsWith("card:")) {
    return CARD_SCORE;
  }
  if (value === "search-all") {
    return SEARCH_ALL_SCORE;
  }
  if (!keywords?.length) {
    return 0;
  }
  const [label = "", ...rest] = keywords;
  return scorePaletteMatch(label, search, rest);
}

interface PaletteRow extends Option {
  command: AppCommand;
  keywords: string[];
}

interface PaletteGroup {
  heading: string;
  /** The server's card rows: already matched, never filtered here. */
  rows: PaletteRow[] | "cards";
  value: string;
}

interface RankedGroup {
  group: PaletteGroup;
  rows: PaletteRow[];
  score: number;
}

export function rankPaletteGroups(
  groups: readonly PaletteGroup[],
  query: string
): RankedGroup[] {
  const searching = query.trim().length > 0;
  const ranked: RankedGroup[] = [];
  for (const group of groups) {
    if (group.rows === "cards") {
      ranked.push({ group, rows: [], score: CARD_SCORE });
      continue;
    }
    const rows = group.rows
      .map((row) => ({
        row,
        score: searching
          ? filterPaletteItem(row.value, query, row.keywords)
          : 1,
      }))
      .filter(({ score }) => score > 0);
    if (searching) {
      rows.sort((a, b) => b.score - a.score);
    }
    if (rows.length > 0) {
      ranked.push({
        group,
        rows: rows.map(({ row }) => row),
        score: rows[0]?.score ?? 0,
      });
    }
  }
  if (searching) {
    ranked.sort((a, b) => b.score - a.score);
  }
  return ranked;
}

interface ResultsInput {
  readonly apple: boolean;
  readonly cards: PaletteCardsState;
  readonly folders: readonly FolderSummary[] | undefined;
  readonly i18n: Translations;
  readonly pathname: string | null;
  readonly query: string;
  readonly settingsSections: readonly SettingsSection[];
}

/** The palette's rows for the words typed, and what picking each one does. */
export function paletteResults({
  apple,
  cards,
  folders,
  i18n,
  pathname,
  query,
  settingsSections,
}: ResultsInput) {
  const tLinkTitle = i18n.t("lib.linkTitle");
  const t = i18n.t("commandPalette");
  const tViews = i18n.t("lib.libraryViews");
  const tSettingsNav = i18n.t("settings.nav");
  const trimmed = query.trim();
  const placeLabel = (target: GoToTarget) =>
    isLibraryViewTarget(target)
      ? libraryViewLabel(target, tViews)
      : t(`views.${target}`);

  const groups: PaletteGroup[] = [
    {
      heading: t("groups.navigate"),
      value: "navigate",
      rows: GO_TO_TARGETS.map((target) => {
        const { href, keywords } = GO_TO[target];
        const label = placeLabel(target);
        return {
          label,
          icon: target,
          keys: goToKeys(target).map((key) => platformKey(key, apple)),
          keywords: [label, ...keywords],
          command: { kind: "navigate", href },
          value: `view:${target}`,
        };
      }),
    },
  ];
  if (trimmed.length >= PALETTE_MIN_CARD_QUERY_LENGTH) {
    groups.push({ heading: t("groups.cards"), rows: "cards", value: "cards" });
  }
  groups.push(
    {
      heading: t("groups.actions"),
      value: "actions",
      rows: paletteActions(pathname).flatMap((id) => {
        const entry = APP_ACTIONS[id].palette;
        if (!entry) {
          return [];
        }

        const label = t(`actions.${entry.label}`);
        const keys = appActionKeys(id);
        return [
          {
            label,
            icon: entry.label,
            keys: keys.map((key) => platformKey(key, apple)),
            keywords: [label, ...entry.keywords],
            command: { kind: "action", id },
            value: `action:${id}`,
          },
        ];
      }),
    },
    {
      heading: t("groups.settings"),
      value: "settings",
      rows: settingsSections
        .filter(({ id }) => id !== "account")
        .map(({ href, id }) => {
          const section = tSettingsNav(id);
          const label = t("settingsSection", { section });
          return {
            label,
            icon: id,
            keywords: [
              label,
              section,
              "settings",
              ...SETTINGS_SECTION_KEYWORDS[id],
            ],
            command: { kind: "navigate", href },
            value: `settings:${id}`,
          };
        }),
    },
    {
      heading: t("groups.folders"),
      value: "folders",
      rows: (folders ?? []).map((folder) => ({
        label: folder.name,
        icon: folder.kind === "smart" ? "smart" : "folder",
        color: folder.color
          ? (folder.kind === "smart"
              ? FOLDER_ICON_CLASSES
              : FOLDER_DOT_CLASSES)[folder.color]
          : undefined,
        keywords: [
          folder.name,
          folder.kind === "smart" ? "smart folder" : "folder",
        ],
        command: { kind: "navigate", href: folderPath(folder.id) },
        title: folder.name,
        value: `folder:${folder.id}`,
      })),
    }
  );

  const commands = new Map<string, AppCommand>();
  const results = rankPaletteGroups(groups, query).map(({ group, rows }) => {
    const options: Option[] = [];
    for (const { command, keywords: _, ...option } of rows) {
      commands.set(option.value, command);
      options.push(option);
    }
    if (group.rows === "cards" && cards.status === "ready") {
      for (const card of cards.cards) {
        const label = paletteCardTitle(card, t, tLinkTitle);
        const value = `card:${card.id}`;
        commands.set(value, { kind: "card", cardId: card.id });
        options.push({
          value,
          label,
          title: label,
          icon: card.type,
          host: paletteCardHost(card),
        });
      }
      commands.set("search-all", { kind: "search", query: trimmed });
      options.push({
        value: "search-all",
        label: t("cards.searchAll", { query: trimmed }),
        icon: "search",
      });
    }
    return { id: group.value, heading: group.heading, options };
  });
  return { commands, results };
}

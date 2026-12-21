import { useTranslations } from "@teak/i18n/react";
import { Effect } from "effect";
import { useMemo, useState } from "react";
import { EffectView } from "@/components/ui/EffectView";
import { useIsApplePlatform } from "@/hooks/useIsApplePlatform";
import {
  type InfiniteQueryResult,
  skipToken,
  useInfiniteQuery,
} from "@/lib/appStore";
import { platformKey } from "@/lib/keyboardShortcuts";
import { useScoped } from "@/lib/scoped";
import { useBillingEnabled } from "../../hooks/useBillingEnabled";
import { useDebouncedValue } from "../../hooks/useDebouncedValue";
import { useFolders } from "../../hooks/useFolders";
import { useNetworkStatus } from "../../hooks/useNetworkStatus";
import {
  APP_ACTIONS,
  type AppActionId,
  appActionKeys,
  GO_TO,
  GO_TO_TARGETS,
  type GoToTarget,
  goToKeys,
  isLibraryViewTarget,
} from "../../lib/appCommands";
import { REMOTE_SEARCH_DEBOUNCE_MS } from "../../lib/cardsSearchState";
import {
  PALETTE_CARD_LIMIT,
  PALETTE_MIN_CARD_QUERY_LENGTH,
  type PaletteCard,
  paletteActions,
  paletteCardHost,
  paletteCardSearchArgs,
  paletteCardTitle,
} from "../../lib/commandPalette";
import {
  FOLDER_DOT_CLASSES,
  FOLDER_ICON_CLASSES,
  type FolderSummary,
  folderPath,
} from "../../lib/folders";
import { libraryViewLabel } from "../../lib/libraryViews";
import { cardQueries } from "../../lib/queries/cards";
import {
  SETTINGS_SECTION_KEYWORDS,
  type SettingsSection,
  visibleSettingsSections,
} from "../../lib/settingsSections";
import { type Option, PaletteView } from "./PaletteView";
export type CommandPaletteCommand =
  | { kind: "navigate"; href: string }
  | { kind: "card"; cardId: string }
  | { kind: "search"; query: string }
  | { kind: "action"; id: AppActionId };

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
  command: CommandPaletteCommand;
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

interface ResultsProps {
  cards: PaletteCardsState;
  folders: readonly FolderSummary[] | undefined;
  pathname: string | null;
  query: string;
  settingsSections: readonly SettingsSection[];
}

function useResults({
  cards,
  folders,
  pathname,
  query,
  settingsSections,
}: ResultsProps) {
  const apple = useIsApplePlatform();
  const tLinkTitle = useTranslations("lib.linkTitle");
  const t = useTranslations("commandPalette");
  const tViews = useTranslations("lib.libraryViews");
  const tSettingsNav = useTranslations("settings.nav");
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

  const commands = new Map<string, CommandPaletteCommand>();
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

function usePaletteCards(query: string, pathname: string | null) {
  const { isOnline } = useNetworkStatus();
  const trimmed = query.trim();
  const [debounced] = useDebouncedValue(trimmed, REMOTE_SEARCH_DEBOUNCE_MS);
  const active = debounced.length >= PALETTE_MIN_CARD_QUERY_LENGTH;
  const args = useMemo(
    () => (active ? paletteCardSearchArgs(debounced, pathname) : skipToken),
    [active, debounced, pathname]
  );
  const {
    data: firstPage,
    error,
  }: InfiniteQueryResult<PaletteCard[] | undefined> = useInfiniteQuery({
    ...cardQueries.search(args, PALETTE_CARD_LIMIT),
    select: (data) => data.pages[0]?.items as PaletteCard[] | undefined,
    throwOnError: false,
  });
  const result = firstPage ?? error ?? undefined;

  if (trimmed.length < PALETTE_MIN_CARD_QUERY_LENGTH) {
    return { status: "idle" } as const;
  }
  if (!isOnline || result instanceof Error) {
    return { status: "error" } as const;
  }
  if (debounced !== trimmed || result === undefined) {
    return { status: "loading" } as const;
  }
  return {
    status: "ready",
    cards: result.slice(0, PALETTE_CARD_LIMIT),
  } as const;
}

interface CommandPaletteProps {
  finalFocus?: () => HTMLElement | boolean;
  onOpenChange: (open: boolean) => void;
  onSelect: (command: CommandPaletteCommand) => void;
  open: boolean;
  pathname: string | null;
}

export function CommandPalette({
  finalFocus,
  onOpenChange,
  onSelect,
  open,
  pathname,
}: CommandPaletteProps) {
  const t = useTranslations("commandPalette");
  const [query, setQuery] = useState("");
  const folders = useFolders();
  const settingsSections = visibleSettingsSections(useBillingEnabled());
  const cards = usePaletteCards(open ? query : "", pathname);

  useScoped(
    () =>
      Effect.sync(() => {
        if (!open) {
          setQuery("");
        }
      }),
    [open]
  );

  const { results, commands } = useResults({
    query,
    pathname,
    cards,
    folders,
    settingsSections,
  });
  const shortcuts = useTranslations("modals.shortcuts");
  return (
    <EffectView
      component={PaletteView}
      onEmit={(event) => {
        switch (event._tag) {
          case "Close":
            onOpenChange(false);
            break;
          case "Closed": {
            const target = finalFocus?.();
            if (target instanceof HTMLElement) {
              target.focus({ preventScroll: true });
            }
            break;
          }
          case "Query":
            setQuery(event.value);
            break;
          case "Pick": {
            const command = commands.get(event.value);
            if (command) {
              onSelect(command);
            }
            break;
          }
          default:
            break;
        }
      }}
      props={{
        open,
        query,
        title: t("title"),
        description: t("description"),
        inputLabel: t("inputLabel"),
        placeholder: t("placeholder"),
        resultsLabel: t("resultsLabel"),
        groups: results,
        thenLabel: shortcuts("then"),
        smart: t("smartFolder"),
        noResults: t("noResults"),
        loading: t("cards.searching"),
        error: t("cards.searchFailed"),
        status: cards.status,
      }}
    />
  );
}

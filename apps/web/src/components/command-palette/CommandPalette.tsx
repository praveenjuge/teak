import { useTranslations } from "@teak/i18n/react";
import { Effect } from "effect";
import { type ReactNode, useMemo, useState } from "react";
import { FolderSearch, Search } from "vadivam-react";
import {
  type InfiniteQueryResult,
  skipToken,
  useInfiniteQuery,
} from "@/lib/appStore";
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
import { cardTypeIcon } from "../../lib/cardTypes";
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
  FOLDER_ICON_CLASSES,
  type FolderSummary,
  folderPath,
} from "../../lib/folders";
import { libraryViewLabel } from "../../lib/libraryViews";
import { cardQueries } from "../../lib/queries/cards";
import {
  SETTINGS_SECTION_KEYWORDS,
  SETTINGS_SECTIONS,
  type SettingsSection,
  visibleSettingsSections,
} from "../../lib/settingsSections";
import { FolderDot } from "../folders/FolderDot";
import { ShortcutHint } from "../shortcuts/KeyboardShortcutsDialog";
import {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "../ui/command";
import { Skeleton } from "../ui/skeleton";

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

// Key hints mean nothing on a touch screen without a keyboard.
export const SHORTCUT_HINT_CLASS = "ml-auto pointer-coarse:hidden";

const CARD_SCORE = 0.5;
const SEARCH_ALL_SCORE = 0.01;

/** Whether `search`'s characters appear in `text` in order. */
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

/**
 * How well `search` matches a row's label, then its other keywords: 1 for the
 * label itself, less for a prefix, a word's prefix, a substring, a keyword,
 * and least for the letters in order ("stg" finds Settings). 0 hides it.
 */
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

interface PaletteRow {
  children: ReactNode;
  keywords: string[];
  onSelect: () => void;
  title?: string;
  value: string;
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

/**
 * The groups with only the rows the query matches, best first, and the
 * groups ordered by their best row. An empty query keeps every row in place.
 */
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

interface CommandPaletteResultsProps {
  cards: PaletteCardsState;
  folders: readonly FolderSummary[] | undefined;
  onSelect: (command: CommandPaletteCommand) => void;
  pathname?: string | null;
  query: string;
  /** The Settings pages to offer; Plan is left out where billing is off. */
  settingsSections?: readonly SettingsSection[];
}

export function CommandPaletteResults({
  cards,
  folders,
  onSelect,
  pathname,
  query,
  settingsSections = SETTINGS_SECTIONS,
}: CommandPaletteResultsProps) {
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
        const { href, icon: Icon, keywords } = GO_TO[target];
        const label = placeLabel(target);
        return {
          children: (
            <>
              <Icon />
              <span className="truncate">{label}</span>
              <span aria-hidden="true" className={SHORTCUT_HINT_CLASS}>
                <ShortcutHint
                  row={{ keys: goToKeys(target), label, sequence: true }}
                />
              </span>
            </>
          ),
          keywords: [label, ...keywords],
          onSelect: () => onSelect({ kind: "navigate", href }),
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
        const { icon: Icon } = entry;
        const label = t(`actions.${entry.label}`);
        const keys = appActionKeys(id);
        return [
          {
            children: (
              <>
                <Icon />
                <span className="truncate">{label}</span>
                {keys.length > 0 ? (
                  <span aria-hidden="true" className={SHORTCUT_HINT_CLASS}>
                    <ShortcutHint row={{ keys, label }} />
                  </span>
                ) : null}
              </>
            ),
            keywords: [label, ...entry.keywords],
            onSelect: () => onSelect({ kind: "action", id }),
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
        .map(({ href, icon: Icon, id }) => {
          const section = tSettingsNav(id);
          const label = t("settingsSection", { section });
          return {
            children: (
              <>
                <Icon />
                <span className="truncate">{label}</span>
              </>
            ),
            keywords: [
              label,
              section,
              "settings",
              ...SETTINGS_SECTION_KEYWORDS[id],
            ],
            onSelect: () => onSelect({ kind: "navigate", href }),
            value: `settings:${id}`,
          };
        }),
    },
    {
      heading: t("groups.folders"),
      value: "folders",
      rows: (folders ?? []).map((folder) => ({
        children: (
          <>
            {folder.kind === "smart" ? (
              <FolderSearch
                aria-label={t("smartFolder")}
                className={
                  folder.color ? FOLDER_ICON_CLASSES[folder.color] : undefined
                }
              />
            ) : (
              <span className="flex size-4 shrink-0 items-center justify-center">
                <FolderDot className="size-[7px]" color={folder.color} />
              </span>
            )}
            <span className="min-w-0 truncate" dir="auto">
              {folder.name}
            </span>
          </>
        ),
        keywords: [
          folder.name,
          folder.kind === "smart" ? "smart folder" : "folder",
        ],
        onSelect: () =>
          onSelect({ kind: "navigate", href: folderPath(folder.id) }),
        title: folder.name,
        value: `folder:${folder.id}`,
      })),
    }
  );

  const ranked = rankPaletteGroups(groups, query);
  return (
    <>
      {/* The server's card rows aren't counted. Once a query is long enough
          to search cards, "Search all" is always offered instead. */}
      {ranked.length === 0 && (
        <CommandEmpty className="text-muted-foreground py-4 text-center text-[13px]">
          {t("noResults")}
        </CommandEmpty>
      )}
      {ranked.map(({ group, rows }) => (
        <CommandGroup heading={group.heading} key={group.value}>
          {group.rows === "cards" ? (
            <PaletteCardRows
              cards={cards}
              onSelect={onSelect}
              query={trimmed}
            />
          ) : (
            rows.map((row) => (
              <CommandItem
                key={row.value}
                onSelect={row.onSelect}
                title={row.title}
                value={row.value}
              >
                {row.children}
              </CommandItem>
            ))
          )}
        </CommandGroup>
      ))}
    </>
  );
}

function PaletteCardRows({
  cards,
  onSelect,
  query,
}: {
  cards: PaletteCardsState;
  onSelect: (command: CommandPaletteCommand) => void;
  query: string;
}) {
  const t = useTranslations("commandPalette");
  const tLinkTitle = useTranslations("lib.linkTitle");
  if (cards.status === "loading" || cards.status === "idle") {
    return (
      <div
        aria-label={t("cards.searching")}
        className="space-y-1 px-2 py-1"
        role="status"
      >
        {[0, 1, 2].map((row) => (
          <div className="flex h-7 items-center gap-2" key={row}>
            <Skeleton className="size-4 rounded-sm" />
            <Skeleton className="h-3.5 w-2/3" />
          </div>
        ))}
      </div>
    );
  }
  if (cards.status === "error") {
    return (
      <p className="text-muted-foreground px-2 py-1 text-[13px]" role="status">
        {t("cards.searchFailed")}
      </p>
    );
  }
  return (
    <>
      {cards.cards.map((card) => {
        const Icon = cardTypeIcon(card.type);
        const title = paletteCardTitle(card, t, tLinkTitle);
        const host = paletteCardHost(card);
        return (
          <CommandItem
            key={card.id}
            onSelect={() => onSelect({ kind: "card", cardId: card.id })}
            title={title}
            value={`card:${card.id}`}
          >
            <Icon />
            <span className="min-w-0 flex-1 truncate" dir="auto">
              {title}
            </span>
            {host && (
              <span className="text-muted-foreground max-w-[40%] shrink-0 truncate text-xs">
                {host}
              </span>
            )}
          </CommandItem>
        );
      })}
      <CommandItem
        onSelect={() => onSelect({ kind: "search", query })}
        value="search-all"
      >
        <Search />
        <span className="min-w-0 truncate" dir="auto">
          {t("cards.searchAll", { query })}
        </span>
      </CommandItem>
    </>
  );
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
  // Only the first page shows; a failure shows in place.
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

  return (
    <CommandDialog
      className="top-[20vh] w-[calc(100%-1rem)] max-w-[520px] translate-y-0 rounded-xl duration-150 sm:max-w-[520px]"
      description={t("description")}
      finalFocus={finalFocus}
      onOpenChange={onOpenChange}
      open={open}
      title={t("title")}
    >
      <Command onValueChange={setQuery} value={query}>
        <CommandInput
          aria-label={t("inputLabel")}
          placeholder={t("placeholder")}
        />
        <CommandList
          aria-label={t("resultsLabel")}
          className="max-h-[min(50vh,360px)] pb-1"
        >
          <CommandPaletteResults
            cards={cards}
            folders={folders}
            onSelect={onSelect}
            pathname={pathname}
            query={query}
            settingsSections={settingsSections}
          />
        </CommandList>
      </Command>
    </CommandDialog>
  );
}

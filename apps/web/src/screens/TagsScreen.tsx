import { useIntlLocale, useTranslations } from "@teak/i18n/react";
import { tagKey } from "@teak/shared/tags";
import { Effect } from "effect";
import { memo, type ReactNode, useMemo, useRef, useState } from "react";
import {
  ArrowDownAZ,
  ArrowDownWideNarrow,
  Combine,
  Ellipsis,
  Hash,
  Pencil,
  Search,
  Trash,
} from "vadivam-react";
import { AppLink } from "@/components/AppLink";
import { PageHeader, PageTitle } from "@/components/app-shell/PageHeader";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { v1Mutation } from "@/lib/appQueries";
import { useMutation, useQuery } from "@/lib/appStore";
import { LIBRARY_SEARCH_ATTRIBUTE } from "@/lib/keyboardShortcuts";
import { tagQueries } from "@/lib/queries/tags";
import { after, useScoped } from "@/lib/scoped";
import { cn } from "@/lib/utils";
import { searchFieldClassName } from "../components/search/SearchBar";
import {
  TagManagerDialog,
  type TagManagerMode,
} from "../components/tags/TagManagerDialog";
import { useTagOperations } from "../hooks/useTagOperations";
import { LIBRARY_VIEW_PATHS } from "../lib/libraryViews";
import { librarySearchHref } from "../lib/searchUrlState";
import {
  applyTagOperationToSummary,
  type TagSummaryItem,
  tagDisplayName,
} from "../lib/tags";

export type TagSort = "count" | "name";

const TAG_PAGE_SIZE = 150;
const SUMMARY_RETRY_MS = 5000;
// A request that never brings a summary counts as failed after this long.
const SUMMARY_WAIT_MS = 45_000;
// Requests tried without asking, before saying the tags couldn't load.
const SUMMARY_AUTO_ATTEMPTS = 2;
const SKELETON_WIDTHS = ["42%", "28%", "56%", "34%", "48%", "24%"];
const SORT_LABELS = {
  count: "sortMostUsed",
  name: "sortName",
} as const satisfies Record<TagSort, string>;

const libraryTagHref = (tag: string) =>
  librarySearchHref(LIBRARY_VIEW_PATHS.all, { tag });

export interface TagsScreenProps {
  headerLeading?: ReactNode;
  /** The Find a tag text to start with, such as the URL's `q`. */
  initialQuery?: string;
  /** Called as the Find a tag text changes, so the page can keep it. */
  onQueryChange?: (query: string) => void;
  tagHref?: (name: string) => string;
}

interface TagRowProps {
  href: string;
  isMenuOpen: boolean;
  item: TagSummaryItem;
  onAction: (mode: TagManagerMode, item: TagSummaryItem) => void;
  onMenuOpenChange: (name: string | null) => void;
}

const TagRow = memo(function TagRow({
  href,
  isMenuOpen,
  item,
  onAction,
  onMenuOpenChange,
}: TagRowProps) {
  const t = useTranslations("screens.tags");
  const intlLocale = useIntlLocale();
  // The menu mounts only while open, so closing it swaps in a new button and
  // focus has nowhere to go back to. Refocus that button unless an item was
  // picked: an item opens its own dialog, which takes focus.
  const triggerRef = useRef<HTMLButtonElement>(null);
  const refocusTriggerRef = useRef(false);
  useScoped(
    () =>
      Effect.sync(() => {
        if (!isMenuOpen && refocusTriggerRef.current) {
          refocusTriggerRef.current = false;
          triggerRef.current?.focus();
        }
      }),
    [isMenuOpen]
  );
  const trigger = (
    <Button
      aria-label={t("moreFor", { tag: tagDisplayName(item) })}
      className={cn(
        "text-muted-foreground hover:text-foreground mr-2 size-8 shrink-0 transition-opacity",
        // Touch screens can't hover, so the button stays for them.
        !isMenuOpen &&
          "md:group-focus-within/row:opacity-100 md:group-hover/row:opacity-100 md:focus-visible:opacity-100 md:pointer-fine:opacity-0"
      )}
      onClick={isMenuOpen ? undefined : () => onMenuOpenChange(item.name)}
      ref={triggerRef}
      size="icon"
      type="button"
      variant="ghost"
    >
      <Ellipsis className="size-4" />
    </Button>
  );
  return (
    <li
      className={cn(
        "group/row bg-card hover:bg-muted/40 flex items-center rounded-xl border transition-colors",
        isMenuOpen && "bg-muted/40"
      )}
    >
      <AppLink
        aria-label={t("rowLabel", {
          tag: tagDisplayName(item),
          count: item.count,
        })}
        className="focus-visible:ring-ring flex min-w-0 flex-1 items-center gap-3 py-3 pl-4 outline-none focus-visible:ring-2 focus-visible:ring-inset"
        href={href}
      >
        <Hash
          aria-hidden="true"
          className="text-muted-foreground size-4 shrink-0 opacity-60"
        />
        <span className="truncate text-sm font-medium" dir="auto">
          {tagDisplayName(item)}
        </span>{" "}
        <span className="text-muted-foreground ml-auto shrink-0 pl-3 text-sm tabular-nums">
          {item.count.toLocaleString(intlLocale)}
        </span>
      </AppLink>
      {isMenuOpen ? (
        <DropdownMenu
          onOpenChange={(open, details) => {
            if (!open && details.reason !== "item-press") {
              refocusTriggerRef.current = true;
            }
            onMenuOpenChange(open ? item.name : null);
          }}
          open
        >
          <DropdownMenuTrigger render={trigger} />
          <DropdownMenuContent align="end" className="w-44" finalFocus={false}>
            <DropdownMenuItem onClick={() => onAction("rename", item)}>
              <Pencil />
              {t("rename")}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => onAction("merge", item)}>
              <Combine />
              {t("mergeInto")}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onClick={() => onAction("delete", item)}
              variant="destructive"
            >
              <Trash />
              {t("delete")}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : (
        trigger
      )}
    </li>
  );
});

function TagSortMenu({
  onSortChange,
  sort,
}: {
  onSortChange: (sort: TagSort) => void;
  sort: TagSort;
}) {
  const t = useTranslations("screens.tags");
  const Icon = sort === "name" ? ArrowDownAZ : ArrowDownWideNarrow;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            aria-label={t("sortLabel", { sort: t(SORT_LABELS[sort]) })}
            className="text-muted-foreground hover:text-foreground h-9 shrink-0 gap-1.5 px-2.5 font-normal max-lg:w-9 max-lg:px-0"
            type="button"
            variant="ghost"
          >
            <Icon
              className={cn(
                "size-4 transition-colors duration-150",
                sort === "name" && "text-primary"
              )}
            />
            <span aria-hidden="true" className="max-lg:hidden">
              {t("sortLabel", { sort: t(SORT_LABELS[sort]) })}
            </span>
          </Button>
        }
      />
      <DropdownMenuContent align="end" className="w-44">
        <DropdownMenuLabel className="text-muted-foreground text-xs font-normal">
          {t("sortBy")}
        </DropdownMenuLabel>
        <DropdownMenuRadioGroup
          onValueChange={(value) => onSortChange(value as TagSort)}
          value={sort}
        >
          <DropdownMenuRadioItem value="count">
            {t(SORT_LABELS.count)}
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="name">
            {t(SORT_LABELS.name)}
          </DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function TagsScreen({
  headerLeading,
  initialQuery = "",
  onQueryChange,
  tagHref = libraryTagHref,
}: TagsScreenProps) {
  const t = useTranslations("screens.tags");
  const tc = useTranslations("common");
  const tCards = useTranslations("screens.cards");
  const intlLocale = useIntlLocale();
  const summary = useQuery(tagQueries.summary({})).data;
  const requestSummary = useMutation(
    v1Mutation("requestTagSummary")
  ).mutateAsync;
  const { latest, start } = useTagOperations();
  const [query, setQuery] = useState(initialQuery);
  const findRef = useRef<HTMLInputElement>(null);
  const [sort, setSort] = useState<TagSort>("count");
  const [limit, setLimit] = useState(TAG_PAGE_SIZE);
  // The URL's `q` values this box wrote that the page hasn't passed back yet.
  // Those echo typing; any other `q`, such as the sidebar's plain Tags link or
  // Back, replaces the box's text.
  const pendingQueries = useRef<string[]>([]);
  const changeQuery = (next: string) => {
    setQuery(next);
    setLimit(TAG_PAGE_SIZE);
    if (onQueryChange) {
      pendingQueries.current.push(next.trim() ? next : "");
      onQueryChange(next);
    }
  };
  useScoped(
    () =>
      Effect.sync(() => {
        const echoed = pendingQueries.current.indexOf(initialQuery);
        if (echoed === -1) {
          setQuery(initialQuery);
          setLimit(TAG_PAGE_SIZE);
        } else {
          pendingQueries.current.splice(0, echoed + 1);
        }
      }),
    [initialQuery]
  );
  const [menuTag, setMenuTag] = useState<string | null>(null);
  const [dialog, setDialog] = useState<{
    mode: TagManagerMode;
    tag: TagSummaryItem;
    target?: string;
  } | null>(null);

  const [request, setRequest] = useState<"idle" | "pending" | "failed">("idle");
  const [attempts, setAttempts] = useState(0);
  useScoped(
    () =>
      summary !== null || request !== "idle"
        ? Effect.void
        : Effect.sync(() => {
            setRequest("pending");
            setAttempts((count) => count + 1);
          }).pipe(
            Effect.andThen(
              // The request outlives this step: "pending" ends it at once.
              Effect.tryPromise(() => requestSummary({})).pipe(
                Effect.catch(() => Effect.sync(() => setRequest("failed"))),
                Effect.forkDetach
              )
            )
          ),
    [request, requestSummary, summary]
  );
  useScoped(
    () =>
      summary !== null || request !== "pending"
        ? Effect.void
        : after(SUMMARY_WAIT_MS, () => setRequest("failed")),
    [request, summary]
  );
  useScoped(
    () =>
      request !== "failed" || attempts >= SUMMARY_AUTO_ATTEMPTS
        ? Effect.void
        : after(SUMMARY_RETRY_MS, () => setRequest("idle")),
    [attempts, request]
  );
  // The summary can still arrive later, which replaces this.
  const summaryFailed =
    summary === null &&
    request === "failed" &&
    attempts >= SUMMARY_AUTO_ATTEMPTS;

  const items = useMemo(
    () =>
      summary ? applyTagOperationToSummary(summary.items, latest) : undefined,
    [latest, summary]
  );
  const sorted = useMemo(
    () =>
      items && sort === "name"
        ? [...items].sort((left, right) => left.name.localeCompare(right.name))
        : items,
    [items, sort]
  );
  const needle = tagKey(query);
  const matches = useMemo(
    () =>
      needle && sorted
        ? sorted.filter((item) => item.name.includes(needle))
        : sorted,
    [needle, sorted]
  );

  const visible = matches?.slice(0, limit) ?? [];
  const remaining = matches ? matches.length - visible.length : 0;

  const openAction = (mode: TagManagerMode, tag: TagSummaryItem) => {
    setMenuTag(null);
    setDialog({ mode, tag });
  };

  let count: ReactNode;
  if (items && matches && (needle || items.length > 0)) {
    let figure = items.length.toLocaleString(intlLocale);
    if (needle) {
      figure = t("matchCount", {
        matches: matches.length,
        total: items.length,
      });
    } else if (summary && !summary.isComplete) {
      figure = t("topCount", { total: items.length });
    }
    count = (
      <>
        {figure}
        <span className="sr-only">{t("tagsSuffix")}</span>
      </>
    );
  }

  return (
    <div className="w-full pb-16">
      <PageHeader
        actions={
          <TagSortMenu
            onSortChange={(next) => {
              setSort(next);
              setLimit(TAG_PAGE_SIZE);
            }}
            sort={sort}
          />
        }
        leading={headerLeading}
        title={<PageTitle count={count}>{t("title")}</PageTitle>}
      >
        <form
          aria-label={t("findTag")}
          className="max-w-44 min-w-0 flex-1 sm:max-w-none"
          onSubmit={(event) => event.preventDefault()}
        >
          <div className={searchFieldClassName}>
            <Search
              aria-hidden="true"
              className="text-muted-foreground group-focus-within/search:text-foreground size-4 shrink-0"
            />
            <Input
              aria-keyshortcuts="/"
              aria-label={t("findTag")}
              autoCapitalize="off"
              autoCorrect="off"
              className="h-full min-w-0 flex-1 rounded-none border-0 bg-transparent px-0.5 text-sm shadow-none focus-visible:ring-0 focus-visible:outline-none dark:bg-transparent [&::-webkit-search-cancel-button]:hidden"
              {...{ [LIBRARY_SEARCH_ATTRIBUTE]: "" }}
              onChange={(event) => changeQuery(event.target.value)}
              placeholder={t("findTag")}
              ref={findRef}
              type="search"
              value={query}
            />
          </div>
        </form>
      </PageHeader>

      <div>
        {summaryFailed ? (
          <div
            className="bg-card flex flex-col items-center gap-4 rounded-xl border px-6 py-12 text-center"
            role="alert"
          >
            <p className="text-muted-foreground text-sm">{t("loadFailed")}</p>
            <Button
              onClick={() => setRequest("idle")}
              type="button"
              variant="outline"
            >
              {tc("tryAgain")}
            </Button>
          </div>
        ) : null}

        {matches === undefined && !summaryFailed && (
          <ul
            aria-label={t("loading")}
            className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3"
          >
            {SKELETON_WIDTHS.map((width) => (
              <li
                className="bg-card flex items-center gap-3 rounded-xl border px-4 py-3.5"
                key={width}
              >
                <Skeleton className="size-4 rounded" />
                <Skeleton className="h-4" style={{ width }} />
                <Skeleton className="ml-auto h-4 w-8" />
              </li>
            ))}
          </ul>
        )}

        {items?.length === 0 && (
          <div className="bg-card flex flex-col items-center rounded-xl border px-6 py-16 text-center">
            <div className="bg-muted mb-4 flex size-10 items-center justify-center rounded-full">
              <Hash className="text-muted-foreground size-5" />
            </div>
            <p className="font-medium">{t("noTags")}</p>
            <p className="text-muted-foreground mt-1 max-w-xs text-sm">
              {t("noTagsDescription")}
            </p>
          </div>
        )}

        {items && items.length > 0 && matches?.length === 0 && (
          <div className="bg-card flex flex-col items-center gap-4 rounded-xl border px-6 py-12 text-center">
            <p className="text-muted-foreground text-sm">
              {t("noMatches", { query: query.trim() })}
            </p>
            <Button
              onClick={() => {
                changeQuery("");
                findRef.current?.focus();
              }}
              type="button"
              variant="outline"
            >
              {tCards("clearSearch")}
            </Button>
          </div>
        )}

        {visible.length > 0 && (
          <ul
            aria-label={t("list")}
            className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3"
          >
            {visible.map((item) => (
              <TagRow
                href={tagHref(item.name)}
                isMenuOpen={menuTag === item.name}
                item={item}
                key={item.name}
                onAction={openAction}
                onMenuOpenChange={setMenuTag}
              />
            ))}
          </ul>
        )}

        {remaining > 0 && (
          <div className="mt-4 flex justify-center">
            <Button
              className="text-muted-foreground"
              onClick={() => setLimit((value) => value + TAG_PAGE_SIZE)}
              size="sm"
              type="button"
              variant="ghost"
            >
              {t("showMore", { count: Math.min(remaining, TAG_PAGE_SIZE) })}
            </Button>
          </div>
        )}
      </div>

      <TagManagerDialog
        initialTarget={dialog?.target}
        mode={dialog?.mode ?? null}
        onModeChange={(mode, target) =>
          setDialog((current) =>
            current ? { ...current, mode, target } : current
          )
        }
        onOpenChange={(open) => {
          if (!open) {
            setDialog(null);
          }
        }}
        onStart={start}
        open={dialog !== null}
        tag={dialog?.tag ?? null}
        tags={items ?? []}
      />
    </div>
  );
}

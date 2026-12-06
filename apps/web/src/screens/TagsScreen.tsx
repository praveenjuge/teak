import { useMutation, useQuery } from "@tanstack/react-query";
import { useIntlLocale, useTranslations } from "@teak/i18n/react";
import { api } from "@teak/shared/appApi";
import { tagKey } from "@teak/shared/tags";
import {
  memo,
  type ReactNode,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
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
import { appMutation } from "@/lib/appQueries";
import { LIBRARY_SEARCH_ATTRIBUTE } from "@/lib/keyboardShortcuts";
import { tagQueries } from "@/lib/queries/tags";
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
  useEffect(() => {
    if (!isMenuOpen && refocusTriggerRef.current) {
      refocusTriggerRef.current = false;
      triggerRef.current?.focus();
    }
  }, [isMenuOpen]);
  const trigger = (
    <Button
      aria-label={t("moreFor", { tag: tagDisplayName(item) })}
      className={cn(
        "mr-2 size-8 shrink-0 text-muted-foreground transition-opacity hover:text-foreground",
        // Touch screens can't hover, so the button stays for them.
        !isMenuOpen &&
          "md:pointer-fine:opacity-0 md:group-hover/row:opacity-100 md:group-focus-within/row:opacity-100 md:focus-visible:opacity-100"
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
        "group/row flex items-center rounded-xl border bg-card transition-colors hover:bg-muted/40",
        isMenuOpen && "bg-muted/40"
      )}
    >
      <AppLink
        aria-label={t("rowLabel", {
          tag: tagDisplayName(item),
          count: item.count,
        })}
        className="flex min-w-0 flex-1 items-center gap-3 py-3 pl-4 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        href={href}
      >
        <Hash
          aria-hidden="true"
          className="size-4 shrink-0 text-muted-foreground opacity-60"
        />
        <span className="truncate font-medium text-sm" dir="auto">
          {tagDisplayName(item)}
        </span>{" "}
        <span className="ml-auto shrink-0 pl-3 text-muted-foreground text-sm tabular-nums">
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
            className="h-9 shrink-0 gap-1.5 px-2.5 font-normal text-muted-foreground hover:text-foreground max-lg:w-9 max-lg:px-0"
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
        <DropdownMenuLabel className="font-normal text-muted-foreground text-xs">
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
    appMutation(api.tags.requestTagSummary)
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
  useEffect(() => {
    const echoed = pendingQueries.current.indexOf(initialQuery);
    if (echoed === -1) {
      setQuery(initialQuery);
      setLimit(TAG_PAGE_SIZE);
    } else {
      pendingQueries.current.splice(0, echoed + 1);
    }
  }, [initialQuery]);
  const [menuTag, setMenuTag] = useState<string | null>(null);
  const [dialog, setDialog] = useState<{
    mode: TagManagerMode;
    tag: TagSummaryItem;
    target?: string;
  } | null>(null);

  const [request, setRequest] = useState<"idle" | "pending" | "failed">("idle");
  const [attempts, setAttempts] = useState(0);
  useEffect(() => {
    if (summary !== null || request !== "idle") {
      return;
    }
    setRequest("pending");
    setAttempts((count) => count + 1);
    requestSummary({}).catch(() => setRequest("failed"));
  }, [request, requestSummary, summary]);
  useEffect(() => {
    if (summary !== null || request !== "pending") {
      return;
    }
    const stalled = setTimeout(() => setRequest("failed"), SUMMARY_WAIT_MS);
    return () => clearTimeout(stalled);
  }, [request, summary]);
  useEffect(() => {
    if (request !== "failed" || attempts >= SUMMARY_AUTO_ATTEMPTS) {
      return;
    }
    const retry = setTimeout(() => setRequest("idle"), SUMMARY_RETRY_MS);
    return () => clearTimeout(retry);
  }, [attempts, request]);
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
          className="min-w-0 max-w-44 flex-1 sm:max-w-none"
          onSubmit={(event) => event.preventDefault()}
        >
          <div className={searchFieldClassName}>
            <Search
              aria-hidden="true"
              className="size-4 shrink-0 text-muted-foreground group-focus-within/search:text-foreground"
            />
            <Input
              aria-keyshortcuts="/"
              aria-label={t("findTag")}
              autoCapitalize="off"
              autoCorrect="off"
              className="h-full min-w-0 flex-1 rounded-none border-0 bg-transparent px-0.5 text-sm shadow-none focus-visible:outline-none focus-visible:ring-0 dark:bg-transparent [&::-webkit-search-cancel-button]:hidden"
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
            className="flex flex-col items-center gap-4 rounded-xl border bg-card px-6 py-12 text-center"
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
                className="flex items-center gap-3 rounded-xl border bg-card px-4 py-3.5"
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
          <div className="flex flex-col items-center rounded-xl border bg-card px-6 py-16 text-center">
            <div className="mb-4 flex size-10 items-center justify-center rounded-full bg-muted">
              <Hash className="size-5 text-muted-foreground" />
            </div>
            <p className="font-medium">{t("noTags")}</p>
            <p className="mt-1 max-w-xs text-muted-foreground text-sm">
              {t("noTagsDescription")}
            </p>
          </div>
        )}

        {items && items.length > 0 && matches?.length === 0 && (
          <div className="flex flex-col items-center gap-4 rounded-xl border bg-card px-6 py-12 text-center">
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

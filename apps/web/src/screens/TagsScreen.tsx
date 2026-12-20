import { useRouter } from "@tanstack/react-router";
import { useIntlLocale, useTranslations } from "@teak/i18n/react";
import { tagKey } from "@teak/shared/tags";
import { Effect } from "effect";
import { type ReactNode, useId, useMemo, useRef, useState } from "react";
import { PageHeader, PageTitle } from "@/components/app-shell/PageHeader";
import { EffectView } from "@/components/ui/EffectView";
import { v1Mutation } from "@/lib/appQueries";
import { useMutation, useQuery } from "@/lib/appStore";
import { tagQueries } from "@/lib/queries/tags";
import { after, useScoped } from "@/lib/scoped";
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
import { FindTags, SortTags, TagList, type TagSort } from "./TagsView";

export type { TagSort } from "./TagsView";

const TAG_PAGE_SIZE = 150;
const SUMMARY_RETRY_MS = 5000;
// A request that never brings a summary counts as failed after this long.
const SUMMARY_WAIT_MS = 45_000;
const SUMMARY_AUTO_ATTEMPTS = 2;
const SORT_LABELS = {
  count: "sortMostUsed",
  name: "sortName",
} as const satisfies Record<TagSort, string>;

const libraryTagHref = (tag: string) =>
  librarySearchHref(LIBRARY_VIEW_PATHS.all, { tag });

export interface TagsScreenProps {
  headerLeading?: ReactNode;
  initialQuery?: string;
  onQueryChange?: (query: string) => void;
  tagHref?: (name: string) => string;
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
  const requestSummary = useMutation(v1Mutation("requestTagSummary")).run;
  const { latest, start } = useTagOperations();
  const [query, setQuery] = useState(initialQuery);
  const findId = useId();
  const router = useRouter();
  const [sort, setSort] = useState<TagSort>("count");
  const [limit, setLimit] = useState(TAG_PAGE_SIZE);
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
              requestSummary({}).pipe(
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

  const rows = visible.map((item) => {
    const display = tagDisplayName(item);
    const link = { to: "." as const, href: tagHref(item.name) };
    return {
      name: item.name,
      display,
      label: t("rowLabel", { tag: display, count: item.count }),
      more: t("moreFor", { tag: display }),
      count: item.count.toLocaleString(intlLocale),
      href: router.buildLocation(link).publicHref,
      id: `${findId}-tag-${encodeURIComponent(item.name)}`,
    };
  });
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
          <EffectView
            component={SortTags}
            onEmit={({ value }) => {
              setSort(value);
              setLimit(TAG_PAGE_SIZE);
            }}
            props={{
              sort,
              label: t("sortLabel", { sort: t(SORT_LABELS[sort]) }),
              by: t("sortBy"),
              name: t(SORT_LABELS.name),
              count: t(SORT_LABELS.count),
            }}
          />
        }
        leading={headerLeading}
        title={<PageTitle count={count}>{t("title")}</PageTitle>}
      >
        <EffectView
          component={FindTags}
          onEmit={({ value }) => changeQuery(value)}
          props={{ id: findId, label: t("findTag"), query }}
        />
      </PageHeader>
      <EffectView
        component={TagList}
        onEmit={(event) => {
          switch (event._tag) {
            case "Navigate":
              router.navigate({ href: event.href });
              break;
            case "Preload":
              router.preloadRoute({ to: ".", href: event.href });
              break;
            case "Retry":
              setRequest("idle");
              break;
            case "Clear":
              changeQuery("");
              document.getElementById(findId)?.focus();
              break;
            case "More":
              setLimit((value) => value + TAG_PAGE_SIZE);
              break;
            case "Manage": {
              const tag = visible.find((item) => item.name === event.name);
              if (tag) {
                setDialog({ mode: event.mode, tag });
              }
              break;
            }
            default:
              break;
          }
        }}
        props={{
          rows,
          failed: summaryFailed,
          loading: matches === undefined && !summaryFailed,
          empty: items?.length === 0,
          loadFailed: t("loadFailed"),
          retry: tc("tryAgain"),
          loadingLabel: t("loading"),
          noTags: t("noTags"),
          noTagsDescription: t("noTagsDescription"),
          noMatches: t("noMatches", { query: query.trim() }),
          clear: tCards("clearSearch"),
          list: t("list"),
          more:
            remaining > 0
              ? t("showMore", { count: Math.min(remaining, TAG_PAGE_SIZE) })
              : null,
          rename: t("rename"),
          merge: t("mergeInto"),
          delete: t("delete"),
        }}
      />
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

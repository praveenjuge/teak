import { useTranslations } from "@teak/i18n/react";
import type { TagOperationKind } from "@teak/shared/tags";
import { Effect } from "effect";
import { useCallback, useMemo, useRef, useState } from "react";
import { toast } from "@/components/ui/toast";
import { v1Mutation } from "@/lib/appQueries";
import { skipToken, useMutation, useQuery } from "@/lib/appStore";
import { tagQueries } from "@/lib/queries/tags";
import { attempt, useScoped } from "@/lib/scoped";
import { appErrorData } from "../lib/serverErrors";
import {
  isTagOperationStalled,
  TAG_OPERATION_OVERLAY_MS,
  type TagOperationView,
  tagOperationDescription,
  tagOperationTitle,
} from "../lib/tags";
import { useNow } from "./useNow";
import { useServerErrors } from "./useServerErrors";

export interface StartTagOperationInput {
  from: string;
  kind: TagOperationKind;
  to?: string;
}

export interface UseTagOperationsResult {
  latest: TagOperationView | null | undefined;
  operation: TagOperationView | null | undefined;
  start: (input: StartTagOperationInput) => Promise<TagOperationView>;
}

const toastId = (operationId: string) => `tag-operation-${operationId}`;

const renameTag = v1Mutation("renameTag");
const mergeTags = v1Mutation("mergeTags");
const deleteTag = v1Mutation("deleteTag");

const asStalled = <T extends TagOperationView | null | undefined>(
  operation: T,
  now: number
): T =>
  operation && isTagOperationStalled(operation, now)
    ? { ...operation, status: "failed" as const }
    : operation;

export function useTagOperations(): UseTagOperationsResult {
  const t = useTranslations("hooks.tagOperations");
  const tl = useTranslations("lib.tags");
  const tc = useTranslations("common");
  const errors = useServerErrors();
  const rename = useMutation(renameTag).mutateAsync;
  const merge = useMutation(mergeTags).mutateAsync;
  const remove = useMutation(deleteTag).mutateAsync;
  const latest: TagOperationView | null | undefined = useQuery(
    tagQueries.latestOperation()
  ).data;
  const [followedId, setFollowedId] = useState<string | null>(null);
  const runningId = latest?.status === "running" ? latest.id : undefined;
  useScoped(
    () =>
      Effect.sync(() => {
        if (runningId) {
          setFollowedId(runningId);
        }
      }),
    [runningId]
  );
  const operation: TagOperationView | null | undefined = useQuery(
    tagQueries.operation(followedId ? { operationId: followedId } : skipToken)
  ).data;
  const settledRef = useRef(new Set<string>());

  const start = useCallback(
    async ({ from, kind, to = "" }: StartTagOperationInput) => {
      const run = {
        rename: () => rename({ body: { from, to } }),
        merge: () => merge({ body: { from, into: to } }),
        delete: () => remove({ body: { tag: from } }),
      }[kind];
      const started = await run();
      setFollowedId(started.id);
      return started;
    },
    [merge, remove, rename]
  );

  const retry = useCallback(
    async (operation: TagOperationView) => {
      const input = {
        kind: operation.kind,
        from: operation.from,
        ...(operation.to === null ? {} : { to: operation.to }),
      };
      try {
        return await start(input);
      } catch (error) {
        if (
          operation.kind === "rename" &&
          appErrorData(error).code === "TAG_EXISTS"
        ) {
          return await start({ ...input, kind: "merge" });
        }
        throw error;
      }
    },
    [start]
  );

  const isRunning =
    operation?.status === "running" || latest?.status === "running";
  const overlayEndsAt =
    latest?.status === "completed" && latest.completedAt !== null
      ? latest.completedAt + TAG_OPERATION_OVERLAY_MS
      : undefined;
  const now = useNow({
    every: isRunning ? 15_000 : undefined,
    until: [overlayEndsAt],
  });
  const shown = useMemo(() => asStalled(operation, now), [now, operation]);
  const shownLatest = useMemo(
    () =>
      overlayEndsAt !== undefined && now > overlayEndsAt
        ? null
        : asStalled(latest, now),
    [latest, now, overlayEndsAt]
  );

  useScoped(
    () =>
      Effect.sync(() => {
        if (!shown || settledRef.current.has(shown.id)) {
          return;
        }
        const operation = shown;
        const id = toastId(operation.id);
        const title = tagOperationTitle(operation, tl);
        const description = tagOperationDescription(operation, tl);
        if (operation.status === "running") {
          toast.loading(title, { id, description });
          return;
        }
        settledRef.current.add(operation.id);
        if (operation.status === "completed") {
          toast.success(title, { id, description });
          return;
        }
        toast.error(title, {
          id,
          description,
          duration: 10_000,
          action: {
            label: tc("retry"),
            onClick: () => {
              Effect.runFork(
                attempt(() => retry(operation)).pipe(
                  Effect.catch(({ cause: error }) =>
                    Effect.sync(() =>
                      toast.error(errors.message(error, t("startFailed")))
                    )
                  )
                )
              );
            },
          },
        });
      }),
    [errors, retry, shown, t, tc, tl]
  );

  return { latest: shownLatest, operation: shown, start };
}

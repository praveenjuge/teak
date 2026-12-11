import { useTranslations } from "@teak/i18n/react";
import { Effect } from "effect";
import { useCallback, useRef, useState } from "react";
import { toast } from "@/components/ui/toast";
import { UNDO_TOAST_DURATION_MS } from "@/constants/toast";
import { skipToken, useQuery } from "@/lib/appStore";
import { clipFolderName } from "@/lib/clipFolderName";
import { folderQueries } from "@/lib/queries/folders";
import { attempt, useScoped } from "@/lib/scoped";
import { useUndoFolderRuleRun } from "./useFolderMutations";
import { useServerErrors } from "./useServerErrors";

interface FollowedRun {
  folderId: string;
  name: string;
  runId: string;
}

const toastId = (runId: string) => `folder-rule-run-${runId}`;

/**
 * Follows a folder rule run once its rules are saved: a toast while it runs,
 * then what it filed and tagged, with Undo. Undo shows its own progress.
 */
export function useFolderRuleRunToast() {
  const t = useTranslations("folders.ruleRun");
  const tc = useTranslations("common");
  const errors = useServerErrors();
  const [followed, setFollowed] = useState<FollowedRun | null>(null);
  const { data: run } = useQuery(
    folderQueries.ruleRun(
      followed
        ? { folderId: followed.folderId, runId: followed.runId }
        : skipToken
    )
  );
  const undoRun = useUndoFolderRuleRun();
  const settled = useRef(new Set<string>());

  const follow = useCallback((next: FollowedRun) => setFollowed(next), []);

  useScoped(
    () =>
      Effect.sync(() => {
        if (!(followed && run) || run.id !== followed.runId) {
          return;
        }
        const id = toastId(run.id);
        // A toast with the same id merges the update into it, so clear the
        // done toast's Undo and duration instead of carrying them over.
        const update = { id, action: undefined, duration: undefined };
        const name = clipFolderName(followed.name);
        if (run.status === "running") {
          toast.loading(t("running", { name }), update);
          return;
        }
        if (run.status === "undoing") {
          toast.loading(t("undoing", { name }), update);
          return;
        }
        const key = `${run.id}:${run.status}`;
        if (settled.current.has(key)) {
          return;
        }
        settled.current.add(key);
        if (run.status === "undone") {
          toast.success(t("undone", { name }), update);
          return;
        }
        if (run.status === "superseded") {
          toast.dismiss(id);
          return;
        }
        if (run.changedCount === 0) {
          toast.success(t("nothing", { name }), update);
          return;
        }
        toast.success(t("done", { count: run.changedCount, name }), {
          id,
          duration: UNDO_TOAST_DURATION_MS,
          action: run.canUndo
            ? {
                label: tc("undo"),
                onClick: (event) => {
                  // A toast closes once its action runs; keep this one, so
                  // the undoing and undone updates below replace it in place.
                  event.preventDefault();
                  Effect.runFork(
                    attempt(() =>
                      undoRun({ folderId: followed.folderId, runId: run.id })
                    ).pipe(
                      Effect.catch(({ cause: error }) =>
                        Effect.sync(() =>
                          toast.error(errors.message(error, t("undoFailed")))
                        )
                      )
                    )
                  );
                },
              }
            : undefined,
        });
      }),
    [errors, followed, run, t, tc, undoRun]
  );

  return follow;
}

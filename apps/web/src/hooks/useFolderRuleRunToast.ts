import { skipToken, useMutation, useQuery } from "@tanstack/react-query";
import { useTranslations } from "@teak/i18n/react";
import { api } from "@teak/shared/appApi";
import type { Id } from "@teak/shared/model";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { UNDO_TOAST_DURATION_MS } from "@/constants/toast";
import { appMutation } from "@/lib/appQueries";
import { clipFolderName } from "@/lib/clipFolderName";
import { folderQueries } from "@/lib/queries/folders";
import { useServerErrors } from "./useServerErrors";

interface FollowedRun {
  folderId: Id<"folders">;
  name: string;
  runId: Id<"folderRuleRuns">;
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
  const undoRun = useMutation(
    appMutation(api.folders.undoFolderRuleRun)
  ).mutateAsync;
  const settled = useRef(new Set<string>());

  const follow = useCallback((next: FollowedRun) => setFollowed(next), []);

  useEffect(() => {
    if (!(followed && run) || run._id !== followed.runId) {
      return;
    }
    const id = toastId(run._id);
    // Sonner merges an update into the toast with the same id, so clear the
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
    const key = `${run._id}:${run.status}`;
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
              // Sonner removes a toast whose action was clicked; keep it, so
              // the undoing and undone updates below replace it in place.
              event.preventDefault();
              undoRun({ folderId: followed.folderId, runId: run._id }).catch(
                (error) => toast.error(errors.message(error, t("undoFailed")))
              );
            },
          }
        : undefined,
    });
  }, [errors, followed, run, t, tc, undoRun]);

  return follow;
}

import type { V1Result } from "@teak/api/operations";
import { Effect, Schema, Stream } from "effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as Subscription from "effect/ui/Subscription";
import { toast } from "@/components/ui/toast";
import { UNDO_TOAST_DURATION_MS } from "@/constants/toast";
import { undoFolderRuleRun } from "@/hooks/useFolderMutations";
import { skipToken } from "./appStore";
import { dataOf } from "./appStore/store";
import { queryAtom, shareQueries, writer } from "./appStore/ui";
import { clipFolderName } from "./clipFolderName";
import { currentTranslations } from "./i18n";
import { folderQueries } from "./queries/folders";
import { fire } from "./scoped";
import { serverErrorMessage } from "./serverErrors";

export const FollowedRun = Schema.Struct({
  folderId: Schema.String,
  name: Schema.String,
  runId: Schema.String,
});

/** A run of a folder's rules; ask for `runKey`, or "" for none. */
export const RuleRuns = shareQueries("FolderRuleRuns", (key: string) => {
  const [folderId = "", runId = ""] = key.split("/");
  return folderQueries.ruleRun(key ? { folderId, runId } : skipToken);
});
export const runKey = (folderId: string, runId: string | null) =>
  runId ? `${folderId}/${runId}` : "";

/** Tells how a run of a folder's rules goes, and offers to undo it. */
export const ruleRunNews = (followed: typeof FollowedRun.Type) =>
  Subscription.make("rule-run-news", followed.runId, (runId) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const registry = yield* AtomRegistry.AtomRegistry;
        const words = yield* currentTranslations;
        const undo = yield* writer(undoFolderRuleRun);
        const { folderId } = followed;
        const id = `folder-rule-run-${runId}`;
        const name = clipFolderName(followed.name);
        // A toast with the same id merges the update into it, so clear the
        // done toast's Undo and duration instead of carrying them over.
        const update = { id, action: undefined, duration: undefined };

        const undone = undo({ params: { folderId, runId } }).pipe(
          Effect.catch((error) =>
            Effect.sync(() =>
              toast.error(
                serverErrorMessage(
                  words().t("errors"),
                  error,
                  words().t("folders.ruleRun")("undoFailed")
                )
              )
            )
          )
        );

        const tell = (run: V1Result<"getFolderRuleRun">) => {
          const t = words().t("folders.ruleRun");
          switch (run.status) {
            case "running":
            case "undoing":
              toast.loading(t(run.status, { name }), update);
              return;
            case "undone":
              toast.success(t("undone", { name }), update);
              return;
            case "superseded":
              toast.dismiss(id);
              return;
            default:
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
                  label: words().t("common")("undo"),
                  onClick: (event) => {
                    event.preventDefault();
                    fire(undone);
                  },
                }
              : undefined,
          });
        };

        return AtomRegistry.toStream(
          registry,
          queryAtom(folderQueries.ruleRun({ folderId, runId }))
        ).pipe(
          Stream.map((result) => dataOf(result)),
          Stream.filter((run) => run !== undefined && run !== null),
          Stream.changesWith((last, next) => last.status === next.status),
          Stream.runForEach((run) => Effect.sync(() => tell(run))),
          Stream.fromEffect,
          Stream.drain
        );
      })
    )
  );

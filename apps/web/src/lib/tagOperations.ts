import { Effect, Schedule, Schema, Stream } from "effect";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as Subscription from "effect/ui/Subscription";
import * as UiAtom from "effect/ui/UiAtom";
import { toast } from "@/components/ui/toast";
import { v1Mutation } from "./appQueries";
import { dataOf } from "./appStore/store";
import { detached, queryAtom, storeTime, writer } from "./appStore/ui";
import { currentTranslations } from "./i18n";
import { tagQueries } from "./queries/tags";
import { after, fire, runInScope } from "./scoped";
import { appErrorData, serverErrorMessage } from "./serverErrors";
import {
  applyTagOperationToSummary,
  isTagOperationStalled,
  TAG_OPERATION_OVERLAY_MS,
  type TagOperationView,
  tagOperationDescription,
  tagOperationTitle,
} from "./tags";

/** A rename, merge or deletion of a tag on every card that has it. */
export const TagChange = Schema.Struct({
  from: Schema.String,
  kind: Schema.Literals(["rename", "merge", "delete"]),
  to: Schema.optional(Schema.String),
});

const RECHECK_MS = 15_000;

const summaryAtom = queryAtom(tagQueries.summary());
const latestAtom = queryAtom(tagQueries.latestOperation());
/** The change this page follows to its end, once it knows of one. */
const followedAtom = Atom.make<string | null>(null);
const operationAtom = Atom.family((operationId: string) =>
  queryAtom(tagQueries.operation({ operationId }))
);

const recheck = (get: Atom.AtomContext, millis: number) => {
  if (typeof window !== "undefined") {
    get.addFinalizer(runInScope(after(millis, () => get.refreshSelf())));
  }
};

// A change that stopped reporting counts as failed, so it offers Retry.
const unstalled = (get: Atom.AtomContext, operation: TagOperationView) => {
  if (operation.status !== "running") {
    return operation;
  }
  recheck(get, RECHECK_MS);
  return isTagOperationStalled(operation, storeTime(get))
    ? { ...operation, status: "failed" as const }
    : operation;
};

/** The last change while it still differs from the summary, else null. */
export const shownLatestAtom = Atom.readable((get) => {
  const latest = dataOf(get(latestAtom));
  if (!latest) {
    return null;
  }
  if (latest.status === "completed" && latest.completedAt !== null) {
    const left = latest.completedAt + TAG_OPERATION_OVERLAY_MS - storeTime(get);
    if (left < 0) {
      return null;
    }
    recheck(get, left + 1);
  }
  return unstalled(get, latest);
});

const followedOperationAtom = Atom.readable((get) => {
  const id = get(followedAtom);
  const operation = id && dataOf(get(operationAtom(id)));
  return operation ? unstalled(get, operation) : null;
});

/** Every tag and its count; null while the server has yet to count them. */
export const TagSummary = UiAtom.share(summaryAtom, { name: "TagSummary" });

/** The tags as they are once the last change is through. */
export const TagItems = UiAtom.share(
  Atom.readable((get) => {
    const summary = dataOf(get(summaryAtom));
    return summary
      ? applyTagOperationToSummary(
          summary.items,
          get(shownLatestAtom),
          storeTime(get)
        )
      : undefined;
  }),
  { name: "TagItems" }
);

/** Asks for a change and follows it, for a Command's layer. */
export const tagChanger = Effect.gen(function* () {
  const registry = yield* AtomRegistry.AtomRegistry;
  const rename = yield* writer(v1Mutation("renameTag"));
  const merge = yield* writer(v1Mutation("mergeTags"));
  const remove = yield* writer(v1Mutation("deleteTag"));
  return ({ from, kind, to = "" }: typeof TagChange.Type) => {
    const run = {
      rename: () => rename({ body: { from, to } }),
      merge: () => merge({ body: { from, into: to } }),
      delete: () => remove({ body: { tag: from } }),
    }[kind];
    return run().pipe(
      Effect.tap((started) =>
        Effect.sync(() => registry.set(followedAtom, started.id))
      ),
      detached
    );
  };
});

// Changes whose end was already told, on any visit to the page.
const told = new Set<string>();

/** Tells how a change goes, from start to end, and offers to retry it. */
export const tagOperationNews = Subscription.make(
  "tag-operation-news",
  Stream.unwrap(
    Effect.gen(function* () {
      const registry = yield* AtomRegistry.AtomRegistry;
      const words = yield* currentTranslations;
      const change = yield* tagChanger;

      const retry = ({ from, kind, to }: TagOperationView) => {
        const input = { from, kind, ...(to === null ? {} : { to }) };
        return change(input).pipe(
          // A rename that got part way already made the new tag.
          Effect.catchIf(
            (error) =>
              kind === "rename" && appErrorData(error).code === "TAG_EXISTS",
            () => change({ ...input, kind: "merge" })
          ),
          Effect.catch((error) =>
            Effect.sync(() =>
              toast.error(
                serverErrorMessage(
                  words().t("errors"),
                  error,
                  words().t("hooks.tagOperations")("startFailed")
                )
              )
            )
          )
        );
      };

      const tell = (operation: TagOperationView) => {
        const t = words().t("lib.tags");
        const title = tagOperationTitle(operation, t);
        const said = {
          id: `tag-operation-${operation.id}`,
          description: tagOperationDescription(operation, t),
        };
        if (operation.status === "running") {
          toast.loading(title, said);
          return;
        }
        told.add(operation.id);
        if (operation.status === "completed") {
          toast.success(title, said);
          return;
        }
        toast.error(title, {
          ...said,
          duration: 10_000,
          action: {
            label: words().t("common")("retry"),
            onClick: () => fire(retry(operation)),
          },
        });
      };

      const follow = AtomRegistry.toStream(registry, latestAtom).pipe(
        Stream.map((latest) => dataOf(latest)),
        Stream.filter((latest) => latest?.status === "running"),
        Stream.map((latest) => latest?.id ?? null),
        Stream.changes,
        Stream.runForEach((id) =>
          Effect.sync(() => registry.set(followedAtom, id))
        )
      );
      const news = AtomRegistry.toStream(registry, followedOperationAtom).pipe(
        Stream.runForEach((operation) =>
          Effect.sync(() => {
            if (operation && !told.has(operation.id)) {
              tell(operation);
            }
          })
        )
      );
      return Stream.drain(
        Stream.fromEffect(
          Effect.all([news, follow], {
            concurrency: "unbounded",
            discard: true,
          })
        )
      );
    })
  )
);

const SUMMARY_RETRY = "5 seconds";
// A request that never brings a summary counts as failed after this long.
const SUMMARY_WAIT = "45 seconds";

/**
 * Asks the server to count the tags when it hasn't yet, up to `attempts`
 * times. Sends `failed` once none of them brought a summary.
 */
export const firstSummary = <M>(attempts: number, failed: M) =>
  Stream.unwrap(
    Effect.gen(function* () {
      const registry = yield* AtomRegistry.AtomRegistry;
      const ask = yield* writer(v1Mutation("requestTagSummary"));
      const summary = AtomRegistry.toStream(registry, summaryAtom).pipe(
        Stream.map((result) => dataOf(result))
      );
      const missing = summary.pipe(
        Stream.filter((value) => value === null),
        Stream.take(1),
        Stream.runDrain
      );
      const arrived = summary.pipe(
        Stream.filter((value) => Boolean(value)),
        Stream.take(1),
        Stream.runDrain
      );
      // An answered request only means the server is counting.
      const gaveUp = ask({}).pipe(
        Effect.andThen(Effect.never),
        Effect.timeout(SUMMARY_WAIT),
        Effect.retry({
          schedule: Schedule.spaced(SUMMARY_RETRY),
          times: attempts - 1,
        }),
        Effect.ignore
      );
      return Stream.fromEffect(
        missing.pipe(
          Effect.andThen(
            Effect.raceFirst(Effect.as(gaveUp, true), Effect.as(arrived, false))
          )
        )
      ).pipe(
        Stream.flatMap((lost) => (lost ? Stream.succeed(failed) : Stream.empty))
      );
    })
  );

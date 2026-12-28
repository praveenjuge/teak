import type { V1Result } from "@teak/api/operations";
import {
  captureEvent,
  resolveSizeBucket,
} from "@teak/shared/telemetry/analytics";
import { captureClientException } from "@teak/shared/telemetry/clientTelemetry";
import { IMPORT_MODES } from "@teak/shared/files/importSources";
import { normalizeErrorClass } from "@teak/shared/telemetry/telemetry";
import { Data, Effect, Fiber, Layer, Ref, Schema, Stream } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as Command from "effect/ui/Command";
import * as UiAtom from "effect/ui/UiAtom";
import { v1Mutation } from "@/lib/appQueries";
import { dataOf } from "@/lib/appStore/store";
import { queryAtom, writer } from "@/lib/appStore/ui";
import { writeClipboardText } from "@/lib/clipboard";
import { downloadFile } from "@/lib/downloadFile";
import { currentTranslations, type Translations } from "@/lib/i18n";
import { dataQueries } from "@/lib/queries/data";
import { serverErrorMessage } from "@/lib/serverErrors";
import { isAbortError } from "@/lib/upload/pipeline";
import { toast } from "../ui/toast";
import { sendImportParts } from "./importUpload";
import "@/lib/settingsEnglish";

export type ImportJob = NonNullable<V1Result<"getLatestImport">["import"]>;

/** The account's last import, null if it has none. */
export const latestImportAtom = queryAtom(dataQueries.latestImport());

/**
 * The file picked for the next import. A `File` can't be written into the
 * page's state, so the component keeps its name and size, and this the file.
 */
const chosenFileAtom = Atom.make<File | null>(null).pipe(Atom.keepAlive);

interface Transfer {
  readonly fiber: Fiber.Fiber<string | null>;
  /** The import it fills, known here before the page has read it. */
  readonly importId: Ref.Ref<string | null>;
  readonly percent: number;
}

/**
 * The upload this browser is sending. It outlives the page: coming back shows
 * its progress, not an interrupted upload.
 */
const transferAtom = Atom.make<Transfer | null>(null).pipe(Atom.keepAlive);

/** How far the running upload is, or null. */
export const UploadPercent = UiAtom.share(
  Atom.readable((get) => get(transferAtom)?.percent ?? null),
  { name: "ImportUploadPercent" }
);

const Finished = Schema.TaggedStruct("Finished", {});
const finished = Finished.make({});

const messageOf = (
  { t }: Translations,
  error: unknown,
  fallback:
    "cancelFailed" | "reportCopyFailed" | "reportDownloadFailed" | "startFailed"
) =>
  serverErrorMessage(
    t("errors"),
    error,
    error instanceof Error ? error.message : t("settings.import")(fallback)
  );

export class KeepFile extends Command.Service<KeepFile>()("settings/KeepFile", {
  args: { file: Schema.NullOr(Schema.instanceOf(File)) },
  success: Finished,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      AtomRegistry.AtomRegistry,
      (registry) =>
        ({ file }) =>
          Effect.sync(() => {
            registry.set(chosenFileAtom, file);
            return finished;
          })
    )
  );
}

const ENDED = new Set<ImportJob["status"]>(["canceled", "completed", "failed"]);

/** Uploads the picked file, then follows its import to the end. */
export class SendFile extends Command.Service<SendFile>()("settings/SendFile", {
  args: {
    mode: Schema.Literals(IMPORT_MODES),
    /** Goes on with the upload that stopped, instead of starting another. */
    resume: Schema.Boolean,
  },
  success: Finished,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const registry = yield* AtomRegistry.AtomRegistry;
      const words = yield* currentTranslations;
      const create = yield* writer(v1Mutation("createImport"));
      const resumeImport = yield* writer(v1Mutation("resumeImport"));
      const recordPart = yield* writer(v1Mutation("recordImportPart"));
      const complete = yield* writer(v1Mutation("completeImport"));

      const progress = (percent: number) =>
        Effect.sync(() => {
          const transfer = registry.get(transferAtom);
          if (transfer) {
            registry.set(transferAtom, { ...transfer, percent });
          }
        });

      const upload = (
        file: File,
        { mode, resume }: { mode: ImportJob["mode"]; resume: boolean },
        importId: Transfer["importId"]
      ) =>
        Effect.gen(function* () {
          captureEvent("import_started");
          const fields = {
            fileName: file.name,
            fileSize: file.size,
            fileLastModified: file.lastModified,
          };
          // A cancel waits for the answer, or the import would stay open.
          const plan = yield* Effect.uninterruptible(
            Effect.tap(
              resume
                ? resumeImport({ body: fields })
                : create({ body: { mode, ...fields } }),
              ({ id }) => Ref.set(importId, id)
            )
          );
          const params = { importId: plan.id };
          yield* sendImportParts(file, plan, progress, (part) =>
            recordPart({ params, body: part })
          );
          yield* complete({ params });
          captureEvent("file_upload_completed", {
            bucket: "import",
            size_bucket: resolveSizeBucket(file.size),
          });
          return plan.id;
        }).pipe(
          Effect.catch((error) =>
            Effect.sync(() => {
              if (!isAbortError(error)) {
                const errorClass = normalizeErrorClass(error);
                captureEvent("file_upload_failed", {
                  bucket: "import",
                  error_class: errorClass,
                  size_bucket: resolveSizeBucket(file.size),
                });
                captureEvent("import_failed", { error_class: errorClass });
                captureClientException(error, {
                  mode,
                  operation: "import.upload",
                });
                toast.error(messageOf(words(), error, "startFailed"));
              }
              return null;
            })
          ),
          Effect.ensuring(Effect.sync(() => registry.set(transferAtom, null)))
        );

      const followToEnd = (importId: string) =>
        AtomRegistry.toStream(registry, latestImportAtom).pipe(
          Stream.map(dataOf),
          Stream.filter((job) => job?.id === importId && ENDED.has(job.status)),
          Stream.take(1),
          Stream.runForEach((job) =>
            Effect.sync(() => {
              if (job?.status === "completed") {
                captureEvent("import_completed");
              } else if (job?.status === "failed") {
                captureEvent("import_failed", {});
              }
            })
          )
        );

      return (args) =>
        Effect.gen(function* () {
          const file = registry.get(chosenFileAtom);
          if (!file || registry.get(transferAtom)) {
            return finished;
          }
          registry.set(chosenFileAtom, null);
          const importId = yield* Ref.make<string | null>(null);
          const fiber = yield* Effect.forkDetach(upload(file, args, importId));
          registry.set(transferAtom, { fiber, importId, percent: 0 });
          const exit = yield* Fiber.await(fiber);
          if (exit._tag === "Success" && exit.value !== null) {
            yield* followToEnd(exit.value);
          }
          return finished;
        });
    })
  );
}

export class CancelImport extends Command.Service<CancelImport>()(
  "settings/CancelImport",
  { args: { importId: Schema.NullOr(Schema.String) }, success: Finished }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const registry = yield* AtomRegistry.AtomRegistry;
      const words = yield* currentTranslations;
      const cancel = yield* writer(v1Mutation("cancelImport"));
      return ({ importId }) =>
        Effect.gen(function* () {
          const transfer = registry.get(transferAtom);
          if (transfer) {
            yield* Fiber.interrupt(transfer.fiber);
          }
          const id = transfer ? yield* Ref.get(transfer.importId) : importId;
          if (id) {
            yield* cancel({ params: { importId: id } });
          }
        }).pipe(
          Effect.catch((error) =>
            Effect.sync(() => {
              toast.error(messageOf(words(), error, "cancelFailed"));
            })
          ),
          Effect.as(finished)
        );
    })
  );
}

class ReportUnreadable extends Data.TaggedError("ReportUnreadable")<{
  readonly message: string;
}> {}

/** Copies or downloads the list of what an import couldn't save. */
export class TakeReport extends Command.Service<TakeReport>()(
  "settings/TakeReport",
  {
    args: {
      importId: Schema.String,
      to: Schema.Literals(["clipboard", "file"]),
    },
    success: Finished,
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const words = yield* currentTranslations;
      const reportUrl = yield* writer(
        v1Mutation("getImportReportUrl", { invalidates: "none" })
      );
      const copy = (url: string) =>
        HttpClient.get(url).pipe(
          Effect.filterOrFail(
            ({ status }) => status >= 200 && status < 300,
            () =>
              new ReportUnreadable({
                message: words().t("settings.import")("reportLoadFailed"),
              })
          ),
          Effect.flatMap((response) => response.text),
          Effect.provide(FetchHttpClient.layer),
          // A plain GET to the files host: no `traceparent` to preflight.
          Effect.provideService(HttpClient.TracerPropagationEnabled, false),
          Effect.flatMap(writeClipboardText),
          Effect.tap(() =>
            Effect.sync(() => {
              toast.success(words().t("settings.import")("reportCopied"));
            })
          )
        );
      return ({ importId, to }) =>
        reportUrl({ params: { importId } }).pipe(
          Effect.flatMap(({ url }) =>
            to === "clipboard"
              ? copy(url)
              : Effect.sync(() => downloadFile(url, "teak-import-report.txt"))
          ),
          Effect.catch((error) =>
            Effect.sync(() => {
              toast.error(
                messageOf(
                  words(),
                  error,
                  to === "clipboard"
                    ? "reportCopyFailed"
                    : "reportDownloadFailed"
                )
              );
            })
          ),
          Effect.as(finished)
        );
    })
  );
}

export const importCommands = Layer.mergeAll(
  KeepFile.layer,
  SendFile.layer,
  CancelImport.layer,
  TakeReport.layer
);

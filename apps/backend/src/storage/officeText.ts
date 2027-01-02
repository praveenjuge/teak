import { cutText } from "@teak/shared/text/cutText";
import { FILES_EXTRACTED_TEXT_MAX_CHARACTERS } from "@teak/shared/files/limits";
import { Effect } from "effect";
import type { WorkersAiBinding } from "../ai/aiGateway";
import {
  aiCapacityFailure,
  isCapacityError,
  isProviderFailure,
} from "../ai/workersAi";
import { tryCall } from "../boundary/call";
import { OpFailure } from "../ops/opFailure";
import { FilesBucket, R2ReadFailed } from "../services";

/** The formats Workers AI turns into text, each with a name that says which. */
const OFFICE_FILE_NAMES: Readonly<Record<string, string>> = {
  excel: "file.xlsx",
  "excel-legacy": "file.xls",
  numbers: "file.numbers",
  powerpoint: "file.pptx",
  word: "file.docx",
};

export interface OfficeTextEnv {
  AI?: WorkersAiBinding;
  BUCKET: R2Bucket;
}

/** Drops the names the conversion makes up for slides and empty cells. */
export const cleanOfficeText = (text: string): string =>
  text
    .replace(/^Slide number: \d+$/gmu, "")
    .split("\n")
    .map((line) =>
      line
        .split("\t")
        .map((cell) => (/^_*EMPTY[_\d]*$/u.test(cell) ? "" : cell))
        .join("\t")
        .trimEnd()
    )
    .join("\n")
    .replace(/\n{3,}/gu, "\n\n")
    .trim();

/**
 * The text of a Word, PowerPoint, Excel or Numbers file, converted by Workers
 * AI (`toMarkdown`, free for these formats and no model runs). A file it can't
 * read has no text; Workers AI being busy or broken fails, so the caller's
 * step tries again.
 */
export const officeText = Effect.fn("officeText")(function* (
  env: OfficeTextEnv,
  key: string,
  formatId: string,
  maxBytes: number
): Effect.fn.Return<string, OpFailure | R2ReadFailed> {
  const name = OFFICE_FILE_NAMES[formatId];
  const { AI: ai } = env;
  if (!(name && ai?.toMarkdown)) {
    return "";
  }
  const object = yield* FilesBucket.use((files) => files.get(key)).pipe(
    Effect.provide(FilesBucket.layer(env.BUCKET))
  );
  if (!object) {
    return yield* new OpFailure("source_not_found");
  }
  if (object.size > maxBytes) {
    yield* Effect.promise(() => object.body.cancel().catch(() => undefined));
    return "";
  }
  const bytes = yield* Effect.tryPromise({
    try: () => object.arrayBuffer(),
    catch: (cause) => new R2ReadFailed({ cause, key }),
  });
  // Workers AI refuses a file without a type, and reads the format from the name.
  const blob = new Blob([bytes], { type: "application/octet-stream" });
  const converted = yield* tryCall({
    try: () =>
      ai.toMarkdown?.(
        { blob, name },
        { conversionOptions: { output: { format: "text" } } }
      ),
    catch: (cause) => ({ cause }),
  }).pipe(
    Effect.catch(({ cause }) =>
      isCapacityError(cause) || isProviderFailure(cause)
        ? Effect.fail(aiCapacityFailure())
        : Effect.logWarning("Office file not converted", cause).pipe(
            Effect.as(undefined)
          )
    )
  );
  if (converted?.format === "error") {
    yield* Effect.logWarning("Office file not converted", converted.error);
  }
  return converted?.format === "text"
    ? cutText(
        cleanOfficeText(converted.data),
        FILES_EXTRACTED_TEXT_MAX_CHARACTERS
      )
    : "";
});

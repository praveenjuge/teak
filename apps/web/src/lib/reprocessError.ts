import type { TeakTranslator } from "@teak/shared/i18n";
import {
  appErrorData,
  type ErrorsTranslator,
  translateServerMessage,
} from "./serverErrors";

export type ReprocessTranslator = TeakTranslator<"lib.reprocess">;

const USER_FACING_CODES = new Set(["CONFLICT", "NOT_FOUND", "RATE_LIMITED"]);

export function getReprocessErrorMessage(
  error: unknown,
  t: ReprocessTranslator,
  errors: ErrorsTranslator
): string {
  const { code, message } = appErrorData(error);
  return code && USER_FACING_CODES.has(code) && message?.trim()
    ? translateServerMessage(errors, message)
    : t("failed");
}

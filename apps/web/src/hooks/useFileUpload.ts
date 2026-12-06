import { useMutation } from "@tanstack/react-query";
import { useTranslations } from "@teak/i18n/react";
import { api } from "@teak/shared/appApi";
import { useMemo } from "react";
import { appMutation } from "@/lib/appQueries";
import {
  type FinalizeUploadedCardArgs,
  type UnifiedFileUploadConfig,
  type UploadAndCreateCardArgs,
  useFileUploadCore,
} from "./useFileUploadCore";

export function useFileUpload(config: UnifiedFileUploadConfig = {}) {
  const upload = useTranslations("hooks.upload");
  const errors = useTranslations("errors");
  const translators = useMemo(() => ({ errors, upload }), [errors, upload]);
  const uploadAndCreateCardMutation = useMutation(
    appMutation(api.cards.uploadAndCreateCard)
  ).mutateAsync;
  const finalizeUploadedCardAction = useMutation(
    appMutation(api.cards.finalizeUploadedCard)
  ).mutateAsync;
  // A large file goes up in parts; the bookkeeping around them changes
  // nothing on screen, so it doesn't set queries reading again. The card
  // the upload ends in does (`finalizeUploadedCard`).
  const prepareMultipartUpload = useMutation(
    appMutation(api.fileUploads.prepareMultipartUpload, { invalidates: "none" })
  ).mutateAsync;
  const completeMultipartUpload = useMutation(
    appMutation(api.fileUploads.completeMultipartUpload, {
      invalidates: "none",
    })
  ).mutateAsync;
  const recordMultipartPart = useMutation(
    appMutation(api.fileUploads.recordMultipartPart, { invalidates: "none" })
  ).mutateAsync;

  const uploadAndCreateCard = (args: UploadAndCreateCardArgs) =>
    uploadAndCreateCardMutation(args);

  const finalizeUploadedCard = (args: FinalizeUploadedCardArgs) =>
    finalizeUploadedCardAction({ ...args, source: "web" });

  return useFileUploadCore(
    {
      completeMultipartUpload,
      finalizeUploadedCard,
      prepareMultipartUpload,
      recordMultipartPart,
      uploadAndCreateCard,
    },
    config,
    translators
  );
}

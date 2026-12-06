import { useTranslations } from "@teak/i18n/react";
import { api } from "@teak/shared/appApi";
import { useMemo } from "react";
import {
  useAction,
  useBookkeepingMutation,
  useMutation,
  useReadAction,
} from "@/lib/queryHooks";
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
    api.cards.uploadAndCreateCard
  );
  const finalizeUploadedCardAction = useAction(api.cards.finalizeUploadedCard);
  // A large file goes up in parts; the bookkeeping around them changes
  // nothing on screen, so it doesn't set queries reading again. The card
  // the upload ends in does (`finalizeUploadedCard`).
  const prepareMultipartUpload = useReadAction(
    api.fileUploads.prepareMultipartUpload
  );
  const completeMultipartUpload = useReadAction(
    api.fileUploads.completeMultipartUpload
  );
  const recordMultipartPart = useBookkeepingMutation(
    api.fileUploads.recordMultipartPart
  );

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

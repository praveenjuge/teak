import { useTranslations } from "@teak/i18n/react";
import { captureEvent } from "@teak/shared/analytics";
import { captureClientException } from "@teak/shared/clientTelemetry";
import { Effect } from "effect";
import {
  createContext,
  type KeyboardEvent,
  type ReactNode,
  Suspense,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
} from "react";
import { Download, Plus, Square } from "vadivam-react";
import { useGlobalFileDrop } from "@/components/providers/GlobalFileDropProvider";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  type DialogOpenChangeDetails,
  DialogTitle,
} from "@/components/ui/dialog";
import { SidebarMenuButton, SidebarMenuItem } from "@/components/ui/sidebar";
import { toast } from "@/components/ui/toast";
import { useCanCreateCard } from "@/hooks/useCanCreateCard";
import { useFileUpload } from "@/hooks/useFileUpload";
import { useUpgradeAction } from "@/hooks/useUpgradeAction";
import { formatClockTime } from "@/lib/clockTime";
import { lazyWithPreload } from "@/lib/lazyWithPreload";
import { fire, resource, useScoped } from "@/lib/scoped";
import { uploadAcceptAttribute } from "@/lib/upload/fileDrop";
import { cn } from "@/lib/utils";
import { useLibraryCommand } from "../providers/LibraryCommandsProvider";
import { ComposerProvider } from "./ComposerProvider";

interface AddCardProviderProps {
  children: ReactNode;
  onNewNote?: () => void;
  onSuccess?: () => void;
}

const NEW_MENU_TRIGGER_CLASS = "data-popup-open:bg-sidebar-accent";

export function NewMenuPlaceholder() {
  const t = useTranslations("forms.addCardActions");
  return (
    <SidebarMenuItem>
      <SidebarMenuButton disabled type="button">
        <Plus />
        <span>{t("new")}</span>
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
}

interface AudioRecordingFormat {
  extension: string;
  mimeType: string;
}

// Chrome and Safari expose different MediaRecorder containers: Chromium
// records WebM/Opus while Safari only records MP4/AAC. Pick the first
// supported type so recordings save as audio cards on every browser.
const AUDIO_RECORDING_CANDIDATES: readonly AudioRecordingFormat[] = [
  { extension: "webm", mimeType: "audio/webm;codecs=opus" },
  { extension: "m4a", mimeType: "audio/mp4" },
];

const selectAudioRecordingFormat = (): AudioRecordingFormat => {
  if (typeof MediaRecorder !== "undefined") {
    const supported = AUDIO_RECORDING_CANDIDATES.find((candidate) =>
      MediaRecorder.isTypeSupported(candidate.mimeType)
    );
    if (supported) {
      return supported;
    }
  }
  return AUDIO_RECORDING_CANDIDATES[0];
};

export interface AddCardControls {
  canStartRecording: boolean;
  isUploading: boolean;
  newNote?: () => void;
  recordAudio: () => void;
  uploadFiles: () => void;
}

const AddCardContext = createContext<AddCardControls | null>(null);

export function AddCardProvider({
  children,
  onNewNote,
  onSuccess,
}: AddCardProviderProps) {
  const t = useTranslations("forms.addCardActions");
  const tLimits = useTranslations("forms.limits");
  const tc = useTranslations("common");
  const [isRecordingDialogOpen, setIsRecordingDialogOpen] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [recordingTime, setRecordingTime] = useState(0);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [unsaved, setUnsaved] = useState<{
    blob: Blob;
    error: string | null;
    extension: string;
  } | null>(null);

  const canCreateCard = useCanCreateCard() ?? true;
  const globalFileDrop = useGlobalFileDrop();
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const startAttemptRef = useRef(0);

  const { uploadFile } = useFileUpload();

  const { showCreateFailure, showUpgradeToast } = useUpgradeAction();

  const clearRecordingResources = useCallback(() => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }
  }, []);

  useScoped(
    () => resource(() => clearRecordingResources),
    [clearRecordingResources]
  );

  const autoSaveAudio = useCallback(
    (blob: Blob, extension: string) => {
      const toastId = toast.loading(t("savingRecording"));
      const keep = (error: string) => {
        setUnsaved({ blob, error, extension });
        setIsRecordingDialogOpen(true);
      };

      setIsSubmitting(true);
      setUnsaved({ blob, error: null, extension });
      const file = new File([blob], `recording_${Date.now()}.${extension}`, {
        type: blob.type,
      });
      captureEvent("card_create_submitted", {
        card_type: "audio",
        source: "web",
        via: "recording",
      });

      fire(
        uploadFile(file, {
          content: "",
          additionalMetadata: {
            recordingTimestamp: Date.now(),
          },
        }).pipe(
          Effect.tap((result) =>
            Effect.sync(() => {
              if (result.success) {
                setUnsaved(null);
                setRecordingTime(0);
                setIsRecordingDialogOpen(false);
                onSuccess?.();
                toast.success(t("recordingSaved"), { id: toastId });
                return;
              }

              const limit = showCreateFailure(result, { id: toastId });
              if (limit) {
                keep(
                  tLimits(
                    limit === "cardLimit" ? "cardLimitReached" : "rateLimited"
                  )
                );
                return;
              }

              toast.dismiss(toastId);
              keep(t("recordingNotSaved"));
            })
          ),
          Effect.catchDefect((error) =>
            Effect.sync(() => {
              toast.dismiss(toastId);
              keep(t("recordingNotSaved"));
              captureClientException(error, { "ui.action": "save-recording" });
            })
          ),
          Effect.ensuring(Effect.sync(() => setIsSubmitting(false)))
        )
      );
    },
    [onSuccess, showCreateFailure, t, tLimits, uploadFile]
  );

  const startRecording = useCallback(() => {
    if (!canCreateCard) {
      showUpgradeToast();
      return;
    }

    startAttemptRef.current += 1;
    const attempt = startAttemptRef.current;
    setIsRecordingDialogOpen(true);

    if (!navigator.mediaDevices?.getUserMedia) {
      toast.error(t("microphoneUnsupported"));
      setIsRecordingDialogOpen(false);
      return;
    }

    const started = Effect.tryPromise({
      try: () => navigator.mediaDevices.getUserMedia({ audio: true }),
      catch: (error) => error,
    }).pipe(
      Effect.flatMap((stream) =>
        Effect.try({
          try: () => {
            if (attempt !== startAttemptRef.current) {
              for (const track of stream.getTracks()) {
                track.stop();
              }
              return;
            }
            streamRef.current = stream;
            const recordingFormat = selectAudioRecordingFormat();
            const mediaRecorder = new MediaRecorder(stream, {
              mimeType: recordingFormat.mimeType,
            });
            const chunks: Blob[] = [];

            mediaRecorderRef.current = mediaRecorder;
            mediaRecorder.ondataavailable = (event) => {
              if (event.data.size > 0) {
                chunks.push(event.data);
              }
            };
            mediaRecorder.onstop = () => {
              const blob = new Blob(chunks, {
                type: mediaRecorder.mimeType || recordingFormat.mimeType,
              });
              clearRecordingResources();
              autoSaveAudio(blob, recordingFormat.extension);
            };

            mediaRecorder.start();
            setIsRecording(true);
            setRecordingTime(0);
            timerRef.current = setInterval(() => {
              setRecordingTime((prev) => prev + 1);
            }, 1000);
          },
          catch: (error) => error,
        })
      ),
      Effect.catch((error) =>
        Effect.sync(() => {
          if (attempt !== startAttemptRef.current) {
            return;
          }
          clearRecordingResources();
          setIsRecording(false);
          setIsRecordingDialogOpen(false);

          if (
            error instanceof DOMException &&
            error.name === "NotAllowedError"
          ) {
            toast.error(t("microphoneDenied"));
            return;
          }

          if (error instanceof DOMException && error.name === "NotFoundError") {
            toast.error(t("microphoneMissing"));
            return;
          }

          toast.error(t("recordingStartFailed"));
        })
      )
    );
    fire(started);
  }, [
    autoSaveAudio,
    canCreateCard,
    clearRecordingResources,
    showUpgradeToast,
    t,
  ]);

  const stopRecording = useCallback(() => {
    if (!(mediaRecorderRef.current && isRecording)) {
      return;
    }

    setIsSubmitting(true);
    setIsRecording(false);
    const recorder = mediaRecorderRef.current;
    mediaRecorderRef.current = null;
    recorder.stop();
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }, [isRecording]);

  const discardRecording = useCallback(() => {
    const recorder = mediaRecorderRef.current;
    if (recorder) {
      recorder.ondataavailable = null;
      recorder.onstop = null;
      if (recorder.state !== "inactive") {
        recorder.stop();
      }
      mediaRecorderRef.current = null;
    }
    clearRecordingResources();
    setIsRecording(false);
    setUnsaved(null);
    setRecordingTime(0);
    setIsRecordingDialogOpen(false);
  }, [clearRecordingResources]);

  const downloadUnsaved = () => {
    if (!unsaved) {
      return;
    }
    const url = URL.createObjectURL(unsaved.blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `recording_${Date.now()}.${unsaved.extension}`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  };

  const handleDialogOpenChange = (
    open: boolean,
    details: DialogOpenChangeDetails
  ) => {
    // A press outside never drops a recording in progress or unsaved.
    if (
      details.reason === "outside-press" &&
      (isRecording || isSubmitting || unsaved)
    ) {
      details.cancel();
      return;
    }
    if (open) {
      setIsRecordingDialogOpen(true);
      return;
    }
    if (isSubmitting) {
      setIsRecordingDialogOpen(false);
      return;
    }
    if (isRecording || unsaved) {
      discardRecording();
      return;
    }
    startAttemptRef.current += 1;
    setIsRecordingDialogOpen(false);
  };

  const handleFileUpload = () => {
    if (!canCreateCard) {
      showUpgradeToast();
      return;
    }

    const input = document.createElement("input");
    input.type = "file";
    input.accept = uploadAcceptAttribute();
    input.multiple = true;
    input.style.display = "none";
    input.addEventListener("cancel", () => input.remove(), { once: true });

    input.onchange = (event) => {
      const files = Array.from((event.target as HTMLInputElement).files || []);
      input.remove();
      if (files.length > 0) {
        globalFileDrop?.enqueueFiles(files);
      }
    };

    document.body.appendChild(input);
    input.click();
  };

  let recordingStatusDescription = t("startingMicrophone");
  if (unsaved?.error && !isSubmitting) {
    recordingStatusDescription = unsaved.error;
  } else if (isSubmitting) {
    recordingStatusDescription = t("savingRecordingStatus");
  } else if (isRecording) {
    recordingStatusDescription = t("recordingHint");
  }

  const uploadRef = useRef(handleFileUpload);
  uploadRef.current = handleFileUpload;
  const isUploading = globalFileDrop?.isUploading ?? false;
  useLibraryCommand("uploadFiles", () => {
    if (isUploading) {
      return false;
    }
    uploadRef.current();
    return true;
  });
  const recordRef = useRef(startRecording);
  recordRef.current = startRecording;
  const unsavedRef = useRef(unsaved);
  unsavedRef.current = unsaved;
  // A recording still waiting to be saved reopens its dialog instead of
  // starting another: closing the dialog mustn't hide it for good.
  const canStartRecording = !(isRecording || (isSubmitting && !unsaved));
  const recordAudio = useCallback(() => {
    if (unsavedRef.current) {
      setIsRecordingDialogOpen(true);
      return;
    }
    recordRef.current();
  }, []);
  useLibraryCommand("recordAudio", () => {
    if (!canStartRecording) {
      return false;
    }
    recordAudio();
    return true;
  });
  const uploadFiles = useCallback(() => uploadRef.current(), []);
  const controls = useMemo<AddCardControls>(
    () => ({
      canStartRecording,
      isUploading,
      newNote: onNewNote,
      recordAudio,
      uploadFiles,
    }),
    [canStartRecording, isUploading, onNewNote, recordAudio, uploadFiles]
  );

  return (
    <AddCardContext.Provider value={controls}>
      <ComposerProvider>{children}</ComposerProvider>

      <Dialog
        onOpenChange={handleDialogOpenChange}
        open={isRecordingDialogOpen}
      >
        <DialogContent
          className="max-w-sm text-center sm:max-w-lg"
          showCloseButton={false}
        >
          <DialogTitle>{t("recordingTitle")}</DialogTitle>
          <DialogDescription aria-live="polite">
            {recordingStatusDescription}
          </DialogDescription>
          <div className="flex flex-col items-center gap-4 py-3">
            <div className="text-primary font-mono text-2xl tabular-nums">
              {formatClockTime(recordingTime)}
            </div>
            {unsaved ? (
              <div className="flex flex-wrap justify-center gap-2">
                <Button
                  disabled={isSubmitting}
                  onClick={discardRecording}
                  type="button"
                  variant="outline"
                >
                  {t("discardRecording")}
                </Button>
                <Button
                  onClick={downloadUnsaved}
                  type="button"
                  variant="outline"
                >
                  <Download />
                  {t("downloadRecording")}
                </Button>
                <Button
                  disabled={isSubmitting}
                  onClick={() => autoSaveAudio(unsaved.blob, unsaved.extension)}
                  type="button"
                >
                  {tc("tryAgain")}
                </Button>
              </div>
            ) : (
              <div className="flex flex-wrap justify-center gap-2">
                <Button
                  disabled={!isRecording || isSubmitting}
                  onClick={discardRecording}
                  type="button"
                  variant="outline"
                >
                  {t("discardRecording")}
                </Button>
                <Button
                  disabled={!isRecording || isSubmitting}
                  onClick={stopRecording}
                  type="button"
                >
                  <Square />
                  {t("stopAndSave")}
                </Button>
              </div>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </AddCardContext.Provider>
  );
}

const NewMenu = lazyWithPreload(
  Effect.map(
    Effect.tryPromise(() => import("./NewMenu")),
    (module) => module.NewMenu
  )
);

function NewButton({
  controls,
  phone = false,
  className,
}: {
  controls: AddCardControls;
  phone?: boolean;
  className?: string;
}) {
  const t = useTranslations("forms.addCardActions");
  const [activated, setActivated] = useState(false);
  const props = {
    "aria-expanded": false,
    "aria-haspopup": "menu" as const,
    "aria-label": t("new"),
    type: "button" as const,
    className: phone
      ? cn("text-muted-foreground size-9 shrink-0 md:hidden", className)
      : NEW_MENU_TRIGGER_CLASS,
    onClick: () => setActivated(true),
    onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        setActivated(true);
      }
    },
  };
  const trigger = phone ? (
    <Button {...props} size="icon" variant="ghost">
      <Plus className="size-4" />
    </Button>
  ) : (
    <SidebarMenuButton {...props} tooltip={t("new")}>
      <Plus />
      <span>{t("new")}</span>
    </SidebarMenuButton>
  );
  return activated ? (
    <Suspense fallback={trigger}>
      <NewMenu className={props.className} controls={controls} phone={phone} />
    </Suspense>
  ) : (
    trigger
  );
}

export function AddCardActions() {
  const controls = useContext(AddCardContext);
  return controls ? (
    <SidebarMenuItem>
      <NewButton controls={controls} />
    </SidebarMenuItem>
  ) : null;
}

export function AddCardButton({ className }: { className?: string }) {
  const controls = useContext(AddCardContext);
  return controls ? (
    <NewButton className={className} controls={controls} phone />
  ) : null;
}

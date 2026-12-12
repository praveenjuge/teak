import { buildRawSelectorMap } from "@teak/shared/linkCategory/enrichment";
import { Effect } from "effect";
import { withAiUsage } from "../../ai/aiUsage";
import { errorMessage } from "../../errors";
import { call } from "../step";
import type { WorkflowTelemetry } from "../telemetry";
import {
  type GeneratedMetadata,
  generateLinkMetadata,
  sanitizeTranscript,
  saveCardAi,
} from "./aiMetadata";
import {
  type CardJob,
  cardReads,
  cardWrites,
  ensureObjectOwnership,
  type LoadedCard,
  loadCard,
  objectKey,
} from "./context";
import { transcribeStoredAudio } from "./files";
import { buildLinkContentParts } from "./metadata";
import { downloadEpisodeToR2 } from "./podcastAudio";
import { enclosureFor } from "./podcastFeed/resolveEnclosure";
import { hydrateArchivedMetadata } from "./rawMetadata";

export type PodcastMissReason =
  | "ai_off"
  | "already_transcribed"
  | "blocked"
  | "no_enclosure"
  | "no_speech"
  | "not_audio"
  | "not_podcast"
  | "rate_limited"
  | "too_large"
  | "worker_declined";

export type PodcastOutcome =
  | { reason: PodcastMissReason; transcribed: false }
  | { transcribed: true };

const miss = (reason: PodcastMissReason): PodcastOutcome => ({
  reason,
  transcribed: false,
});

export const isPodcastLink = (
  cardType: string | undefined,
  category: string | undefined
): boolean => cardType === "link" && category === "podcast";

const pageData = Effect.fn(function* (job: CardJob, loaded: LoadedCard) {
  const { card } = loaded;
  const hydrated = yield* hydrateArchivedMetadata(
    job.env,
    { keyPrefix: loaded.keyPrefix, userId: job.origin.vault },
    {
      _id: card._id,
      metadata: {
        ...(card.metadata?.linkCategory
          ? { linkCategory: card.metadata.linkCategory }
          : {}),
        ...(card.metadata?.linkPreview
          ? { linkPreview: card.metadata.linkPreview }
          : {}),
      },
    }
  ).pipe(
    Effect.orElseSucceed(() => ({ ...card, metadata: card.metadata ?? {} }))
  );
  const preview =
    hydrated.metadata.linkPreview?.status === "success"
      ? (hydrated.metadata.linkPreview as {
          raw?: Parameters<typeof buildRawSelectorMap>[0];
          title?: string;
        })
      : undefined;
  const linkCategory = hydrated.metadata.linkCategory as
    | { raw?: { structured?: unknown }; sourceUrl?: string }
    | undefined;
  const structured =
    linkCategory?.sourceUrl === card.url
      ? linkCategory?.raw?.structured
      : undefined;
  return {
    entities: structured ? [structured] : [],
    rawMap: buildRawSelectorMap(preview?.raw),
    title: preview?.title,
  };
});

export interface PodcastEpisode {
  audioUrl: string;
}

interface EligibleCard {
  loaded: LoadedCard;
  url: string;
}

const loadEligibleCard = Effect.fn(function* (
  job: CardJob,
  options: { keepTranscript?: boolean }
) {
  const loaded = yield* loadCard(job);
  const card = loaded?.card;
  if (
    !(
      loaded &&
      card?.url &&
      !card.isDeleted &&
      isPodcastLink(card.type, card.metadata?.linkCategory?.category)
    )
  ) {
    return miss("not_podcast") as EligibleCard | PodcastOutcome;
  }
  // The backend keeps a transcript in its text rows, with only its length on the card.
  if (options.keepTranscript && card.aiTranscriptCharCount) {
    return miss("already_transcribed") as EligibleCard | PodcastOutcome;
  }
  if ((yield* call(() => job.deps.aiGate(job.origin.vault))) !== "allowed") {
    return miss("ai_off") as EligibleCard | PodcastOutcome;
  }
  return { loaded, url: card.url } as EligibleCard | PodcastOutcome;
});

/**
 * Finds the episode's public audio and takes one of the owner's hourly
 * transcription slots. Card processing runs it in a step of its own, so the
 * transcription step's retries reuse the slot rather than take another.
 */
export const findPodcastEpisode = Effect.fn(
  "cardProcessing.findPodcastEpisode"
)(function* (job: CardJob, options: { keepTranscript?: boolean } = {}) {
  type Found = PodcastEpisode | PodcastOutcome;
  const eligible = yield* loadEligibleCard(job, options);
  if ("transcribed" in eligible) {
    return eligible as Found;
  }
  const { loaded, url } = eligible;
  const page = yield* pageData(job, loaded);
  const enclosure = yield* enclosureFor(
    { ...page, sourceUrl: url },
    {
      pinnedFetch: job.deps.podcastFetch.feed,
      resolveDns: job.deps.resolveDns,
    }
  );
  if (!enclosure) {
    return miss("no_enclosure") as Found;
  }
  const allowed = yield* cardReads(job).takePodcastTranscriptSlot({
    userId: job.origin.vault,
  });
  if (!allowed) {
    return miss("rate_limited") as Found;
  }
  return { audioUrl: enclosure.url } as Found;
});

/**
 * Transcribes an episode {@link findPodcastEpisode} found and stores the
 * transcript, summary and tags. A busy renderer fails so the step retries;
 * everything else is a logged miss.
 */
export const transcribeFoundEpisode = Effect.fn(
  "cardProcessing.transcribeFoundEpisode"
)(function* (
  job: CardJob,
  telemetry: WorkflowTelemetry,
  episode: PodcastEpisode,
  options: { keepTranscript?: boolean } = {}
) {
  const eligible = yield* loadEligibleCard(job, options);
  if ("transcribed" in eligible) {
    return eligible;
  }
  const { loaded, url } = eligible;
  const { card } = loaded;

  const key = objectKey(job, loaded, {
    cardId: job.cardId,
    fileName: "episode",
    role: "podcast-audio",
  });
  // Registered and on the card before anything is written, so account and
  // card deletion find it while it exists.
  yield* ensureObjectOwnership(job, job.origin.vault, key);
  yield* cardWrites(job).trackPodcastAudio({
    cardId: job.cardId,
    key,
    stored: true,
  });
  const transcribe = Effect.gen(function* () {
    // The run's bucket goes through the deletion gate, so account deletion
    // can fence the key and abort an upload in flight.
    const download = yield* downloadEpisodeToR2(
      job.env.BUCKET,
      key,
      episode.audioUrl,
      {
        pinnedFetch: job.deps.podcastFetch.episode,
        resolveDns: job.deps.resolveDns,
      }
    );
    if (!download.stored) {
      return miss(download.reason);
    }
    return yield* Effect.gen(function* () {
      const { processed, text } = yield* transcribeStoredAudio(job, telemetry, {
        mimeType: download.contentType,
        sourceKey: key,
      });
      if (!processed) {
        return miss("worker_declined");
      }
      const transcript = sanitizeTranscript(text);
      if (!transcript) {
        return miss("no_speech");
      }
      const content = buildLinkContentParts(card, undefined, transcript);
      const generated: Partial<GeneratedMetadata> = yield* generateLinkMetadata(
        job,
        telemetry,
        content.join("\n"),
        url
      ).pipe(
        Effect.catch((error) =>
          Effect.logWarning(
            "[cardProcessing/podcast] summary not regenerated",
            {
              cardId: job.cardId,
              message: errorMessage(error),
            }
          ).pipe(Effect.as({}))
        )
      );
      const writesText = Boolean(
        generated.aiSummary || generated.aiTags?.length
      );
      yield* saveCardAi(job, {
        aiTranscript: transcript,
        cardId: job.cardId,
        ...(generated.aiSummary ? { aiSummary: generated.aiSummary } : {}),
        ...(generated.aiTags?.length ? { aiTags: generated.aiTags } : {}),
        ...(writesText && generated.aiLanguage
          ? { aiLanguage: generated.aiLanguage }
          : {}),
      });
      return { transcribed: true } as PodcastOutcome;
    }).pipe(withAiUsage({ cardId: job.cardId, userId: job.origin.vault }));
  });
  // The audio is never kept: deleted first, then forgotten on the card.
  // One that couldn't be deleted stays listed, for card deletion.
  const forgetAudio = Effect.gen(function* () {
    const deleted = yield* job.deps
      .filesOp({ op: "delete-object", params: { key } })
      .pipe(
        Effect.map((outcome) => outcome.kind === "ok"),
        Effect.catch((error) =>
          Effect.logWarning(
            "[cardProcessing/podcast] episode audio not deleted",
            {
              cardId: job.cardId,
              message: errorMessage(error),
            }
          ).pipe(Effect.as(false))
        )
      );
    // Not guarded: forgetting a deleted object is right whichever run owns
    // the card now, and an edit mid-transcription must not leave it listed.
    if (deleted) {
      yield* cardReads(job)
        .trackPodcastAudio({ cardId: job.cardId, key, stored: false })
        .pipe(Effect.ignore);
    }
  });
  return yield* transcribe.pipe(Effect.ensuring(forgetAudio));
});

export const transcribePodcastEpisode = Effect.fn(
  "cardProcessing.transcribePodcastEpisode"
)(function* (
  job: CardJob,
  telemetry: WorkflowTelemetry,
  options: { keepTranscript?: boolean } = {}
) {
  const found = yield* findPodcastEpisode(job, options);
  return "audioUrl" in found
    ? yield* transcribeFoundEpisode(job, telemetry, found, options)
    : found;
});

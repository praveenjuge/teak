import { Effect } from "effect";
import type { PdfPageFormat } from "./args";
import { badRequest, type JobError } from "./errors";

const INTEGER = /^\d{1,9}$/;

type Param<A> = Effect.Effect<A, JobError>;

export const intParam = (
  query: URLSearchParams,
  name: string,
  fallback: number,
  min: number,
  max: number
): Param<number> => {
  const raw = query.get(name);
  if (raw === null) {
    return Effect.succeed(fallback);
  }
  if (!INTEGER.test(raw)) {
    return badRequest(`${name} must be an integer`);
  }
  const value = Number(raw);
  return value < min || value > max
    ? badRequest(`${name} must be between ${min} and ${max}`)
    : Effect.succeed(value);
};

const peakCount = (part: string): Param<number> => {
  if (!INTEGER.test(part)) {
    return badRequest("peaks must be integers");
  }
  const value = Number(part);
  return value < 1 || value > 1000
    ? badRequest("each peaks count must be between 1 and 1000")
    : Effect.succeed(value);
};

export const peakCountsParam = (query: URLSearchParams): Param<number[]> =>
  Effect.gen(function* () {
    const parts = (query.get("peaks") ?? "45,200").split(",");
    if (parts.length > 4) {
      return yield* badRequest("peaks takes one to four counts");
    }
    const counts = yield* Effect.forEach(parts, peakCount);
    if (new Set(counts).size !== counts.length) {
      return yield* badRequest("peaks counts must be distinct");
    }
    return counts;
  });

export type WhisperMode = "auto" | "never" | "always";
const WHISPER_MODES: readonly WhisperMode[] = ["auto", "never", "always"];

export const whisperParam = (query: URLSearchParams): Param<WhisperMode> => {
  const raw = query.get("whisper") ?? "auto";
  const mode = WHISPER_MODES.find((candidate) => candidate === raw);
  return mode
    ? Effect.succeed(mode)
    : badRequest("whisper must be auto, never or always");
};

export interface VideoParams {
  frameMax: number;
  scrubFrames: number;
  scrubMax: number;
}

export const videoParams = (query: URLSearchParams): Param<VideoParams> =>
  Effect.all({
    frameMax: intParam(query, "frameMax", 1600, 64, 4096),
    scrubFrames: intParam(query, "scrubFrames", 10, 0, 20),
    scrubMax: intParam(query, "scrubMax", 360, 64, 720),
  });

export interface AnimationParams {
  frames: number;
}

export const animationParams = (
  query: URLSearchParams
): Param<AnimationParams> =>
  Effect.all({ frames: intParam(query, "frames", 8, 1, 16) });

export interface AudioParams {
  peaks: number[];
  whisper: WhisperMode;
}

export const audioParams = (query: URLSearchParams): Param<AudioParams> =>
  Effect.all({ peaks: peakCountsParam(query), whisper: whisperParam(query) });

export const pdfPageFormatParam = (
  query: URLSearchParams
): Param<PdfPageFormat> => {
  const raw = query.get("format") ?? "png";
  return raw === "png" || raw === "jpeg"
    ? Effect.succeed(raw)
    : badRequest("format must be png or jpeg");
};

export interface PdfPageParams {
  format: PdfPageFormat;
  max: number;
  page: number;
}

export const pdfPageParams = (query: URLSearchParams): Param<PdfPageParams> =>
  Effect.all({
    format: pdfPageFormatParam(query),
    max: intParam(query, "max", 1600, 64, 4096),
    page: intParam(query, "page", 1, 1, 3),
  });

export interface PdfTextParams {
  maxChars: number;
  maxPages: number;
}

export const pdfTextParams = (query: URLSearchParams): Param<PdfTextParams> =>
  Effect.all({
    maxPages: intParam(query, "maxPages", 50, 1, 500),
    maxChars: intParam(query, "maxChars", 524_288, 1, 4_194_304),
  });

export interface SvgParams {
  edge: number;
  palette: boolean;
}

export const svgParams = (query: URLSearchParams): Param<SvgParams> =>
  Effect.all({
    edge: intParam(query, "edge", 2048, 1, 2048),
    palette: Effect.map(
      intParam(query, "palette", 0, 0, 1),
      (value) => value === 1
    ),
  });

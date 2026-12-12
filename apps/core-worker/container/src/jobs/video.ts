import { join } from "node:path";
import { Effect } from "effect";
import {
  animationSampleCommand,
  frameCommand,
  keyframeTileCommand,
  type SampleSize,
  spriteCommand,
} from "../args";
import type { JobError } from "../errors";
import { toolFailure, unsupported } from "../errors";
import { run } from "../exec";
import type { JobResult } from "../manifest";
import type { AnimationParams, VideoParams } from "../params";
import { type JobContext, readOutput } from "./context";
import {
  animationFrameRate,
  paletteFromSamples,
  sampleFrames,
} from "./palette";
import { probeMedia } from "./probe";

export const MAX_PIXELS = 40_000_000;
export const MAX_SIDE = 8192;

export function frameTimeSeconds(durationSeconds: number | null): number {
  if (durationSeconds === null || durationSeconds < 2) {
    return 0;
  }
  return Math.min(5, Math.max(1, Math.floor(durationSeconds * 0.1)));
}

export function fitWithin(
  width: number,
  height: number,
  max: number
): { width: number; height: number } {
  const scale = Math.min(1, max / Math.max(width, height));
  const even = (side: number) =>
    Math.max(2, Math.floor((side * scale) / 2) * 2);
  return { width: even(width), height: even(height) };
}

export function scrubTimes(durationSeconds: number, count: number): number[] {
  return Array.from({ length: count }, (_, index) =>
    Number((((index + 0.5) * durationSeconds) / count).toFixed(3))
  );
}

export function exceedsFrameLimits(width: number, height: number): boolean {
  return width * height > MAX_PIXELS || width > MAX_SIDE || height > MAX_SIDE;
}

export const PALETTE_SAMPLE_MAX = 48;

export function paletteSampleSize(width: number, height: number): SampleSize {
  return fitWithin(width, height, PALETTE_SAMPLE_MAX);
}

const extractFrame = Effect.fn("extractFrame")(function* (
  ctx: JobContext,
  streamIndex: number,
  timeSeconds: number,
  size: { width: number; height: number },
  sample: SampleSize
): Effect.fn.Return<
  {
    bytes: Uint8Array;
    sample: Uint8Array | null;
    timeSeconds: number;
  },
  JobError
> {
  const output = join(ctx.dir, "frame.jpg");
  const attempt = Effect.fn("extractFrame.attempt")(function* (at: number) {
    const result = yield* run(
      frameCommand({
        jobDir: ctx.dir,
        input: ctx.input,
        streamIndex,
        timeSeconds: at,
        output,
        sample,
        ...size,
      }),
      { deadlineEpochMs: ctx.deadlineEpochMs }
    );
    const bytes = result.exitCode === 0 ? yield* readOutput(output) : null;
    return { result, bytes };
  });

  let { result, bytes } = yield* attempt(timeSeconds);
  let usedTime = timeSeconds;
  // A seek past the last decodable frame yields nothing; the start always works.
  if (!(bytes || result.timedOut) && timeSeconds > 0) {
    ({ result, bytes } = yield* attempt(0));
    usedTime = 0;
  }
  if (!bytes) {
    return yield* Effect.fail(
      toolFailure(result, "Could not decode a video frame")
    );
  }
  return {
    bytes,
    sample: sampleFrames(result.stdout, sample),
    timeSeconds: usedTime,
  };
});

const buildSprite = Effect.fn("buildSprite")(function* (
  ctx: JobContext,
  streamIndex: number,
  times: number[],
  size: { width: number; height: number },
  sample: SampleSize
): Effect.fn.Return<
  { samples: Uint8Array[]; sprite: Uint8Array | null },
  JobError
> {
  const tiles: string[] = [];
  const samples: Uint8Array[] = [];
  for (const [index, timeSeconds] of times.entries()) {
    const output = join(ctx.dir, `tile-${index}.mkv`);
    const result = yield* run(
      keyframeTileCommand({
        jobDir: ctx.dir,
        input: ctx.input,
        streamIndex,
        timeSeconds,
        output,
        sample,
        ...size,
      }),
      { deadlineEpochMs: ctx.deadlineEpochMs }
    );
    if (result.exitCode !== 0 || !(yield* readOutput(output))) {
      return { samples, sprite: null };
    }
    const pixels = sampleFrames(result.stdout, sample);
    if (pixels) {
      samples.push(pixels);
    }
    tiles.push(output);
  }
  const output = join(ctx.dir, "scrub.jpg");
  const result = yield* run(spriteCommand(ctx.dir, tiles, output), {
    deadlineEpochMs: ctx.deadlineEpochMs,
  });
  return {
    samples,
    sprite: result.exitCode === 0 ? yield* readOutput(output) : null,
  };
});

export const videoJob = Effect.fn("videoJob")(function* (
  ctx: JobContext,
  params: VideoParams
): Effect.fn.Return<JobResult, JobError> {
  const probe = yield* probeMedia(ctx);
  const { facts, video } = probe;
  if (!(video && facts.width && facts.height)) {
    return yield* Effect.fail(unsupported("The file has no video stream"));
  }
  if (exceedsFrameLimits(video.codedWidth, video.codedHeight)) {
    return yield* Effect.fail(
      unsupported(
        `Video frames of ${video.codedWidth}×${video.codedHeight} are larger than allowed`
      )
    );
  }

  const frameSize = fitWithin(facts.width, facts.height, params.frameMax);
  const sampleSize = paletteSampleSize(facts.width, facts.height);
  const frame = yield* extractFrame(
    ctx,
    video.index,
    frameTimeSeconds(facts.durationSeconds),
    frameSize,
    sampleSize
  );
  const parts = [{ name: "frame", type: "image/jpeg", bytes: frame.bytes }];
  const samples = frame.sample ? [frame.sample] : [];

  let scrub: {
    frames: number;
    frameWidth: number;
    frameHeight: number;
  } | null = null;
  const duration = facts.durationSeconds;
  if (params.scrubFrames > 0 && duration !== null && duration >= 1) {
    const tileSize = fitWithin(facts.width, facts.height, params.scrubMax);
    const { samples: tileSamples, sprite } = yield* buildSprite(
      ctx,
      video.index,
      scrubTimes(duration, params.scrubFrames),
      tileSize,
      sampleSize
    );
    samples.push(...tileSamples);
    if (sprite) {
      parts.push({ name: "scrub", type: "image/jpeg", bytes: sprite });
      scrub = {
        frames: params.scrubFrames,
        frameWidth: tileSize.width,
        frameHeight: tileSize.height,
      };
    }
  }

  return {
    facts,
    parts,
    extra: {
      frame: { ...frameSize, timeSeconds: frame.timeSeconds },
      palette: paletteFromSamples(samples),
      scrub,
    },
  };
});

export const animationPaletteJob = Effect.fn("animationPaletteJob")(function* (
  ctx: JobContext,
  params: AnimationParams
): Effect.fn.Return<JobResult, JobError> {
  const { facts, video } = yield* probeMedia(ctx);
  if (!(video && facts.width && facts.height)) {
    return yield* Effect.fail(unsupported("The file has no video stream"));
  }
  if (exceedsFrameLimits(video.codedWidth, video.codedHeight)) {
    return yield* Effect.fail(
      unsupported(
        `Frames of ${video.codedWidth}×${video.codedHeight} are larger than allowed`
      )
    );
  }
  const size = paletteSampleSize(facts.width, facts.height);
  const result = yield* run(
    animationSampleCommand({
      jobDir: ctx.dir,
      input: ctx.input,
      streamIndex: video.index,
      frames: params.frames,
      framesPerSecond: animationFrameRate(facts.durationSeconds, params.frames),
      ...size,
    }),
    {
      deadlineEpochMs: ctx.deadlineEpochMs,
      stdout: {
        kind: "buffer",
        maxBytes: params.frames * size.width * size.height * 4,
        stopAtLimit: false,
      },
    }
  );
  const pixels =
    result.exitCode === 0 ? sampleFrames(result.stdout, size) : null;
  if (!pixels) {
    return yield* Effect.fail(toolFailure(result, "Could not decode a frame"));
  }
  return { facts, parts: [], extra: { palette: paletteFromSamples([pixels]) } };
});

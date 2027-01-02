import { isAbsolute, relative, resolve } from "node:path";
import { Data, Result } from "effect";

declare const builtHere: unique symbol;
export type ToolCommand = string[] & { readonly [builtHere]: true };

const toolCommand = (argv: string[]): ToolCommand =>
  argv as unknown as ToolCommand;

/** A command would read or write outside its job's directory: a bug. */
export class PathOutsideJob extends Data.TaggedError("PathOutsideJob")<{
  readonly path: string;
}> {
  override get message(): string {
    return `Path ${this.path} is outside the job directory`;
  }
}

/** A tool's command line, unless a path in it leaves the job's directory. */
export type CheckedCommand = Result.Result<ToolCommand, PathOutsideJob>;

export const FORMAT_WHITELIST = [
  "mov",
  "mp4",
  "m4a",
  "3gp",
  "3g2",
  "mj2",
  "matroska",
  "webm",
  "avi",
  "asf",
  "mpeg",
  "mpegts",
  "mp3",
  "wav",
  "ogg",
  "flac",
  "aac",
  "gif",
  // One still image read from the job's own input file (not image2, which
  // expands file patterns): the finalize fallback decodes these.
  "png_pipe",
  "jpeg_pipe",
  "webp_pipe",
].join(",");

export const MAX_ALLOC_BYTES = 268_435_456;
export const WHISPER_MAX_BYTES = 32 * 1024 * 1024;

// ffprobe has no -nostdin; every process gets /dev/null as stdin anyway.
const QUIET_FLAGS = ["-hide_banner", "-loglevel", "error"];
const INPUT_FLAGS = [
  "-protocol_whitelist",
  "file,pipe",
  "-format_whitelist",
  FORMAT_WHITELIST,
  "-threads",
  "1",
];

export function jobPath(
  jobDir: string,
  path: string
): Result.Result<string, PathOutsideJob> {
  const resolved = resolve(path);
  const rel = relative(resolve(jobDir), resolved);
  if (!isAbsolute(path) || rel === "" || rel.startsWith("..")) {
    return Result.fail(new PathOutsideJob({ path }));
  }
  return Result.succeed(resolved);
}

export interface FfmpegInput {
  inputOptions?: string[];
  path: string;
}

export interface FfmpegOutput {
  options: string[];
  target: string;
}

export function ffprobeCommand(jobDir: string, input: string): CheckedCommand {
  return Result.map(jobPath(jobDir, input), (path) =>
    toolCommand([
      "ffprobe",
      ...QUIET_FLAGS,
      "-max_alloc",
      String(MAX_ALLOC_BYTES),
      ...INPUT_FLAGS,
      "-print_format",
      "json",
      "-show_format",
      "-show_streams",
      `file:${path}`,
    ])
  );
}

export function ffmpegCommand(
  jobDir: string,
  inputs: FfmpegInput[],
  outputs: FfmpegOutput[],
  globalOptions: string[] = []
): CheckedCommand {
  return Result.gen(function* () {
    const argv = [
      "ffmpeg",
      "-nostdin",
      ...QUIET_FLAGS,
      "-y",
      "-max_alloc",
      String(MAX_ALLOC_BYTES),
      "-filter_threads",
      "1",
      "-filter_complex_threads",
      "1",
      ...globalOptions,
    ];
    for (const input of inputs) {
      argv.push(
        ...(input.inputOptions ?? []),
        ...INPUT_FLAGS,
        "-i",
        `file:${yield* jobPath(jobDir, input.path)}`
      );
    }
    for (const output of outputs) {
      const target =
        output.target === "pipe:1"
          ? "pipe:1"
          : `file:${yield* jobPath(jobDir, output.target)}`;
      argv.push(
        ...output.options,
        "-threads",
        "1",
        "-map_metadata",
        "-1",
        target
      );
    }
    return toolCommand(argv);
  });
}

export interface SampleSize {
  height: number;
  width: number;
}

export interface FrameJob {
  height: number;
  input: string;
  jobDir: string;
  output: string;
  sample?: SampleSize;
  streamIndex: number;
  timeSeconds: number;
  width: number;
}

const JPEG_OPTIONS = ["-pix_fmt", "yuvj420p", "-q:v", "3", "-f", "mjpeg"];
const RGBA_OPTIONS = ["-pix_fmt", "rgba", "-f", "rawvideo"];

function scaleFilter(width: number, height: number): string {
  return `scale=${width}:${height},setsar=1`;
}

function sampleFilter(sample: SampleSize): string {
  return `scale=${sample.width}:${sample.height}:flags=area,format=rgba`;
}

function sampleOutput(
  job: FrameJob,
  options: string[] = [],
  filterSuffix = ""
): FfmpegOutput[] {
  if (!job.sample) {
    return [];
  }
  return [
    {
      target: "pipe:1",
      options: [
        "-map",
        `0:${job.streamIndex}`,
        "-frames:v",
        "1",
        ...options,
        "-vf",
        `${sampleFilter(job.sample)}${filterSuffix}`,
        ...RGBA_OPTIONS,
      ],
    },
  ];
}

export function frameCommand(job: FrameJob): CheckedCommand {
  return ffmpegCommand(
    job.jobDir,
    [{ path: job.input, inputOptions: ["-ss", String(job.timeSeconds)] }],
    [
      {
        target: job.output,
        options: [
          "-map",
          `0:${job.streamIndex}`,
          "-frames:v",
          "1",
          "-vf",
          scaleFilter(job.width, job.height),
          ...JPEG_OPTIONS,
        ],
      },
      ...sampleOutput(job),
    ]
  );
}

export function keyframeTileCommand(job: FrameJob): CheckedCommand {
  return ffmpegCommand(
    job.jobDir,
    [
      {
        path: job.input,
        inputOptions: [
          "-skip_frame",
          "nokey",
          "-ss",
          String(job.timeSeconds),
          "-noaccurate_seek",
        ],
      },
    ],
    [
      {
        target: job.output,
        options: [
          "-map",
          `0:${job.streamIndex}`,
          "-frames:v",
          "1",
          // The keyframe sits before the seek point; passthrough keeps
          // ffmpeg from dropping it for its "early" timestamp.
          "-fps_mode",
          "passthrough",
          "-vf",
          `${scaleFilter(job.width, job.height)},setpts=0`,
          "-c:v",
          "ffv1",
          "-f",
          "matroska",
        ],
      },
      ...sampleOutput(job, ["-fps_mode", "passthrough"], ",setpts=0"),
    ]
  );
}

export interface AnimationSampleJob extends SampleSize {
  frames: number;
  framesPerSecond: number | null;
  input: string;
  jobDir: string;
  streamIndex: number;
}

export function animationSampleCommand(
  job: AnimationSampleJob
): CheckedCommand {
  const filters = [
    ...(job.framesPerSecond === null
      ? []
      : [`fps=${Number(job.framesPerSecond.toFixed(6))}:round=down`]),
    sampleFilter(job),
  ];
  return ffmpegCommand(
    job.jobDir,
    [{ path: job.input }],
    [
      {
        target: "pipe:1",
        options: [
          "-map",
          `0:${job.streamIndex}`,
          "-vf",
          filters.join(","),
          "-frames:v",
          String(job.framesPerSecond === null ? 1 : job.frames),
          "-fps_mode",
          "passthrough",
          ...RGBA_OPTIONS,
        ],
      },
    ]
  );
}

export function spriteCommand(
  jobDir: string,
  tiles: string[],
  output: string
): CheckedCommand {
  const filter =
    tiles.length === 1
      ? "[0:v]null[out]"
      : `${tiles.map((_, index) => `[${index}:v]`).join("")}hstack=inputs=${tiles.length}[out]`;
  return ffmpegCommand(
    jobDir,
    tiles.map((path) => ({ path })),
    [
      {
        target: output,
        options: ["-map", "[out]", "-frames:v", "1", ...JPEG_OPTIONS],
      },
    ],
    ["-filter_complex", filter]
  );
}

export function audioCommand(
  jobDir: string,
  input: string,
  streamIndex: number,
  whisperOutput: string | null
): CheckedCommand {
  const map = ["-map", `0:${streamIndex}`, "-ac", "1"];
  const outputs: FfmpegOutput[] = [
    {
      target: "pipe:1",
      options: [...map, "-ar", "8000", "-c:a", "pcm_s16le", "-f", "s16le"],
    },
  ];
  if (whisperOutput) {
    outputs.push({
      target: whisperOutput,
      options: [
        ...map,
        "-ar",
        "16000",
        "-c:a",
        "libmp3lame",
        "-b:a",
        "32k",
        "-id3v2_version",
        "0",
        "-fs",
        String(WHISPER_MAX_BYTES),
        "-f",
        "mp3",
      ],
    });
  }
  return ffmpegCommand(jobDir, [{ path: input }], outputs);
}

export function pdfInfoCommand(jobDir: string, input: string): CheckedCommand {
  return Result.map(jobPath(jobDir, input), (path) =>
    toolCommand(["pdfinfo", path])
  );
}

export type PdfPageFormat = "jpeg" | "png";

export function pdfPageCommand(
  jobDir: string,
  input: string,
  max: number,
  outputPrefix: string,
  page = 1,
  format: PdfPageFormat = "png"
): CheckedCommand {
  return Result.gen(function* () {
    return toolCommand([
      "pdftoppm",
      "-f",
      String(page),
      "-l",
      String(page),
      "-singlefile",
      ...(format === "jpeg" ? ["-jpeg", "-jpegopt", "quality=85"] : ["-png"]),
      "-scale-to",
      String(max),
      yield* jobPath(jobDir, input),
      yield* jobPath(jobDir, outputPrefix),
    ]);
  });
}

export function pdfTextCommand(
  jobDir: string,
  input: string,
  maxPages: number
): CheckedCommand {
  return Result.map(jobPath(jobDir, input), (path) =>
    toolCommand([
      "pdftotext",
      "-f",
      "1",
      "-l",
      String(maxPages),
      "-enc",
      "UTF-8",
      "-q",
      path,
      "-",
    ])
  );
}

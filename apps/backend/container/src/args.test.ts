import { describe, expect, test } from "bun:test";
import { Result } from "effect";
import {
  animationSampleCommand,
  audioCommand,
  FORMAT_WHITELIST,
  ffmpegCommand,
  ffprobeCommand,
  frameCommand,
  jobPath,
  keyframeTileCommand,
  MAX_ALLOC_BYTES,
  pdfPageCommand,
  spriteCommand,
} from "./args";

const DIR = "/work/job-1";
const INPUT = `${DIR}/input`;
const frameJob = {
  jobDir: DIR,
  input: INPUT,
  streamIndex: 0,
  timeSeconds: 1,
  width: 320,
  height: 180,
  output: `${DIR}/frame.jpg`,
};

const sample = { width: 48, height: 28 };
const animationJob = {
  jobDir: DIR,
  input: INPUT,
  streamIndex: 0,
  frames: 8,
  framesPerSecond: 4,
  ...sample,
};

const ffmpegCommands: [string, string[]][] = [
  ["frame", Result.getOrThrow(frameCommand(frameJob))],
  ["frame+sample", Result.getOrThrow(frameCommand({ ...frameJob, sample }))],
  [
    "tile+sample",
    Result.getOrThrow(
      keyframeTileCommand({ ...frameJob, output: `${DIR}/tile-0.mkv`, sample })
    ),
  ],
  ["animation sample", Result.getOrThrow(animationSampleCommand(animationJob))],
  [
    "tile",
    Result.getOrThrow(
      keyframeTileCommand({ ...frameJob, output: `${DIR}/tile-0.mkv` })
    ),
  ],
  [
    "sprite",
    Result.getOrThrow(
      spriteCommand(
        DIR,
        [`${DIR}/tile-0.mkv`, `${DIR}/tile-1.mkv`],
        `${DIR}/s.jpg`
      )
    ),
  ],
  ["audio", Result.getOrThrow(audioCommand(DIR, INPUT, 1, null))],
  [
    "audio+whisper",
    Result.getOrThrow(audioCommand(DIR, INPUT, 1, `${DIR}/whisper.mp3`)),
  ],
];

function valueAfter(
  argv: string[],
  flag: string,
  from = 0
): string | undefined {
  const index = argv.indexOf(flag, from);
  return index === -1 ? undefined : argv[index + 1];
}

describe("ffmpeg hardening", () => {
  test.each(ffmpegCommands)(
    "%s runs quiet, without stdin, with an allocation cap",
    (_, argv) => {
      expect(argv[0]).toBe("ffmpeg");
      expect(argv).toContain("-nostdin");
      expect(argv).toContain("-hide_banner");
      expect(valueAfter(argv, "-loglevel")).toBe("error");
      expect(valueAfter(argv, "-max_alloc")).toBe(String(MAX_ALLOC_BYTES));
      expect(valueAfter(argv, "-filter_threads")).toBe("1");
    }
  );

  test.each(ffmpegCommands)(
    "%s restricts every input to local files and real containers",
    (_, argv) => {
      const inputs = argv.flatMap((arg, index) =>
        arg === "-i" ? [index] : []
      );
      expect(inputs.length).toBeGreaterThan(0);
      let previous = 0;
      for (const index of inputs) {
        const options = argv.slice(previous, index);
        expect(valueAfter(options, "-protocol_whitelist")).toBe("file,pipe");
        expect(valueAfter(options, "-format_whitelist")).toBe(FORMAT_WHITELIST);
        expect(valueAfter(options, "-threads")).toBe("1");
        expect(argv[index + 1]).toStartWith(`file:${DIR}/`);
        previous = index + 2;
      }
    }
  );

  test.each(ffmpegCommands)(
    "%s writes only into the job directory or stdout",
    (_, argv) => {
      const outputs = argv.filter(
        (_arg, index) =>
          argv[index - 1] === "-1" && argv[index - 2] === "-map_metadata"
      );
      expect(outputs.length).toBeGreaterThan(0);
      for (const output of outputs) {
        expect(output === "pipe:1" || output.startsWith(`file:${DIR}/`)).toBe(
          true
        );
      }
    }
  );

  test("the demuxer allow-list leaves out playlists, lists, sequences and generators", () => {
    const allowed = FORMAT_WHITELIST.split(",");
    for (const banned of [
      "hls",
      "applehttp",
      "dash",
      "concat",
      "image2",
      "image2pipe",
      "lavfi",
      "data",
      "tee",
      "rtsp",
      "sdp",
      "rtp",
      "http",
    ]) {
      expect(allowed).not.toContain(banned);
    }
    expect(allowed).toEqual(
      expect.arrayContaining(["mov", "matroska", "mp3", "wav"])
    );
  });

  test("ffprobe gets the same input restrictions", () => {
    const argv = Result.getOrThrow(ffprobeCommand(DIR, INPUT));
    expect(argv[0]).toBe("ffprobe");
    expect(argv).toContain("-hide_banner");
    expect(valueAfter(argv, "-loglevel")).toBe("error");
    expect(valueAfter(argv, "-protocol_whitelist")).toBe("file,pipe");
    expect(valueAfter(argv, "-format_whitelist")).toBe(FORMAT_WHITELIST);
    expect(valueAfter(argv, "-threads")).toBe("1");
    expect(valueAfter(argv, "-max_alloc")).toBe(String(MAX_ALLOC_BYTES));
    expect(argv.at(-1)).toBe(`file:${INPUT}`);
  });

  test.each([
    ["a URL", "http://example.com/x.mp4"],
    ["a relative path", "input"],
    ["a sibling job", "/work/job-2/input"],
    ["an escape", `${DIR}/../job-2/input`],
    ["the job dir itself", DIR],
  ])("refuses %s as an input or output path", (_, path) => {
    expect(() => Result.getOrThrow(jobPath(DIR, path))).toThrow();
    expect(() => Result.getOrThrow(ffprobeCommand(DIR, path))).toThrow();
    expect(() =>
      Result.getOrThrow(ffmpegCommand(DIR, [{ path }], []))
    ).toThrow();
    expect(() =>
      Result.getOrThrow(
        ffmpegCommand(DIR, [{ path: INPUT }], [{ target: path, options: [] }])
      )
    ).toThrow();
  });
});

test("poppler refuses to write outside the job directory", () => {
  expect(() =>
    Result.getOrThrow(pdfPageCommand(DIR, INPUT, 1600, "/tmp/page"))
  ).toThrow();
});

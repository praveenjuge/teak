import { describe, expect, test } from "bun:test";
import { Glob } from "bun";

// Opening a video quit the released Mac app (SIGABRT in _AVKit_SwiftUI):
// SwiftUI's VideoPlayer needs AVKit's AVPlayerView, which a release build loads
// only when the app's own code names it. Debug builds don't crash, and CI has
// no release build to open a video in, so this reads the source instead.

/** Whether the Mac compiles what follows `#if <condition>`, and its `#else`. */
const onMac = (condition: string): { otherwise: boolean; taken: boolean } => {
  switch (condition.trim()) {
    case "os(macOS)":
      return { otherwise: false, taken: true };
    case "os(iOS)":
    case "!os(macOS)":
      return { otherwise: true, taken: false };
    default:
      return { otherwise: true, taken: true };
  }
};

/** The lines of a Swift file the Mac app compiles, as far as `#if` says. */
const macLines = (source: string): string[] => {
  const open: { otherwise: boolean; taken: boolean }[] = [];
  return source.split("\n").filter((line) => {
    const [, directive, condition = ""] =
      line.match(/^\s*#(if|elseif|else|endif)\b(.*)$/u) ?? [];
    if (directive === "if") {
      open.push(onMac(condition));
    } else if (directive === "endif") {
      open.pop();
    } else if (directive) {
      const last = open.at(-1);
      if (last) {
        const next =
          directive === "elseif"
            ? onMac(condition)
            : { otherwise: false, taken: true };
        last.taken = last.otherwise && next.taken;
        last.otherwise &&= next.otherwise;
      }
    }
    return !directive && open.every(({ taken }) => taken);
  });
};

const usesVideoPlayer = (source: string) =>
  macLines(source).some((line) =>
    /\bVideoPlayer(?:<[^(]*>)?(?:\.init)?\(/u.test(line)
  );

describe("video in the Mac app", () => {
  test("SwiftUI's VideoPlayer is never compiled for the Mac", async () => {
    const apple = new URL("..", import.meta.url).pathname;
    const found: string[] = [];
    let read = 0;
    for await (const path of new Glob("**/*.swift").scan(apple)) {
      read += 1;
      if (usesVideoPlayer(await Bun.file(apple + path).text())) {
        found.push(path);
      }
    }
    expect(read).toBeGreaterThan(0);
    expect(found).toEqual([]);
  });

  test.each([
    ["VideoPlayer(player: p)", true],
    ["VideoPlayer.init(player: p)", true],
    ["VideoPlayer<EmptyView>(player: p)", true],
    [
      "#if os(iOS)\nA()\n#elseif os(macOS)\nA()\n#else\nVideoPlayer(player: p)\n#endif",
      false,
    ],
    ["#if DEBUG\nA()\n#elseif os(iOS)\nVideoPlayer(player: p)\n#endif", false],
    [
      "#if DEBUG\nA()\n#elseif BETA\nA()\n#else\nVideoPlayer(player: p)\n#endif",
      true,
    ],
    ["#if os(iOS)\nVideoPlayer(player: p)\n#endif", false],
    ["#if os(macOS)\nA()\n#else\nVideoPlayer(player: p)\n#endif", false],
    [
      "#if os(macOS)\n#if DEBUG\nA()\n#else\nVideoPlayer(player: p)\n#endif\n#endif",
      true,
    ],
    ["#if os(macOS)\nA()\n#endif\nVideoPlayer(player: p)", true],
  ])("reads Swift's conditions: %j", (source, expected) => {
    expect(usesVideoPlayer(source)).toBe(expected);
  });
});

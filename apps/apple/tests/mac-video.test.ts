import { describe, expect, test } from "bun:test";
import { Glob } from "bun";

// Opening a video quit the released Mac app (SIGABRT in _AVKit_SwiftUI):
// SwiftUI's VideoPlayer needs AVKit's AVPlayerView, which a release build loads
// only when the app's own code names it. Debug builds don't crash, and CI has
// no release build to open a video in, so this reads the source instead.
describe("video in the Mac app", () => {
  test("SwiftUI's VideoPlayer is never compiled for the Mac", async () => {
    const app = new URL("../Teak/", import.meta.url).pathname;
    const onMac: string[] = [];
    for await (const path of new Glob("**/*.swift").scan(app)) {
      const source = await Bun.file(app + path).text();
      const withoutIosOnly = source.replaceAll(
        /#if os\(macOS\)[\s\S]*?#else[\s\S]*?#endif/gu,
        (block) => block.slice(0, block.indexOf("#else"))
      );
      if (/\bVideoPlayer\(/u.test(withoutIosOnly)) {
        onMac.push(path);
      }
    }
    expect(onMac).toEqual([]);
  });
});

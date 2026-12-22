import { describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { CaptureResult } from "posthog-js";
import {
  buildPostHogOptions,
  FEEDBACK_TAB_CSS,
  filterPostHogEvent,
  pageError,
  resolvePostHogToken,
} from "@/lib/posthog-config";
import { SHARE_TEXT_FIELDS, shareLibraryPath } from "@/lib/share/sharedContent";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}

const exception = (entries: Record<string, unknown>[]): CaptureResult => ({
  event: "$exception",
  properties: { $exception_list: entries },
  uuid: "event-1",
});

const frame = (filename: string) => ({
  stacktrace: { frames: [{ filename }] },
});

describe("web PostHog configuration", () => {
  test("reports only when TEAK_ANALYTICS_ENABLED is true", () => {
    expect(
      resolvePostHogToken({ analyticsEnabled: "true", token: " phc_own " })
    ).toBe("phc_own");
    for (const analyticsEnabled of [undefined, "", "false", "1", "yes"]) {
      expect(
        resolvePostHogToken({ analyticsEnabled, token: "phc_own" })
      ).toBeUndefined();
    }
    expect(
      resolvePostHogToken({ analyticsEnabled: "true", token: " " })
    ).toBeUndefined();
  });

  test("keeps the SDK lean and replays private", () => {
    const options = buildPostHogOptions();
    expect(options).toMatchObject({
      api_host: "/app/ingest",
      autocapture: false,
      capture_dead_clicks: false,
      capture_heatmaps: false,
      capture_pageview: "history_change",
      capture_performance: { network_timing: false, web_vitals: true },
      enable_recording_console_log: false,
      person_profiles: "identified_only",
      session_recording: {
        maskAllInputs: true,
        maskTextSelector: "*",
        recordBody: false,
        recordHeaders: false,
      },
    });
    expect(options.session_recording?.blockSelector).toContain("img");
  });

  test.each([
    ["a browser extension frame", [frame("chrome-extension://abc/inject.js")]],
    [
      "an injected video sniffer",
      [{ type: "TypeError", value: "window.videoSniffer is undefined" }],
    ],
    [
      "an extension removing the page's nodes",
      [
        {
          stacktrace: {
            frames: [
              {
                filename: "https://teakvault.com/app/assets/index-Bx1.js",
              },
            ],
          },
          type: "NotFoundError",
          value:
            "Failed to execute 'removeChild' on 'Node': The node to be removed is not a child of this node.",
        },
      ],
    ],
    ["a cross-origin script", [{ type: "Error", value: "Script error." }]],
    [
      "the ResizeObserver loop warning",
      [
        {
          type: "Error",
          value:
            "ResizeObserver loop completed with undelivered notifications.",
        },
      ],
    ],
  ])("drops exceptions from %s", (_name, entries) => {
    expect(filterPostHogEvent(exception(entries))).toBeNull();
  });

  test.each([
    ["no stack", []],
    [
      "a frame outside the app's chunks",
      [{ filename: "https://teakvault.com/app/sw.js" }],
    ],
  ])("keeps a removeChild NotFoundError with %s", (_name, frames) => {
    const entries = [
      {
        stacktrace: { frames },
        type: "NotFoundError",
        value:
          "Failed to execute 'removeChild' on 'Node': The node to be removed is not a child of this node.",
      },
    ];
    expect(filterPostHogEvent(exception(entries))).not.toBeNull();
  });

  test("keeps a browser-noise message that carries a stack", () => {
    const entries = [
      {
        ...frame("https://teakvault.com/app/assets/app-C2d.js"),
        type: "Error",
        value: "Script error.",
      },
    ];
    expect(filterPostHogEvent(exception(entries))).not.toBeNull();
  });

  test("an error event reports its error or message, not browser noise", () => {
    const error = new Error("boom");
    expect(pageError({ error, message: "Uncaught Error: boom" })).toBe(error);
    expect(pageError({ error: null, message: "boom" })).toBe("boom");
    expect(pageError({ error: null, message: "Script error." })).toBeNull();
    expect(
      pageError({
        error: undefined,
        message:
          "ResizeObserver loop completed with undelivered notifications.",
      })
    ).toBeNull();
  });

  test("keeps app exceptions and scrubs their messages", () => {
    const kept = filterPostHogEvent(
      exception([
        {
          ...frame("https://teakvault.com/app/assets/app-C2d.js"),
          type: "Error",
          value: "Save failed for owner@example.com",
        },
      ])
    );
    expect(kept).not.toBeNull();
    const [entry] = (kept?.properties.$exception_list ?? []) as {
      value: string;
    }[];
    expect(entry?.value).not.toContain("owner@example.com");
    expect(entry?.value).toContain("Save failed");
  });

  test("lowers the feedback tab in the stylesheet the SDK injects, keeping its own rules", () => {
    const style = document.createElement("style");
    style.textContent = ".ph-survey-widget-tab{position:fixed}";
    const prepared =
      buildPostHogOptions().prepare_external_dependency_stylesheet?.(style);
    expect(prepared).toBe(style);
    expect(prepared?.textContent).toBe(
      `.ph-survey-widget-tab{position:fixed}${FEEDBACK_TAB_CSS}`
    );
  });

  test("hides the feedback tab on phone widths, where it would cover card text", () => {
    const style = document.createElement("style");
    buildPostHogOptions().prepare_external_dependency_stylesheet?.(style);
    document.head.append(style);
    // happy-dom keeps an element's computed style across viewport changes,
    // so each width gets a fresh tab, as the SDK renders it.
    const tabAt = (width: number) => {
      globalThis.happyDOM.setViewport({ width, height: 844 });
      const tab = document.createElement("div");
      tab.className = "ph-survey-widget-tab";
      tab.setAttribute("style", "position:fixed;right:0;top:50%");
      document.body.append(tab);
      const { display } = getComputedStyle(tab);
      tab.remove();
      return display;
    };
    try {
      expect(tabAt(390)).toBe("none");
      expect(tabAt(767)).toBe("none");
      expect(tabAt(768)).not.toBe("none");
      expect(tabAt(1440)).not.toBe("none");
    } finally {
      style.remove();
      globalThis.happyDOM.setViewport({ width: 1024, height: 768 });
    }
  });

  test("asks the SDK to mask the search and shared text in page URLs and replays", () => {
    expect(buildPostHogOptions()).toMatchObject({
      custom_personal_data_properties: ["q", ...SHARE_TEXT_FIELDS],
      mask_personal_data_properties: true,
    });
  });

  test("masks text from the share sheet in page URLs", () => {
    const pageview: CaptureResult = {
      event: "$pageview",
      properties: {
        $current_url: `https://teakvault.com${shareLibraryPath({
          text: "reset link for jane",
          title: "Private note",
          url: "https://example.com/reset?token=fake-token-123",
        })}`,
      },
      $set_once: {
        $initial_current_url:
          "https://teakvault.com/app/?compose=1&text=private+note",
      },
      uuid: "event-4",
    };
    const sent = filterPostHogEvent(pageview);
    const urls = [
      sent?.properties.$current_url,
      sent?.$set_once?.$initial_current_url,
    ].map(String);
    for (const field of SHARE_TEXT_FIELDS) {
      expect(new URL(urls[0] ?? "").searchParams.get(field)).toBe("<MASKED>");
    }
    expect(urls.join(" ")).not.toMatch(/jane|Private|private|fake-token/u);
    expect(new URL(urls[0] ?? "").pathname).toBe("/app/");
  });

  test("masks search text in page and referrer URLs", () => {
    const search: CaptureResult = {
      event: "search_performed",
      properties: {
        $current_url: "https://teakvault.com/app/?q=tax+returns&sort=newest",
        $referrer: "https://teakvault.com/app/?q=private+notes",
        zero_result: false,
      },
      $set_once: { $initial_current_url: "https://teakvault.com/app/?q=x" },
      uuid: "event-3",
    };
    const sent = filterPostHogEvent(search);
    const urls = [
      sent?.properties.$current_url,
      sent?.properties.$referrer,
      sent?.$set_once?.$initial_current_url,
    ].map(String);
    for (const url of urls) {
      expect(new URL(url).searchParams.get("q")).toBe("<MASKED>");
    }
    expect(urls.join(" ")).not.toMatch(/tax|private/u);
    expect(new URL(urls[0] ?? "").searchParams.get("sort")).toBe("newest");
    expect(sent?.properties.zero_result).toBe(false);
  });

  test("passes non-exception events through untouched", () => {
    const pageview: CaptureResult = {
      event: "$pageview",
      properties: { $current_url: "https://teakvault.com/app/" },
      uuid: "event-2",
    };
    expect(filterPostHogEvent(pageview)).toBe(pageview);
  });
});

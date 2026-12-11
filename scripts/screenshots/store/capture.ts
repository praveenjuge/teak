import path from "node:path";
import { Console, Effect, FileSystem, Schema } from "effect";
import { runScript } from "../../lib/runtime.ts";
import { exec, execText, failed, screenshotScript } from "../lib.ts";
import { STORES, type StoreId } from "./shots.ts";

const root = path.resolve(import.meta.dir, "../../..");
const IPHONE_BUNDLE = "com.praveenjuge.teak";

const json = <A>(schema: Schema.Decoder<A>, text: string, what: string) =>
  Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(text).pipe(
    Effect.mapError((error) => failed(`${what}: ${error.message}`))
  );

const SimulatorList = Schema.Struct({
  devices: Schema.Record(
    Schema.String,
    Schema.Array(Schema.Struct({ name: Schema.String, udid: Schema.String }))
  ),
});

const simulatorUdid = Effect.fnUntraced(function* (store: StoreId) {
  const wanted =
    process.env.TEAK_STORE_SIMULATOR ??
    STORES[store].simulator ??
    "iPhone 17 Pro Max";
  const list = yield* json(
    SimulatorList,
    yield* execText(["xcrun", "simctl", "list", "devices", "booted", "-j"]),
    "simctl list"
  );
  const device = Object.values(list.devices)
    .flat()
    .find((d) => d.udid === wanted || d.name === wanted);
  if (!device) {
    return yield* failed(`Boot the "${wanted}" simulator first.`);
  }
  return device.udid;
});

const adb = () =>
  process.env.ANDROID_HOME
    ? path.join(process.env.ANDROID_HOME, "platform-tools/adb")
    : "adb";

const demo = (command: string, extras: Record<string, string> = {}) => [
  adb(),
  "shell",
  "am",
  "broadcast",
  "-a",
  "com.android.systemui.demo",
  "-e",
  "command",
  command,
  ...Object.entries(extras).flatMap(([k, v]) => ["-e", k, v]),
];

const prepare = Effect.fn("prepareStatusBar")(function* (store: StoreId) {
  if (STORES[store].simulator) {
    const udid = yield* simulatorUdid(store);
    // A 12-hour clock shows "9:41" rather than "09:41". It applies after the
    // simulator restarts, so the first prepare reboots it.
    const defaults = ["xcrun", "simctl", "spawn", udid, "defaults"];
    const global = yield* execText([...defaults, "read", "-g"]);
    if (
      /AppleICUForce24HourTime = 1/.test(global) ||
      !/AppleICUForce12HourTime = 1/.test(global)
    ) {
      yield* exec([
        ...defaults,
        "write",
        "-g",
        "AppleICUForce12HourTime",
        "-bool",
        "true",
      ]);
      yield* exec([
        ...defaults,
        "write",
        "-g",
        "AppleICUForce24HourTime",
        "-bool",
        "false",
      ]);
      yield* exec(["xcrun", "simctl", "shutdown", udid]);
      yield* exec(["xcrun", "simctl", "boot", udid]);
      yield* exec(["xcrun", "simctl", "bootstatus", udid]);
    }
    yield* exec([
      "xcrun",
      "simctl",
      "status_bar",
      udid,
      "override",
      "--time",
      "9:41",
      "--dataNetwork",
      "wifi",
      "--wifiMode",
      "active",
      "--wifiBars",
      "3",
      "--cellularMode",
      "active",
      "--cellularBars",
      "4",
      "--batteryState",
      "discharging",
      "--batteryLevel",
      "100",
    ]);
  } else if (store === "android") {
    yield* exec([
      adb(),
      "shell",
      "settings",
      "put",
      "global",
      "sysui_demo_allowed",
      "1",
    ]);
    yield* exec(demo("enter"));
    // SystemUI drops commands sent before it finishes entering demo mode.
    yield* Effect.sleep("500 millis");
    for (const step of [
      demo("clock", { hhmm: "0941" }),
      demo("battery", { level: "100", plugged: "false" }),
      demo("network", { wifi: "show", level: "4", fully: "true" }),
      demo("network", { mobile: "hide" }),
      demo("notifications", { visible: "false" }),
    ]) {
      yield* exec(step);
    }
  } else {
    return yield* failed("Only simulator and Android stores need preparing.");
  }
  yield* Console.log(`Clean status bar set for ${store}.`);
});

const macWindow = Effect.fnUntraced(function* (store: StoreId, argv: string[]) {
  const flag = (name: string, fallback: string) => {
    const index = argv.indexOf(name);
    return index >= 0 ? (argv[index + 1] ?? fallback) : fallback;
  };
  const window = STORES[store].window ?? { app: "Teak", title: "Home" };
  const owner = flag("--app", window.app);
  const title = flag("--window", window.title);
  const script = `function run([owner, title]) { ObjC.import("CoreGraphics"); return JSON.stringify(ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo($.kCGWindowListOptionAll, 0))).filter((w) => w.kCGWindowOwnerName === owner && w.kCGWindowName === title).map((w) => w.kCGWindowNumber)); }`;
  const ids = yield* json(
    Schema.Array(Schema.Number),
    yield* execText([
      "osascript",
      "-l",
      "JavaScript",
      "-e",
      script,
      owner,
      title,
    ]),
    "window list"
  );
  if (!ids[0]) {
    return yield* failed(`Open the "${title}" window of ${owner} first.`);
  }
  return ids[0];
});

const capture = Effect.fn("capture")(function* (
  store: StoreId,
  name: string,
  argv: string[]
) {
  const fs = yield* FileSystem.FileSystem;
  const dir = path.join(root, STORES[store].sourceDir);
  yield* fs.makeDirectory(dir, { recursive: true });
  const file = path.join(dir, `${name}.png`);
  if (store === "android") {
    yield* fs.writeFile(
      file,
      yield* exec([adb(), "exec-out", "screencap", "-p"])
    );
  } else if (STORES[store].window) {
    // asc's macOS capture needs the window in front of everything; capturing
    // by window ID works in the background, even on another Space. Raycast
    // draws its window only while it is open, so open the command first.
    const id = yield* macWindow(store, argv);
    yield* exec(["screencapture", "-x", "-o", `-l${id}`, file]);
  } else if (argv.includes("--as-is")) {
    // asc brings Teak to the front first, which closes a share sheet or any
    // other app's screen; this takes the screen exactly as it is.
    yield* exec([
      "xcrun",
      "simctl",
      "io",
      yield* simulatorUdid(store),
      "screenshot",
      file,
    ]);
  } else {
    const receipt = yield* json(
      Schema.Struct({ path: Schema.String }),
      yield* execText([
        "asc",
        "screenshots",
        "capture",
        "--bundle-id",
        IPHONE_BUNDLE,
        "--name",
        name,
        "--output-dir",
        dir,
        "--udid",
        yield* simulatorUdid(store),
      ]),
      "asc screenshots capture"
    );
    if (path.resolve(receipt.path) !== file) {
      yield* fs.rename(receipt.path, file);
    }
  }
  yield* Console.log(`Captured ${path.relative(root, file)}`);
});

const main = Effect.fnUntraced(function* (argv: string[]) {
  const [first, second] = argv;
  if (first === "prepare") {
    return yield* prepare(second as StoreId);
  }
  if (first && first in STORES && second) {
    return yield* capture(first as StoreId, second, argv);
  }
  return yield* failed(
    `Usage: capture.ts prepare <store> | <store> <name>, where store is ${Object.keys(STORES).join(", ")}`
  );
});

if (import.meta.main) {
  runScript(screenshotScript(main(process.argv.slice(2))));
}

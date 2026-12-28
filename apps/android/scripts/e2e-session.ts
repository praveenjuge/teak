import { EMULATOR_CLIENT_ID } from "../../../scripts/dev/local-stack/config.ts";
import {
  createSession,
  type E2eSession,
  loopbackUrl,
} from "../../../scripts/lib/e2e-session.ts";

export const DEBUG_PACKAGE = "com.praveenjuge.teak.debug";
const LAUNCH_PATH = "files/e2e/launch.json";

export const reversePorts = (ports: Record<string, unknown>): number[] =>
  ["teakApi", "emulator", "backendWorker", "web"]
    .map((key) => ports[key])
    .filter((port): port is number => typeof port === "number");

export const launchFile = (session: E2eSession) => {
  for (const url of [session.urls.edgeApiUrl, session.urls.emulatorOrigin]) {
    loopbackUrl("/", url);
  }
  return {
    appApiUrl: session.urls.edgeApiUrl,
    workosUrl: session.urls.emulatorOrigin,
    clientId: EMULATOR_CLIENT_ID,
    session: Buffer.from(JSON.stringify(session.response)).toString("base64"),
  };
};

const adb = (args: string[], input?: string) => {
  const result = Bun.spawnSync(["adb", ...args], {
    stdin: input === undefined ? "ignore" : Buffer.from(input),
  });
  if (result.exitCode !== 0) {
    throw new Error(
      `adb ${args.join(" ")} failed: ${result.stderr.toString().trim()}`
    );
  }
  return result.stdout.toString();
};

if (import.meta.main) {
  const session = await createSession("android");
  for (const port of reversePorts({ ...session.stack.ports })) {
    adb(["reverse", `tcp:${port}`, `tcp:${port}`]);
  }
  adb(["shell", "am", "force-stop", DEBUG_PACKAGE]);
  adb(
    [
      "shell",
      "run-as",
      DEBUG_PACKAGE,
      "sh",
      "-c",
      `'mkdir -p files/e2e && cat > ${LAUNCH_PATH}'`,
    ],
    JSON.stringify(launchFile(session))
  );
  adb(["shell", "monkey", "-p", DEBUG_PACKAGE, "1"]);
  console.log(
    JSON.stringify({
      email: session.email,
      workosUserId: session.response.user.id,
    })
  );
}

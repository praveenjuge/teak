import { expect, test } from "bun:test";
import { launchFile } from "../scripts/e2e-session";

const session = (edgeApiUrl: string, emulatorOrigin: string) =>
  ({
    email: "e2e-android@example.org",
    response: { access_token: "a", user: { id: "user_1" } },
    urls: {
      appOrigin: "http://localhost:4600",
      edgeApiUrl,
      emulatorOrigin,
    },
  }) as unknown as Parameters<typeof launchFile>[0];

test("points the app only at a stack on this machine", () => {
  const file = launchFile(
    session("http://localhost:4615/api", "http://localhost:4620")
  );
  expect(file.appApiUrl).toBe("http://localhost:4615/api");
  expect(JSON.parse(Buffer.from(file.session, "base64").toString())).toEqual({
    access_token: "a",
    user: { id: "user_1" },
  });
  expect(() =>
    launchFile(session("https://teakvault.com/api", "http://localhost:4620"))
  ).toThrow("The E2E emulator must run on this machine");
});

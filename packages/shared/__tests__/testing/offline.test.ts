import { expect, test } from "bun:test";
import http from "node:http";
import { request } from "node:https";
import net from "node:net";
import { serve } from "bun";
import { isLocalHost, takeRefused } from "../../testing/offline";

const ways: [string, () => unknown][] = [
  ["fetch", () => fetch("https://example.com/page")],
  ["a WebSocket", () => new WebSocket("wss://example.com")],
  ["node:http", () => http.get("http://example.com")],
  ["node:http options", () => http.request({ host: "example.com:80" })],
  ["a named node:https import", () => request("https://example.com")],
  ["a socket", () => net.connect(443, "example.com")],
];

test.each(ways)("%s can't leave this machine", async (_name, send) => {
  // As an app does that swallows its failures: the refusal is still known, and
  // fails the test unless it is taken, as here.
  let refusal: unknown;
  try {
    await send();
  } catch (error) {
    refusal = error;
  }
  expect(String(refusal)).toContain("Unit tests can't reach");
  expect(takeRefused().join()).toContain("example.com");
});

test("a server on this machine answers", async () => {
  using server = serve({ port: 0, fetch: () => new Response("here") });
  expect(await (await fetch(server.url)).text()).toBe("here");
  expect(await (await fetch("data:,inline")).text()).toBe("inline");
  expect(takeRefused()).toEqual([]);
});

test.each([
  ["localhost", true],
  ["api.localhost", true],
  ["127.0.0.1", true],
  ["[::1]", true],
  ["::", true],
  ["::ffff:127.0.0.1", true],
  ["127.0.0.1.example.com", false],
  ["localhost.example.com", false],
  ["10.0.0.1", false],
])("%s is on this machine: %p", (host, local) => {
  expect(isLocalHost(host)).toBe(local);
});

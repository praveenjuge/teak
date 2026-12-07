import { describe, expect, mock, test } from "bun:test";

mock.module("cloudflare:workers", () => ({
  env: {},
  waitUntil: () => undefined,
}));
const { clientDisconnected } = await import("../errorReport");

const request = (aborted: boolean) => {
  const controller = new AbortController();
  if (aborted) {
    controller.abort();
  }
  return new Request("https://app.teak.test/_serverFn/x", {
    signal: controller.signal,
  });
};

describe("a failed request", () => {
  test("is the browser going away when the request was aborted", () => {
    expect(clientDisconnected(new Error("boom"), request(true))).toBe(true);
  });

  test("is the browser going away when it failed with an AbortError", () => {
    const error = new DOMException("The client has disconnected", "AbortError");
    expect(clientDisconnected(error, request(false))).toBe(true);
  });

  test("is a real failure otherwise", () => {
    expect(clientDisconnected(new Error("boom"), request(false))).toBe(false);
    expect(clientDisconnected("boom", request(false))).toBe(false);
  });
});

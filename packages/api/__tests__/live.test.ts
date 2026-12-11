import { describe, expect, test } from "bun:test";
import { liveProtocols, liveTokenOf, liveUrl } from "../src/live";

describe("live socket helpers", () => {
  test("the socket URL sits under the API base, on ws or wss", () => {
    expect(liveUrl("https://api.teakvault.com/api")).toBe(
      "wss://api.teakvault.com/api/app/live"
    );
    expect(liveUrl("http://localhost:4102/api/")).toBe(
      "ws://localhost:4102/api/app/live"
    );
  });

  test("the credential travels as a subprotocol and reads back", () => {
    const header = liveProtocols("a.b-c_d").join(", ");
    expect(header).toBe("teak-live, teak-auth.a.b-c_d");
    expect(liveTokenOf(header)).toBe("a.b-c_d");
    expect(liveTokenOf("teak-live")).toBeNull();
    expect(liveTokenOf("teak-live, teak-auth.")).toBeNull();
    expect(liveTokenOf(null)).toBeNull();
  });
});

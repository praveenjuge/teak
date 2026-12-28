import { afterEach, describe, expect, mock, test } from "bun:test";
import {
  captureClientException,
  configureClientTelemetry,
  resetClientTelemetry,
} from "../../telemetry/clientTelemetry";

afterEach(() => {
  resetClientTelemetry();
});

describe("client telemetry adapter", () => {
  test("drops unsafe attribute keys and isolates capture failures", () => {
    const captureException = mock();
    configureClientTelemetry({ captureException });
    const error = new Error("boom");
    captureClientException(error, { "card.type": "link", "unsafe key": "x" });
    expect(captureException).toHaveBeenCalledWith(error, {
      "card.type": "link",
      "error.class": "UnknownError",
    });

    configureClientTelemetry({
      captureException: () => {
        throw new Error("capture failed");
      },
    });
    expect(() => captureClientException(error)).not.toThrow();
  });
});

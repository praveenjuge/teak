import type { TelemetryAttributes } from "./telemetry";
import {
  ignoreTelemetryError,
  normalizeErrorClass,
  normalizeTelemetryAttributes,
} from "./telemetry";

export interface ClientTelemetryRecorder {
  captureException?: (error: unknown, attributes: TelemetryAttributes) => void;
}

let activeRecorder: ClientTelemetryRecorder = {};

export const configureClientTelemetry = (
  recorder: ClientTelemetryRecorder
): void => {
  activeRecorder = recorder;
};

export const resetClientTelemetry = (): void => {
  activeRecorder = {};
};

export const captureClientException = (
  error: unknown,
  attributes: TelemetryAttributes = {}
): void => {
  if (!activeRecorder.captureException) {
    return;
  }
  ignoreTelemetryError(() => {
    activeRecorder.captureException?.(error, {
      ...normalizeTelemetryAttributes(attributes),
      "error.class": normalizeErrorClass(error),
    });
  });
};

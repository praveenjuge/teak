import { describe, expect, test } from "bun:test";
import { slotPorts, stackPorts } from "../worktree-env.ts";
import { backendWorkerOrigin, edgeApiUrl, stackUrls } from "./config.ts";

describe("stack ports", () => {
  test("every origin the E2E stack serves is on a port its slot reserves", () => {
    const ports = slotPorts(3);
    const reserved = stackPorts(ports);
    const origins = [
      ...Object.values(stackUrls(ports)),
      backendWorkerOrigin(ports),
      edgeApiUrl(ports),
    ];
    for (const origin of origins) {
      expect(reserved).toContain(Number(new URL(origin).port));
    }
  });

  test("the apps' edge proxy is the backend on the host it answers the API for", () => {
    const ports = slotPorts(3);
    const edge = new URL(edgeApiUrl(ports));
    expect(edge.port).toBe(new URL(backendWorkerOrigin(ports)).port);
    expect(edge.hostname).toBe(new URL(stackUrls(ports).appOrigin).hostname);
    expect(edge.pathname).toBe("/api");
  });
});

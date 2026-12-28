import { AppBridge } from "@modelcontextprotocol/ext-apps/app-bridge";
import { describe, expect, it } from "@teak/shared/testing/effectTest";
import { Effect, Fiber } from "effect";
import { HostBridge, type ToolResult } from "../bridge";

type Listener = (event: { data: unknown; source: unknown }) => void;

const connectToSdkHost = Effect.fnUntraced(function* () {
  const listeners: Listener[] = [];
  const hostWindow = {
    postMessage: (message: unknown) => {
      queueMicrotask(() => transport.onmessage?.(message as never));
    },
  };
  const transport: {
    close: () => Promise<void>;
    onclose?: () => void;
    onerror?: (error: Error) => void;
    onmessage?: (message: never) => void;
    send: (message: unknown) => Promise<void>;
    start: () => Promise<void>;
  } = {
    close: () => Promise.resolve(),
    send: (message) => {
      queueMicrotask(() => {
        for (const listener of listeners) {
          listener({ data: message, source: hostWindow });
        }
      });
      return Promise.resolve();
    },
    start: () => Promise.resolve(),
  };

  const host = new AppBridge(
    null,
    { name: "test-host", version: "1.0.0" },
    { openLinks: {} },
    {
      hostContext: {
        locale: "de-DE",
        theme: "dark",
        toolInfo: {
          tool: {
            inputSchema: { type: "object" },
            name: "teak_v1_search_cards",
          },
        },
      },
    }
  );
  const opened: string[] = [];
  host.onopenlink = ({ url }) => {
    opened.push(url);
    return Promise.resolve({});
  };
  const sizes: unknown[] = [];
  host.onsizechange = (size) => {
    sizes.push(size);
  };
  let initialized = false;
  host.oninitialized = () => {
    initialized = true;
  };
  yield* Effect.promise(() => host.connect(transport as never));

  const inputs: unknown[] = [];
  const results: ToolResult[] = [];
  const contexts: unknown[] = [];
  const bridge = new HostBridge(
    hostWindow,
    {
      addEventListener: (_type, listener) => listeners.push(listener),
      removeEventListener: (_type, listener) =>
        listeners.splice(listeners.indexOf(listener), 1),
    },
    {
      onHostContextChanged: (context) => contexts.push(context),
      onToolInput: (input) => inputs.push(input),
      onToolResult: (result) => results.push(result),
    }
  );
  const context = yield* bridge.connect({ name: "Teak", version: "1.0.0" });
  return {
    bridge,
    context,
    contexts,
    host,
    initialized: () => initialized,
    inputs,
    opened,
    results,
    sizes,
  };
});

const flush = Effect.promise(() => Bun.sleep(0));

describe("HostBridge against the MCP Apps SDK host", () => {
  it.live("completes the handshake and receives the host context", () =>
    Effect.gen(function* () {
      const { context, initialized } = yield* connectToSdkHost();
      yield* flush;
      expect(context?.locale).toBe("de-DE");
      expect(context?.theme).toBe("dark");
      expect(context?.toolInfo?.tool?.name).toBe("teak_v1_search_cards");
      expect(initialized()).toBe(true);
    })
  );

  it.live("receives tool input and the tool result", () =>
    Effect.gen(function* () {
      const { host, inputs, results } = yield* connectToSdkHost();
      yield* Effect.promise(() =>
        host.sendToolInput({ arguments: { q: "fonts" } })
      );
      yield* Effect.promise(() =>
        host.sendToolResult({
          content: [{ text: "Fetched 1 card", type: "text" }],
          structuredContent: { items: [{ id: "c1", type: "link" }] },
        })
      );
      yield* flush;
      expect(inputs).toEqual([{ q: "fonts" }]);
      expect(results[0]?.structuredContent).toEqual({
        items: [{ id: "c1", type: "link" }],
      });
    })
  );

  it.live("follows host context changes", () =>
    Effect.gen(function* () {
      const { contexts, host } = yield* connectToSdkHost();
      yield* Effect.promise(() =>
        Promise.resolve(host.sendHostContextChange({ theme: "light" }))
      );
      yield* flush;
      expect(contexts.at(-1)).toMatchObject({
        locale: "de-DE",
        theme: "light",
      });
    })
  );

  it.live("asks the host to open a link and reports its size", () =>
    Effect.gen(function* () {
      const { bridge, opened, sizes } = yield* connectToSdkHost();
      yield* bridge.openLink("https://teakvault.com/app/?card=c1");
      bridge.sendSizeChanged({ height: 320, width: 600 });
      yield* flush;
      expect(opened).toEqual(["https://teakvault.com/app/?card=c1"]);
      expect(sizes).toEqual([{ height: 320, width: 600 }]);
    })
  );
});

describe("HostBridge", () => {
  it.live("ignores messages from anything but the host window", () =>
    Effect.gen(function* () {
      const listeners: Listener[] = [];
      const posted: unknown[] = [];
      const hostWindow = {
        postMessage: (message: unknown) => posted.push(message),
      };
      const results: unknown[] = [];
      const bridge = new HostBridge(
        hostWindow,
        {
          addEventListener: (_type, listener) => listeners.push(listener),
          removeEventListener: (_type, listener) =>
            listeners.splice(listeners.indexOf(listener), 1),
        },
        { onToolResult: (result) => results.push(result) }
      );
      const connecting = yield* Effect.forkChild(
        bridge.connect({ name: "Teak", version: "1.0.0" }),
        { startImmediately: true }
      );
      for (const listener of listeners) {
        listener({
          data: {
            jsonrpc: "2.0",
            method: "ui/notifications/tool-result",
            params: { structuredContent: {} },
          },
          source: {},
        });
      }
      expect(results).toEqual([]);
      expect(posted[0]).toMatchObject({ method: "ui/initialize" });
      yield* Fiber.interrupt(connecting);
      expect(listeners).toHaveLength(0);
    })
  );
});

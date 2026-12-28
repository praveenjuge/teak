/**
 * Preloaded by every workspace's `bun test` (its bunfig.toml): a request to
 * anywhere but this machine is refused, and the test that sent it fails, even
 * if the code under test swallows the refusal. A test that reaches the
 * internet passes or fails with someone else's server.
 */
import { afterAll, afterEach } from "bun:test";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import tls from "node:tls";

const LOCAL =
  /^(?:localhost|.+\.localhost|127(?:\.\d+){3}|0\.0\.0\.0|\[?::1?\]?|\[?::ffff:127(?:\.\d+){3}\]?)$/i;

export const isLocalHost = (host: string): boolean => LOCAL.test(host);

let refused: string[] = [];

/** Takes what was refused so far, for the tests of this file. */
export const takeRefused = (): string[] => {
  const taken = refused;
  refused = [];
  return taken;
};

const message = (targets: readonly string[]) =>
  `Unit tests can't reach ${targets.join(", ")}. Answer the request in the test, or serve it from localhost.`;

const refusal = (target: string): Error => {
  refused.push(target);
  return new Error(message([target]));
};

/** The address if it's on the internet; undefined for blob:, data: and local. */
const remote = (input: unknown): string | undefined => {
  const address =
    input instanceof Request
      ? input.url
      : String((input as URL | string) ?? "");
  const url = URL.canParse(address) ? new URL(address) : undefined;
  return url &&
    /^(?:https?|wss?):$/.test(url.protocol) &&
    !isLocalHost(url.hostname)
    ? url.origin
    : undefined;
};

const realFetch = globalThis.fetch;
globalThis.fetch = Object.assign(
  (...args: Parameters<typeof fetch>) => {
    const target = remote(args[0]);
    if (target) {
      throw refusal(target);
    }
    return realFetch(...args);
  },
  { preconnect: realFetch.preconnect }
);

const RealWebSocket = globalThis.WebSocket;
globalThis.WebSocket = new Proxy(RealWebSocket, {
  construct: (target, args, newTarget) => {
    const address = remote(args[0]);
    if (address) {
      throw refusal(address);
    }
    return Reflect.construct(target, args, newTarget);
  },
});

/** The host Node's `request` and `connect` were asked for, in any of their forms. */
const hostOf = (args: readonly unknown[]): string | undefined => {
  for (const arg of args.flat()) {
    if (arg instanceof URL) {
      return arg.hostname;
    }
    if (typeof arg === "string") {
      return URL.canParse(arg) ? new URL(arg).hostname : arg;
    }
    if (typeof arg === "object" && arg !== null) {
      const { host, hostname } = arg as { host?: string; hostname?: string };
      return hostname ?? host?.replace(/^([^:]+):\d+$/, "$1");
    }
  }
};

const guard = (owner: object, name: string) => {
  const real = Reflect.get(owner, name) as (...args: unknown[]) => unknown;
  Reflect.set(owner, name, function (this: unknown, ...args: unknown[]) {
    const host = hostOf(args);
    if (host && !isLocalHost(host)) {
      throw refusal(host);
    }
    return Reflect.apply(real, this, args);
  });
};
for (const module of [http, https]) {
  guard(module, "request");
  guard(module, "get");
}
guard(net.Socket.prototype, "connect");
guard(tls, "connect");

const failIfRefused = () => {
  const targets = takeRefused();
  if (targets.length > 0) {
    throw new Error(message([...new Set(targets)]));
  }
};
afterEach(failIfRefused);
afterAll(failIfRefused);

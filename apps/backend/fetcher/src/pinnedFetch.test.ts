import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
} from "../../../../packages/shared/testing/effectTest";
import { createPinnedFetch, pinnedAttempts } from "./pinnedFetch";

describe("pinnedFetch", () => {
  it("connects to each checked address while naming the original host", () => {
    expect(
      pinnedAttempts("https://example.com/a/b?c=1#frag", [
        "2606:2800:220:1:248:1893:25c8:1946",
        "93.184.216.34",
      ])
    ).toEqual([
      {
        host: "example.com",
        serverName: "example.com",
        target: "https://93.184.216.34/a/b?c=1",
      },
      {
        host: "example.com",
        serverName: "example.com",
        target: "https://[2606:2800:220:1:248:1893:25c8:1946]/a/b?c=1",
      },
    ]);
  });
});

// The rest drives Bun's real fetch against a local TLS server whose
// certificate names only `pinned.test`, a name that never resolves.
const openssl = Bun.which("openssl");

const run = (args: string[], cwd: string) => {
  const result = Bun.spawnSync([openssl as string, ...args], { cwd });
  if (result.exitCode !== 0) {
    throw new Error(result.stderr.toString());
  }
};

const makeCertificates = (dir: string) => {
  writeFileSync(
    join(dir, "ca.cnf"),
    "[req]\ndistinguished_name=dn\nprompt=no\n[dn]\nCN=Pinned Test CA\n[ext]\nbasicConstraints=critical,CA:TRUE\nkeyUsage=critical,keyCertSign\n"
  );
  writeFileSync(
    join(dir, "leaf.ext"),
    "basicConstraints=CA:FALSE\nextendedKeyUsage=serverAuth\nsubjectAltName=DNS:pinned.test\n"
  );
  run(
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-days",
      "1",
      "-config",
      "ca.cnf",
      "-extensions",
      "ext",
      "-keyout",
      "ca.key",
      "-out",
      "ca.pem",
    ],
    dir
  );
  run(
    [
      "req",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-subj",
      "/CN=pinned.test",
      "-keyout",
      "leaf.key",
      "-out",
      "leaf.csr",
    ],
    dir
  );
  run(
    [
      "x509",
      "-req",
      "-in",
      "leaf.csr",
      "-CA",
      "ca.pem",
      "-CAkey",
      "ca.key",
      "-CAcreateserial",
      "-days",
      "1",
      "-extfile",
      "leaf.ext",
      "-out",
      "leaf.pem",
    ],
    dir
  );
  const read = (name: string) => readFileSync(join(dir, name), "utf8");
  return { ca: read("ca.pem"), cert: read("leaf.pem"), key: read("leaf.key") };
};

describe.skipIf(!openssl)("pinnedFetch over the network", () => {
  let dir = "";
  let ca = "";
  let tlsServer: ReturnType<typeof Bun.serve>;

  const echo = (request: Request) => {
    const url = new URL(request.url);
    if (url.pathname === "/redirect") {
      return new Response("moved", {
        headers: { location: "/elsewhere" },
        status: 302,
      });
    }
    return Response.json({
      host: request.headers.get("host"),
      path: `${url.pathname}${url.search}`,
    });
  };

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "teak-pinned-"));
    const certificates = makeCertificates(dir);
    ca = certificates.ca;
    tlsServer = Bun.serve({
      fetch: echo,
      hostname: "127.0.0.1",
      port: 0,
      tls: { cert: certificates.cert, key: certificates.key },
    });
  });

  afterAll(() => {
    tlsServer?.stop(true);
    if (dir) {
      rmSync(dir, { force: true, recursive: true });
    }
  });

  const get = (url: string, addresses: string[], init: RequestInit = {}) =>
    Effect.tryPromise(() => createPinnedFetch({ ca })(url, addresses, init));

  it.live(
    "connects to the checked address and verifies the certificate against the hostname",
    () =>
      Effect.gen(function* () {
        const response = yield* get(
          `https://pinned.test:${tlsServer.port}/page?q=1`,
          ["127.0.0.1"],
          { headers: { host: "attacker.example", "user-agent": "teak" } }
        );
        expect(response.status).toBe(200);
        expect(yield* Effect.promise(() => response.json())).toEqual({
          host: `pinned.test:${tlsServer.port}`,
          path: "/page?q=1",
        });
      })
  );

  it.live("rejects a certificate that does not name the URL's host", () =>
    Effect.gen(function* () {
      yield* Effect.flip(
        get(`https://other.test:${tlsServer.port}/`, ["127.0.0.1"])
      );
    })
  );

  const probe = Effect.fnUntraced(function* (
    variables: Record<string, string>,
    url: string,
    trustTestCa: boolean
  ) {
    const child = Bun.spawn(
      [
        process.execPath,
        join(import.meta.dir, "pinnedFetch.probe.ts"),
        url,
        "127.0.0.1",
        ...(trustTestCa ? [join(dir, "ca.pem")] : []),
      ],
      { env: { ...process.env, ...variables }, stderr: "pipe", stdout: "pipe" }
    );
    const output = yield* Effect.promise(() =>
      new Response(child.stdout).text()
    );
    yield* Effect.promise(() => child.exited);
    return output.trim();
  });

  it.live("keeps verifying when NODE_TLS_REJECT_UNAUTHORIZED is 0", () =>
    Effect.gen(function* () {
      const insecure = { NODE_TLS_REJECT_UNAUTHORIZED: "0" };
      const pinned = `https://pinned.test:${tlsServer.port}/`;
      expect(yield* probe(insecure, pinned, true)).toBe("200");
      expect(
        yield* probe(insecure, `https://other.test:${tlsServer.port}/`, true)
      ).toBe("rejected");
      expect(yield* probe(insecure, pinned, false)).toBe("rejected");
    })
  );

  it.live("ignores the proxy environment", () =>
    Effect.gen(function* () {
      const deadProxy = {
        HTTPS_PROXY: "http://127.0.0.1:1",
        NO_PROXY: "",
        https_proxy: "http://127.0.0.1:1",
        no_proxy: "",
      };
      expect(
        yield* probe(deadProxy, `https://pinned.test:${tlsServer.port}/`, true)
      ).toBe("200");
    })
  );

  it.live("returns a redirect unfollowed, even when asked to follow it", () =>
    Effect.gen(function* () {
      const response = yield* get(
        `https://pinned.test:${tlsServer.port}/redirect`,
        ["127.0.0.1"],
        { redirect: "follow" }
      );
      expect(response.status).toBe(302);
      expect(response.headers.get("location")).toBe("/elsewhere");
    })
  );

  it.live(
    "tries the next checked address when one refuses the connection",
    () =>
      Effect.gen(function* () {
        // Nothing listens on 127.0.0.2; the server is bound to 127.0.0.1.
        const response = yield* get(`https://pinned.test:${tlsServer.port}/`, [
          "127.0.0.2",
          "127.0.0.1",
        ]);
        expect(response.status).toBe(200);
      })
  );

  it.live(
    "tries only the first address for a method that is not idempotent",
    () =>
      Effect.gen(function* () {
        yield* Effect.flip(
          get(
            `https://pinned.test:${tlsServer.port}/`,
            ["127.0.0.2", "127.0.0.1"],
            {
              method: "POST",
            }
          )
        );
      })
  );
});

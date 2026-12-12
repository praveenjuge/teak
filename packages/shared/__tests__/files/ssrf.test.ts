import { describe, expect, test } from "bun:test";
import {
  assertUrlStructureSafe,
  detectIpVersion,
  isBlockedIp,
  SsrfError,
} from "../../files/ssrf";

describe("isBlockedIp", () => {
  test("blocks IPv4 loopback", () => {
    expect(isBlockedIp("127.0.0.1")).toBe(true);
    expect(isBlockedIp("127.255.255.254")).toBe(true);
  });

  test("blocks IPv4 private ranges", () => {
    expect(isBlockedIp("10.0.0.5")).toBe(true);
    expect(isBlockedIp("172.16.0.1")).toBe(true);
    expect(isBlockedIp("172.31.255.255")).toBe(true);
    expect(isBlockedIp("192.168.1.1")).toBe(true);
  });

  test("blocks IPv4 link-local and metadata service", () => {
    expect(isBlockedIp("169.254.0.1")).toBe(true);
    expect(isBlockedIp("169.254.169.254")).toBe(true);
  });

  test("blocks IPv4 carrier-grade NAT, unspecified, broadcast", () => {
    expect(isBlockedIp("100.64.0.1")).toBe(true);
    expect(isBlockedIp("0.0.0.0")).toBe(true);
    expect(isBlockedIp("255.255.255.255")).toBe(true);
  });

  test("allows public IPv4 addresses", () => {
    expect(isBlockedIp("8.8.8.8")).toBe(false);
    expect(isBlockedIp("1.1.1.1")).toBe(false);
    expect(isBlockedIp("93.184.216.34")).toBe(false);
    expect(isBlockedIp("172.32.0.1")).toBe(false);
    expect(isBlockedIp("11.0.0.1")).toBe(false);
  });

  test("blocks IPv6 loopback, unspecified, unique-local, link-local", () => {
    expect(isBlockedIp("::1")).toBe(true);
    expect(isBlockedIp("::")).toBe(true);
    expect(isBlockedIp("fc00::1")).toBe(true);
    expect(isBlockedIp("fd12:3456::1")).toBe(true);
    expect(isBlockedIp("fe80::1")).toBe(true);
  });

  test("blocks IPv4-mapped IPv6 pointing at private space", () => {
    expect(isBlockedIp("::ffff:127.0.0.1")).toBe(true);
    expect(isBlockedIp("::ffff:169.254.169.254")).toBe(true);
    expect(isBlockedIp("::ffff:10.0.0.1")).toBe(true);
  });

  test("blocks IPv6 forms that tunnel to an embedded IPv4", () => {
    // IPv4-compatible, 6to4 and Teredo all carry an IPv4 the host can reach.
    expect(isBlockedIp("::127.0.0.1")).toBe(true);
    expect(isBlockedIp("::a9fe:a9fe")).toBe(true);
    expect(isBlockedIp("2002:7f00:1::1")).toBe(true);
    expect(isBlockedIp("2001:0:4136:e378:8000:63bf:3fff:fdd2")).toBe(true);
  });

  test("allows public IPv6 addresses", () => {
    expect(isBlockedIp("2606:4700:4700::1111")).toBe(false);
    expect(isBlockedIp("2001:4860:4860::8888")).toBe(false);
  });

  test("treats non-IP literals as unsafe", () => {
    expect(isBlockedIp("not-an-ip")).toBe(true);
    expect(isBlockedIp("999.999.999.999")).toBe(true);
  });
});

describe("detectIpVersion", () => {
  test("detects IPv4 literals", () => {
    expect(detectIpVersion("8.8.8.8")).toBe(4);
    expect(detectIpVersion("127.0.0.1")).toBe(4);
  });

  test("detects IPv6 literals", () => {
    expect(detectIpVersion("::1")).toBe(6);
    expect(detectIpVersion("2606:4700:4700::1111")).toBe(6);
    expect(detectIpVersion("::ffff:127.0.0.1")).toBe(6);
  });

  test("returns 0 for hostnames and malformed literals", () => {
    expect(detectIpVersion("example.com")).toBe(0);
    expect(detectIpVersion("localhost")).toBe(0);
    expect(detectIpVersion("999.999.999.999")).toBe(0);
    expect(detectIpVersion("")).toBe(0);
  });
});

describe("assertUrlStructureSafe", () => {
  test("accepts plain https/http urls", () => {
    expect(assertUrlStructureSafe("https://example.com").hostname).toBe(
      "example.com"
    );
    expect(assertUrlStructureSafe("http://example.com:80/path").port).toBe("");
    expect(assertUrlStructureSafe("https://example.com:443").port).toBe("");
  });

  test("rejects non-http(s) protocols", () => {
    expect(() => assertUrlStructureSafe("file:///etc/passwd")).toThrow(
      SsrfError
    );
    expect(() => assertUrlStructureSafe("ftp://example.com")).toThrow(
      SsrfError
    );
    expect(() => assertUrlStructureSafe("gopher://example.com")).toThrow(
      SsrfError
    );
  });

  test("rejects embedded credentials", () => {
    expect(() =>
      assertUrlStructureSafe("https://user:pass@example.com")
    ).toThrow(SsrfError);
  });

  test("rejects non-standard ports", () => {
    expect(() => assertUrlStructureSafe("http://example.com:8080")).toThrow(
      SsrfError
    );
    expect(() => assertUrlStructureSafe("https://example.com:22")).toThrow(
      SsrfError
    );
  });

  test("rejects literal private/loopback IP hosts without DNS", () => {
    expect(() => assertUrlStructureSafe("http://127.0.0.1")).toThrow(SsrfError);
    expect(() =>
      assertUrlStructureSafe("http://169.254.169.254/latest/meta-data")
    ).toThrow(SsrfError);
    expect(() => assertUrlStructureSafe("http://[::1]")).toThrow(SsrfError);
  });

  test("allows literal public IP hosts", () => {
    expect(assertUrlStructureSafe("https://8.8.8.8").hostname).toBe("8.8.8.8");
  });

  test("exposes a machine-readable reason", () => {
    try {
      assertUrlStructureSafe("file:///etc/passwd");
      throw new Error("should have thrown");
    } catch (error) {
      expect(error).toBeInstanceOf(SsrfError);
      expect((error as SsrfError).reason).toBe("blocked_protocol");
    }
  });
});

const hex = (bytes: ArrayBuffer): string =>
  Array.from(new Uint8Array(bytes), (byte) =>
    byte.toString(16).padStart(2, "0")
  ).join("");

const encoder = new TextEncoder();

// biome-ignore lint/plugin/no-promise-code: Web Crypto exposes digest only as a Promise to these runtime-independent consumers.
export async function sha256Hex(
  value: string | ArrayBuffer | Uint8Array
): Promise<string> {
  return hex(
    await crypto.subtle.digest(
      "SHA-256",
      typeof value === "string"
        ? encoder.encode(value)
        : (value as BufferSource)
    )
  );
}

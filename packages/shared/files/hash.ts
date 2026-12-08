const hex = (bytes: ArrayBuffer): string =>
  Array.from(new Uint8Array(bytes), (byte) =>
    byte.toString(16).padStart(2, "0")
  ).join("");

const encoder = new TextEncoder();

export const sha256Hex = async (
  value: string | ArrayBuffer | Uint8Array
): Promise<string> =>
  hex(
    await crypto.subtle.digest(
      "SHA-256",
      typeof value === "string"
        ? encoder.encode(value)
        : (value as BufferSource)
    )
  );

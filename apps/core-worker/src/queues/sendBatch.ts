/**
 * Queues take at most 100 messages and 256 KB per `sendBatch`. These split
 * a send into batches inside both limits, with room to spare; the
 * `Queues` service's `sendInBatches` sends them.
 */
const MAX_MESSAGES_PER_SEND = 100;
const MAX_BYTES_PER_SEND = 200 * 1024;

export const planSendBatches = (bodies: readonly unknown[]): number[][] => {
  const batches: number[][] = [];
  let current: number[] = [];
  let bytes = 0;
  bodies.forEach((body, index) => {
    const size = new TextEncoder().encode(JSON.stringify(body)).byteLength;
    if (
      current.length > 0 &&
      (current.length >= MAX_MESSAGES_PER_SEND ||
        bytes + size > MAX_BYTES_PER_SEND)
    ) {
      batches.push(current);
      current = [];
      bytes = 0;
    }
    current.push(index);
    bytes += size;
  });
  if (current.length > 0) {
    batches.push(current);
  }
  return batches;
};

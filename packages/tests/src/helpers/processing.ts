/** An API answer in which the card `id` is still processing. */
export const markProcessing = (value: unknown, id: string): unknown => {
  if (Array.isArray(value)) {
    return value.map((item) => markProcessing(item, id));
  }
  if (!value || typeof value !== "object") {
    return value;
  }
  const record = value as Record<string, unknown>;
  if (record.id === id) {
    return {
      ...record,
      isProcessing: true,
      processingStatus: { metadata: { status: "pending" } },
    };
  }
  return Object.fromEntries(
    Object.entries(record).map(([key, nested]) => [
      key,
      markProcessing(nested, id),
    ])
  );
};

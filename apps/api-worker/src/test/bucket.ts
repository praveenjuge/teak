// An in-memory R2 bucket for the vault backups' tests: put, get, list and
// delete, with `failPuts` to make the next puts fail.

export const fakeBucket = () => {
  const objects = new Map<string, { bytes: Uint8Array; uploaded: Date }>();
  const state = { failPuts: 0, puts: 0 };
  const bucket = {
    put: (key: string, value: ArrayBuffer | Uint8Array) => {
      state.puts += 1;
      if (state.failPuts > 0) {
        state.failPuts -= 1;
        return Promise.reject(new Error("R2 is down"));
      }
      objects.set(key, { bytes: new Uint8Array(value), uploaded: new Date() });
      return Promise.resolve({});
    },
    get: (key: string) => {
      const object = objects.get(key);
      return Promise.resolve(
        object
          ? {
              arrayBuffer: () =>
                Promise.resolve(object.bytes.slice().buffer as ArrayBuffer),
            }
          : null
      );
    },
    list: ({ prefix }: { prefix: string }) =>
      Promise.resolve({
        objects: [...objects.entries()]
          .filter(([key]) => key.startsWith(prefix))
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([key, object]) => ({
            key,
            size: object.bytes.byteLength,
            uploaded: object.uploaded,
          })),
        truncated: false,
      }),
    delete: (keys: string | string[]) => {
      for (const key of Array.isArray(keys) ? keys : [keys]) {
        objects.delete(key);
      }
      return Promise.resolve();
    },
  };
  return { bucket: bucket as unknown as R2Bucket, objects, state };
};

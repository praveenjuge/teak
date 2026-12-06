/**
 * The origin the edge proxy puts on the requests it hands the backend app,
 * in the same Worker. It never resolves: the backend only reads the path.
 */
export const BACKEND_ORIGIN = "https://backend.internal";

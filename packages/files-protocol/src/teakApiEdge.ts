/**
 * The origin the Core Worker's edge proxy puts on the requests it hands
 * teak-api over the `TEAK_API_EDGE` service binding. It never resolves:
 * the binding carries the request, and teak-api only reads the path.
 */
export const TEAK_API_EDGE_ORIGIN = "https://teak-api.internal";

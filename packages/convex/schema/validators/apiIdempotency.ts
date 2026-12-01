import { v } from "convex/values";

export const apiIdempotencyKeyValidator = v.object({
  userId: v.string(),
  keyHash: v.string(),
  method: v.string(),
  path: v.string(),
  requestHash: v.string(),
  state: v.union(v.literal("pending"), v.literal("completed")),
  leaseToken: v.optional(v.string()),
  responseStatus: v.number(),
  responseBody: v.any(),
  expiresAt: v.number(),
  createdAt: v.number(),
  updatedAt: v.number(),
});

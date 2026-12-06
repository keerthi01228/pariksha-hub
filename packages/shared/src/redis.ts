import { Redis } from "ioredis";
/** Redis is a cache and counter store only; correctness never depends on it (ADR-25). */
export const createRedis = (url: string) => new Redis(url, { maxRetriesPerRequest: 3, lazyConnect: false });

class TtlCache {
  constructor(options = {}) {
    this.maxEntries = Number(options.maxEntries ?? process.env.CACHE_MAX_ENTRIES ?? 500);
    this.ttlMs = Number(options.ttlMs ?? process.env.CACHE_TTL_MS ?? 180000);
    this.enabled =
      options.enabled !== undefined
        ? Boolean(options.enabled)
        : String(process.env.CACHE_ENABLED || "true").toLowerCase() !== "false";

    this.store = new Map();
    this.hits = 0;
    this.misses = 0;
  }

  get(key) {
    if (!this.enabled || !this.store.has(key)) {
      this.misses += 1;
      return undefined;
    }

    const entry = this.store.get(key);
    if (Date.now() > entry.expiresAt) {
      this.store.delete(key);
      this.misses += 1;
      return undefined;
    }

    // Refresh LRU order by re-inserting at the end
    this.store.delete(key);
    this.store.set(key, entry);
    this.hits += 1;
    return entry.value;
  }

  set(key, value, customTtlMs) {
    if (!this.enabled || this.maxEntries <= 0) {
      return;
    }

    const ttl = Number(customTtlMs ?? this.ttlMs);
    if (!Number.isFinite(ttl) || ttl <= 0) {
      return;
    }

    if (this.store.has(key)) {
      this.store.delete(key);
    } else if (this.store.size >= this.maxEntries) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey !== undefined) {
        this.store.delete(oldestKey);
      }
    }

    this.store.set(key, {
      value,
      expiresAt: Date.now() + ttl,
    });
  }

  delete(key) {
    return this.store.delete(key);
  }

  clear() {
    this.store.clear();
    this.hits = 0;
    this.misses = 0;
  }

  getStats() {
    const total = this.hits + this.misses;
    return {
      enabled: this.enabled,
      size: this.store.size,
      maxEntries: this.maxEntries,
      ttlMs: this.ttlMs,
      hits: this.hits,
      misses: this.misses,
      hitRate: total > 0 ? Number(((this.hits / total) * 100).toFixed(1)) : 0,
    };
  }
}

/**
 * Optional L2 Redis cache backed by L1 in-memory TtlCache.
 * If REDIS_URL is not configured or Redis is unreachable, operations seamlessly
 * fall back to local memory so single-VPS / personal deployments need zero setup.
 */
class HybridCache {
  constructor(options = {}) {
    this.local = new TtlCache(options);
    this.redisUrl = (options.redisUrl ?? process.env.REDIS_URL ?? "").trim();
    this.prefix = options.prefix ?? process.env.REDIS_KEY_PREFIX ?? "anime1v:cache:";
    this.redis = null;
    this.redisErrorLogged = false;
    this.hits = 0;
    this.misses = 0;

    if (this.redisUrl && this.local.enabled) {
      this._initRedis();
    }
  }

  _initRedis() {
    try {
      const Redis = require("ioredis");
      const client = new Redis(this.redisUrl, {
        maxRetriesPerRequest: 1,
        enableOfflineQueue: false,
        retryStrategy: (times) => Math.min(times * 500, 10000),
      });

      client.on("ready", () => {
        this.redisErrorLogged = false;
        console.log("[CACHE] Connected to Redis distributed cache");
      });

      client.on("error", (err) => {
        if (!this.redisErrorLogged) {
          this.redisErrorLogged = true;
          console.warn(`[CACHE] Redis unavailable, falling back to memory: ${err.message}`);
        }
      });

      this.redis = client;
    } catch (err) {
      console.warn(`[CACHE] Could not initialize ioredis, using memory cache: ${err.message}`);
      this.redis = null;
    }
  }

  getRedisClient() {
    if (this.redis && this.redis.status === "ready") {
      return this.redis;
    }
    return null;
  }

  get(key) {
    return this.local.get(key);
  }

  set(key, value, customTtlMs) {
    this.local.set(key, value, customTtlMs);
  }

  async getAsync(key) {
    if (!this.local.enabled) {
      this.misses += 1;
      return undefined;
    }

    const client = this.getRedisClient();
    if (client) {
      try {
        const raw = await client.get(`${this.prefix}${key}`);
        if (raw !== null) {
          this.hits += 1;
          return JSON.parse(raw);
        }
        this.misses += 1;
        return undefined;
      } catch (_err) {
        // Fall through to local L1 cache
      }
    }

    const localValue = this.local.get(key);
    if (localValue !== undefined) {
      this.hits += 1;
    } else {
      this.misses += 1;
    }
    return localValue;
  }

  async setAsync(key, value, customTtlMs) {
    if (!this.local.enabled) {
      return;
    }

    const ttl = Number(customTtlMs ?? this.local.ttlMs);
    if (!Number.isFinite(ttl) || ttl <= 0) {
      return;
    }

    this.local.set(key, value, ttl);

    const client = this.getRedisClient();
    if (client) {
      try {
        await client.set(`${this.prefix}${key}`, JSON.stringify(value), "PX", Math.floor(ttl));
      } catch (_err) {
        // Transient Redis error: local cache already holds the value
      }
    }
  }

  delete(key) {
    this.local.delete(key);
    const client = this.getRedisClient();
    if (client) {
      client.del(`${this.prefix}${key}`).catch(() => {});
    }
  }

  clear() {
    this.local.clear();
    this.hits = 0;
    this.misses = 0;
  }

  async close() {
    if (!this.redis) {
      return;
    }
    const client = this.redis;
    this.redis = null;
    try {
      if (client.status === "ready") {
        await client.quit();
      } else {
        client.disconnect();
      }
    } catch (_err) {
      client.disconnect();
    }
  }

  getStats() {
    const localStats = this.local.getStats();
    const redisConnected = Boolean(this.getRedisClient());
    const total = this.hits + this.misses;
    return {
      ...localStats,
      backend: redisConnected ? "redis" : "memory",
      redisConfigured: Boolean(this.redisUrl),
      redisConnected,
      hits: total > 0 ? this.hits : localStats.hits,
      misses: total > 0 ? this.misses : localStats.misses,
      hitRate:
        total > 0 ? Number(((this.hits / total) * 100).toFixed(1)) : localStats.hitRate,
    };
  }
}

const apiCache = new HybridCache();

module.exports = {
  TtlCache,
  HybridCache,
  apiCache,
};

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { TtlCache, HybridCache } = require("../../src/utils/cache");

describe("TtlCache", () => {
  it("stores and retrieves values while tracking hits and misses", () => {
    const cache = new TtlCache({ enabled: true, maxEntries: 10, ttlMs: 5000 });

    assert.equal(cache.get("missing"), undefined);
    cache.set("a", { ok: true });
    assert.deepEqual(cache.get("a"), { ok: true });

    const stats = cache.getStats();
    assert.equal(stats.hits, 1);
    assert.equal(stats.misses, 1);
    assert.equal(stats.size, 1);
    assert.equal(stats.hitRate, 50);
  });

  it("expires entries after TTL elapses", async () => {
    const cache = new TtlCache({ enabled: true, maxEntries: 10, ttlMs: 25 });
    cache.set("temp", "value");
    assert.equal(cache.get("temp"), "value");

    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.equal(cache.get("temp"), undefined);
    assert.equal(cache.getStats().size, 0);
  });

  it("evicts least recently used entry when maxEntries is exceeded", () => {
    const cache = new TtlCache({ enabled: true, maxEntries: 2, ttlMs: 5000 });
    cache.set("k1", 1);
    cache.set("k2", 2);
    // Access k1 so k2 becomes the least recently used
    assert.equal(cache.get("k1"), 1);
    cache.set("k3", 3);

    assert.equal(cache.get("k2"), undefined);
    assert.equal(cache.get("k1"), 1);
    assert.equal(cache.get("k3"), 3);
  });

  it("bypasses storage when disabled", () => {
    const cache = new TtlCache({ enabled: false, maxEntries: 10, ttlMs: 5000 });
    cache.set("x", 42);
    assert.equal(cache.get("x"), undefined);
    assert.equal(cache.getStats().size, 0);
    assert.equal(cache.getStats().enabled, false);
  });
});

describe("HybridCache (memory fallback)", () => {
  it("falls back transparently to local memory when REDIS_URL is unset", async () => {
    const cache = new HybridCache({ redisUrl: "", maxEntries: 10, ttlMs: 5000 });
    assert.equal(cache.getRedisClient(), null);
    assert.equal(await cache.getAsync("missing"), undefined);

    await cache.setAsync("catalog:demo", { count: 3 });
    assert.deepEqual(await cache.getAsync("catalog:demo"), { count: 3 });

    const stats = cache.getStats();
    assert.equal(stats.backend, "memory");
    assert.equal(stats.redisConfigured, false);
    assert.equal(stats.redisConnected, false);
    assert.equal(stats.hits, 1);
    assert.equal(stats.misses, 1);
    await cache.close();
  });
});

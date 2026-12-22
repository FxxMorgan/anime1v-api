const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");

process.env.NODE_ENV = "test";
process.env.API_KEYS = "test-api-key";
process.env.DISABLE_AUTH = "false";
process.env.DISABLE_RATE_LIMIT = "false";
process.env.DAILY_REQUEST_LIMIT = "100";

const { app } = require("../../src/server");
const { apiCache } = require("../../src/utils/cache");
const { resetRateLimitStore } = require("../../src/middlewares/rate-limit");

describe("API integration (offline mock provider)", () => {
  let server;
  let baseUrl;
  const authHeaders = { "X-API-Key": "test-api-key" };

  before(async () => {
    apiCache.clear();
    resetRateLimitStore();
    await new Promise((resolve) => {
      server = app.listen(0, "127.0.0.1", () => {
        const addr = server.address();
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  after(async () => {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it("returns health diagnostics with cache and browser stats", async () => {
    const res = await fetch(`${baseUrl}/health`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.success, true);
    assert.equal(body.status, "ok");
    assert.equal(typeof body.version, "string");
    assert.ok(Array.isArray(body.providers));
    assert.ok(body.providers.includes("animeav1"));
    assert.ok(!body.providers.includes("animeflv"));
    assert.equal(typeof body.cache.size, "number");
    assert.equal(typeof body.browser.maxConcurrentPages, "number");
  });

  it("returns API metadata on /api and /api/v1", async () => {
    const res = await fetch(`${baseUrl}/api`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.success, true);
    assert.ok(body.endpoints.modern.includes("/api/v1/anime/providers"));
    assert.ok(body.endpoints.modern.includes("/api/v1/anime/batch"));
  });

  it("enforces API key authentication on protected routes", async () => {
    const res = await fetch(`${baseUrl}/api/v1/anime/providers`);
    assert.equal(res.status, 401);
  });

  it("lists registered providers", async () => {
    const res = await fetch(`${baseUrl}/api/v1/anime/providers`, { headers: authHeaders });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.success, true);
    assert.ok(body.data.providers.length >= 5);
    assert.ok(!body.data.providers.some((p) => p.id === "animeflv"));
    for (const id of ["animeav1", "jkanime", "tioanime", "monoschinos"]) {
      const prov = body.data.providers.find((p) => p.id === id);
      assert.ok(prov, `Expected provider ${id}`);
      assert.equal(prov.supportsCatalog, true, `Expected supportsCatalog=true for ${id}`);
    }
  });

  it("serves mock search, info, episode, and catalog offline", async () => {
    const searchRes = await fetch(`${baseUrl}/api/v1/anime/search?q=cyber&domain=mock`, {
      headers: authHeaders,
    });
    assert.equal(searchRes.status, 200);
    const searchBody = await searchRes.json();
    assert.equal(searchBody.source, "mock");
    assert.equal(searchBody.data.count, 1);
    const first = searchBody.data.results[0];
    assert.equal(first.provider, "Mock");

    const infoRes = await fetch(
      `${baseUrl}/api/v1/anime/info?url=${encodeURIComponent(first.url)}`,
      { headers: authHeaders }
    );
    assert.equal(infoRes.status, 200);
    const infoBody = await infoRes.json();
    assert.equal(infoBody.source, "mock");
    assert.ok(infoBody.data.episodes.length >= 1);

    const epUrl = infoBody.data.episodes[0].url;
    const epRes = await fetch(
      `${baseUrl}/api/v1/anime/episode?url=${encodeURIComponent(epUrl)}`,
      { headers: authHeaders }
    );
    assert.equal(epRes.status, 200);
    const epBody = await epRes.json();
    assert.equal(epBody.source, "mock");
    assert.ok(epBody.data.servers.sub.length >= 1);

    const catRes = await fetch(`${baseUrl}/api/v1/anime/catalog?provider=mock&genre=sci-fi`, {
      headers: authHeaders,
    });
    assert.equal(catRes.status, 200);
    const catBody = await catRes.json();
    assert.equal(catBody.source, "mock");
    assert.equal(catBody.data.count, 1);
    assert.equal(catBody.data.results[0].provider, "mock");
  });

  it("blocks SSRF attempts in /image-proxy without requiring API key", async () => {
    const targets = [
      "http://127.0.0.1:3000/health",
      "http://169.254.169.254/latest/meta-data/",
      "http://localhost/secret.png",
      "file:///etc/passwd",
    ];

    for (const target of targets) {
      const res = await fetch(
        `${baseUrl}/api/v1/anime/image-proxy?url=${encodeURIComponent(target)}`
      );
      assert.equal(res.status, 400, `Expected 400 for SSRF target ${target}`);
    }
  });

  it("validates payload on POST /api/v1/anime/batch alias", async () => {
    const res = await fetch(`${baseUrl}/api/v1/anime/batch`, {
      method: "POST",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.equal(body.success, false);
  });

  it("detects Mega file URLs accurately", () => {
    const { isMegaUrl } = require("../../src/services/download.service");
    assert.equal(isMegaUrl("https://mega.nz/file/abc123#key456"), true);
    assert.equal(isMegaUrl("https://mega.co.nz/#!abc123!key456"), true);
    assert.equal(isMegaUrl("https://voe.sx/e/abc123"), false);
  });
});

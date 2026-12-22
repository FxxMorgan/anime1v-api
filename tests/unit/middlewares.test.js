const { describe, it, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const { requireApiKey } = require("../../src/middlewares/auth");
const { dailyRateLimit, resetRateLimitStore } = require("../../src/middlewares/rate-limit");

function createMockRes() {
  const headers = {};
  return {
    headers,
    setHeader(k, v) {
      headers[k] = v;
    },
  };
}

describe("auth middleware", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env.API_KEYS = "secret-one,secret-two";
    process.env.DISABLE_AUTH = "false";
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it("accepts valid key via X-API-Key header", () => {
    const req = { header: (name) => (name === "x-api-key" ? "secret-one" : undefined), query: {} };
    let nextErr;
    requireApiKey(req, createMockRes(), (err) => {
      nextErr = err;
    });
    assert.equal(nextErr, undefined);
    assert.equal(req.apiKey, "secret-one");
  });

  it("accepts valid key via query param", () => {
    const req = { header: () => undefined, query: { apiKey: "secret-two" } };
    let nextErr;
    requireApiKey(req, createMockRes(), (err) => {
      nextErr = err;
    });
    assert.equal(nextErr, undefined);
    assert.equal(req.apiKey, "secret-two");
  });

  it("rejects missing or invalid key with 401", () => {
    const reqMissing = { header: () => undefined, query: {} };
    let errMissing;
    requireApiKey(reqMissing, createMockRes(), (err) => {
      errMissing = err;
    });
    assert.equal(errMissing.statusCode, 401);

    const reqInvalid = { header: () => "wrong-key", query: {} };
    let errInvalid;
    requireApiKey(reqInvalid, createMockRes(), (err) => {
      errInvalid = err;
    });
    assert.equal(errInvalid.statusCode, 401);
  });

  it("bypasses auth when DISABLE_AUTH=true", () => {
    process.env.DISABLE_AUTH = "true";
    const req = { header: () => undefined, query: {} };
    let nextErr;
    requireApiKey(req, createMockRes(), (err) => {
      nextErr = err;
    });
    assert.equal(nextErr, undefined);
    assert.equal(req.apiKey, "local-dev");
  });
});

describe("dailyRateLimit middleware", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    resetRateLimitStore();
    process.env.DISABLE_RATE_LIMIT = "false";
    process.env.DAILY_REQUEST_LIMIT = "2";
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    resetRateLimitStore();
  });

  it("sets rate limit headers and returns 403 after reaching limit", async () => {
    const req = { apiKey: "client-a" };

    const res1 = createMockRes();
    let err1;
    await dailyRateLimit(req, res1, (err) => (err1 = err));
    assert.equal(err1, undefined);
    assert.equal(res1.headers["X-RateLimit-Limit"], "2");
    assert.equal(res1.headers["X-RateLimit-Remaining"], "1");

    const res2 = createMockRes();
    let err2;
    await dailyRateLimit(req, res2, (err) => (err2 = err));
    assert.equal(err2, undefined);
    assert.equal(res2.headers["X-RateLimit-Remaining"], "0");

    const res3 = createMockRes();
    let err3;
    await dailyRateLimit(req, res3, (err) => (err3 = err));
    assert.equal(err3.statusCode, 403);
    assert.equal(res3.headers["X-RateLimit-Remaining"], "0");
  });

  it("bypasses limit when DISABLE_RATE_LIMIT=true", async () => {
    process.env.DISABLE_RATE_LIMIT = "true";
    const req = { apiKey: "client-b" };
    let err;
    await dailyRateLimit(req, createMockRes(), (e) => (err = e));
    assert.equal(err, undefined);
  });
});

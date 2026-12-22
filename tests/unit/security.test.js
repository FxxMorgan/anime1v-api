const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { isPrivateOrReservedIp, assertSafePublicUrl } = require("../../src/utils/security");

describe("security SSRF helpers", () => {
  it("allows valid public http and https URLs", () => {
    const httpsUrl = assertSafePublicUrl("https://cdn.animeav1.com/covers/123.jpg");
    assert.equal(httpsUrl.hostname, "cdn.animeav1.com");

    const httpUrl = assertSafePublicUrl("http://example.com/poster.png");
    assert.equal(httpUrl.protocol, "http:");
  });

  it("rejects local, private, metadata, and non-http URLs", () => {
    const blockedUrls = [
      "http://localhost:3000/secret",
      "http://sub.localhost/test",
      "http://127.0.0.1/admin",
      "http://169.254.169.254/latest/meta-data/",
      "http://10.0.0.5/internal",
      "http://172.16.0.1/internal",
      "http://192.168.1.1/router",
      "http://[::1]:3000/health",
      "http://metadata.google.internal/computeMetadata/v1/",
      "file:///etc/passwd",
      "ftp://example.com/file.png",
      "not-a-valid-url",
      "",
    ];

    for (const candidate of blockedUrls) {
      assert.throws(
        () => assertSafePublicUrl(candidate),
        (err) => err.statusCode === 400,
        `Expected 400 ApiError for blocked URL: ${candidate}`
      );
    }
  });

  it("classifies private and public IPs accurately", () => {
    assert.equal(isPrivateOrReservedIp("127.0.0.1"), true);
    assert.equal(isPrivateOrReservedIp("10.1.2.3"), true);
    assert.equal(isPrivateOrReservedIp("172.20.0.1"), true);
    assert.equal(isPrivateOrReservedIp("192.168.0.10"), true);
    assert.equal(isPrivateOrReservedIp("169.254.169.254"), true);
    assert.equal(isPrivateOrReservedIp("::1"), true);
    assert.equal(isPrivateOrReservedIp("::ffff:127.0.0.1"), true);
    assert.equal(isPrivateOrReservedIp("fd00::1"), true);
    assert.equal(isPrivateOrReservedIp("fe80::1"), true);
    assert.equal(isPrivateOrReservedIp("8.8.8.8"), false);
    assert.equal(isPrivateOrReservedIp("1.1.1.1"), false);
  });
});

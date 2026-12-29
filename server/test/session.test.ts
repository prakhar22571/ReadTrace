import { strict as assert } from "node:assert";
import { describe, it } from "vitest";
import { constantTimeEqual, createSessionToken, getCookie, verifySessionToken } from "../src/lib/session";

const SECRET = "test-session-secret-0123456789";

describe("verifySessionToken", () => {
  it("accepts a token it just issued", async () => {
    const token = await createSessionToken(SECRET);
    assert.equal(await verifySessionToken(token, SECRET), true);
  });

  it("rejects a token signed with a different secret", async () => {
    const token = await createSessionToken(SECRET);
    assert.equal(await verifySessionToken(token, "some-other-secret-0123456789"), false);
  });

  it("rejects a tampered payload", async () => {
    const token = await createSessionToken(SECRET);
    const [, sig] = token.split(".");
    const forged = `${Buffer.from(JSON.stringify({ exp: 4102444800 })).toString("base64url")}.${sig}`;
    assert.equal(await verifySessionToken(forged, SECRET), false);
  });

  it("rejects an expired token", async () => {
    // Reproduces createSessionToken's format with an exp in the past.
    const payload = Buffer.from(JSON.stringify({ exp: 1 })).toString("base64url");
    const key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(SECRET),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload));
    const token = `${payload}.${Buffer.from(sig).toString("base64url")}`;
    assert.equal(await verifySessionToken(token, SECRET), false);
  });

  // The regression this guards: base64UrlDecode(sig) ran outside the try, so
  // atob() threw and the caller returned 500 instead of "not logged in".
  it("returns false rather than throwing on malformed input", async () => {
    const malformed = [
      undefined,
      "",
      ".",
      "a.b.c.d",
      "!!!!.@@@@",
      "%%%.%%%",
      "onlyonepart",
      `${Buffer.from("not json").toString("base64url")}.${Buffer.from("sig").toString("base64url")}`,
    ];
    for (const token of malformed) {
      assert.equal(await verifySessionToken(token, SECRET), false, `expected false for ${String(token)}`);
    }
  });

  it("rejects a token with extra dot-separated components", async () => {
    const token = await createSessionToken(SECRET);
    assert.equal(await verifySessionToken(`${token}.extra`, SECRET), false);
  });
});

describe("constantTimeEqual", () => {
  it("matches identical strings and rejects differences", async () => {
    assert.equal(await constantTimeEqual("hunter2hunter2", "hunter2hunter2"), true);
    assert.equal(await constantTimeEqual("hunter2hunter2", "hunter2hunter3"), false);
    assert.equal(await constantTimeEqual("short", "much longer value"), false);
  });

  it("never treats empty values as a match", async () => {
    assert.equal(await constantTimeEqual("", ""), false);
    assert.equal(await constantTimeEqual("", "something"), false);
    assert.equal(await constantTimeEqual("something", ""), false);
  });
});

describe("getCookie", () => {
  const req = (cookie: string) => new Request("https://example.com", { headers: { Cookie: cookie } });

  it("finds a cookie among several", () => {
    assert.equal(getCookie(req("a=1; mt_session=abc; b=2"), "mt_session"), "abc");
  });

  it("returns undefined when absent or headerless", () => {
    assert.equal(getCookie(req("a=1"), "mt_session"), undefined);
    assert.equal(getCookie(new Request("https://example.com"), "mt_session"), undefined);
  });

  it("does not match on a name suffix", () => {
    assert.equal(getCookie(req("not_mt_session=abc"), "mt_session"), undefined);
  });
});

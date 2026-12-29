import { strict as assert } from "node:assert";
import { describe, it } from "vitest";
import { originPattern, validateServerBaseUrl } from "../src/lib/config";

function accepted(input: string): string {
  const result = validateServerBaseUrl(input);
  assert.equal(result.ok, true, `expected ${input} to be accepted`);
  return result.ok ? result.url : "";
}

function rejected(input: string): string {
  const result = validateServerBaseUrl(input);
  assert.equal(result.ok, false, `expected ${input} to be rejected`);
  return result.ok ? "" : result.error;
}

describe("validateServerBaseUrl", () => {
  it("accepts https origins", () => {
    assert.equal(accepted("https://readtrace.example.workers.dev"), "https://readtrace.example.workers.dev");
  });

  it("accepts http only for loopback", () => {
    assert.equal(accepted("http://127.0.0.1:8787"), "http://127.0.0.1:8787");
    assert.equal(accepted("http://localhost:8787"), "http://localhost:8787");
  });

  it("rejects plain http to a remote host", () => {
    // The API key travels in a header on every request; clear text off-device
    // would expose it.
    assert.match(rejected("http://example.com"), /https/i);
    // Loopback, but the manifest has no host permission for it.
    assert.match(rejected("http://[::1]:8787"), /https/i);
  });

  it("rejects non-http(s) schemes", () => {
    for (const input of ["ftp://example.com", "javascript:alert(1)", "file:///etc/passwd"]) {
      rejected(input);
    }
  });

  it("rejects embedded credentials", () => {
    assert.match(rejected("https://user:pass@example.com"), /username|password/i);
  });

  it("rejects query strings and fragments", () => {
    assert.match(rejected("https://example.com/?a=1"), /query/i);
    assert.match(rejected("https://example.com/#x"), /query|fragment/i);
  });

  it("rejects empty and unparseable input", () => {
    rejected("");
    rejected("   ");
    rejected("not a url");
  });

  it("strips trailing slashes and surrounding whitespace", () => {
    assert.equal(accepted("  https://example.workers.dev///  "), "https://example.workers.dev");
  });

  it("drops a pasted path", () => {
    assert.equal(accepted("https://example.workers.dev/dashboard"), "https://example.workers.dev");
    assert.equal(accepted("http://127.0.0.1:8787/dashboard/login"), "http://127.0.0.1:8787");
  });
});

describe("originPattern", () => {
  it("builds the match pattern Chrome needs for a host permission", () => {
    assert.equal(originPattern("https://readtrace.example.workers.dev"), "https://readtrace.example.workers.dev/*");
    assert.equal(originPattern("http://127.0.0.1:8787"), "http://127.0.0.1:8787/*");
  });

  it("reduces a path-bearing URL to its origin", () => {
    assert.equal(originPattern("https://example.com/some/path"), "https://example.com/*");
  });
});

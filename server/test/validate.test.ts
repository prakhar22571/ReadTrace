import { strict as assert } from "node:assert";
import { describe, it } from "vitest";
import { LIMITS, parseRegisterEmailBody } from "../src/lib/validate";

const VALID_UUID = "b7f28c0c-c87c-4f60-81a2-287b41011c2f";

function body(overrides: Record<string, unknown> = {}) {
  return {
    trackingId: VALID_UUID,
    subject: "Quarterly update",
    sender: "me@example.com",
    recipients: "you@example.com",
    isReply: false,
    links: [],
    ...overrides,
  };
}

function errorFields(raw: unknown): string[] {
  const result = parseRegisterEmailBody(raw);
  assert.equal(result.ok, false, "expected validation to fail");
  return result.ok ? [] : result.errors.map((e) => e.field);
}

describe("parseRegisterEmailBody", () => {
  it("accepts a well-formed body", () => {
    const result = parseRegisterEmailBody(body());
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.value.trackingId, VALID_UUID);
      assert.equal(result.value.isReply, false);
    }
  });

  it("rejects non-object bodies", () => {
    for (const raw of [null, "string", 42, [], undefined]) {
      assert.deepEqual(errorFields(raw), ["body"]);
    }
  });

  it("requires trackingId to be a UUID", () => {
    assert.deepEqual(errorFields(body({ trackingId: "../../etc/passwd" })), ["trackingId"]);
    assert.deepEqual(errorFields(body({ trackingId: "" })), ["trackingId"]);
    assert.deepEqual(errorFields(body({ trackingId: 12345 })), ["trackingId"]);
  });

  it("rejects wrong types on every field at once", () => {
    const fields = errorFields(body({ subject: 123, isReply: "yes", links: "nope" }));
    assert.deepEqual(fields.sort(), ["isReply", "links", "subject"]);
  });

  it("requires subject and recipients but not sender", () => {
    assert.deepEqual(errorFields(body({ subject: undefined })), ["subject"]);
    assert.deepEqual(errorFields(body({ recipients: "   " })), ["recipients"]);

    const result = parseRegisterEmailBody(body({ sender: undefined }));
    assert.equal(result.ok, true);
    if (result.ok) assert.equal(result.value.sender, "");
  });

  it("cuts overlong values to size, except the tracking id", () => {
    const result = parseRegisterEmailBody(
      body({
        subject: "x".repeat(LIMITS.subject + 1),
        recipients: "x".repeat(LIMITS.recipients + 1),
        links: Array.from({ length: LIMITS.links + 1 }, (_, i) => `https://a.example/${i}`),
      }),
    );
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.value.subject.length, LIMITS.subject);
      assert.equal(result.value.recipients.length, LIMITS.recipients);
      assert.equal(result.value.links.length, LIMITS.links);
    }
    assert.deepEqual(errorFields(body({ trackingId: `${VALID_UUID}0` })), ["trackingId"]);
  });

  it("trims whitespace", () => {
    const result = parseRegisterEmailBody(body({ subject: "  spaced  " }));
    assert.equal(result.ok, true);
    if (result.ok) assert.equal(result.value.subject, "spaced");
  });
});

describe("parseRegisterEmailBody link handling", () => {
  function links(input: unknown): string[] {
    const result = parseRegisterEmailBody(body({ links: input }));
    assert.equal(result.ok, true);
    return result.ok ? result.value.links : [];
  }

  it("normalises URLs so they match what the click route derives from ?u=", () => {
    // The click route compares against new URL(rawU).toString(); registration
    // has to store the same normalised form or valid links would 404.
    assert.deepEqual(links(["https://example.com"]), ["https://example.com/"]);
    assert.deepEqual(links(["HTTPS://Example.COM/Path"]), ["https://example.com/Path"]);
  });

  it("drops non-http(s) schemes instead of failing the whole registration", () => {
    assert.deepEqual(links(["javascript:alert(1)", "https://ok.example.com/"]), ["https://ok.example.com/"]);
    assert.deepEqual(links(["data:text/html,<script>", "mailto:a@b.c", "file:///etc/passwd"]), []);
  });

  it("drops unparseable and oversized entries", () => {
    assert.deepEqual(links(["not a url", 42, null, `https://e.example/${"x".repeat(LIMITS.url)}`]), []);
  });

  it("de-duplicates", () => {
    assert.deepEqual(links(["https://a.example/", "https://a.example/", "https://a.example"]), [
      "https://a.example/",
    ]);
  });

  it("treats a missing links field as empty", () => {
    assert.deepEqual(links(undefined), []);
  });
});

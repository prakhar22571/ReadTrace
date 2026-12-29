import { strict as assert } from "node:assert";
import { describe, it } from "vitest";
import { coarsenIp } from "../src/lib/auth";

describe("coarsenIp", () => {
  it("zeroes the last IPv4 octet", () => {
    assert.equal(coarsenIp("203.0.113.45"), "203.0.113.0");
    assert.equal(coarsenIp("8.8.8.8"), "8.8.8.0");
  });

  it("drops the last two IPv6 groups", () => {
    assert.equal(coarsenIp("2001:db8:1234:5678:9abc:def0:1111:2222"), "2001:db8:1234:5678:9abc:def0::");
  });

  it("passes through null", () => {
    assert.equal(coarsenIp(null), null);
  });

  it("leaves values it can't parse as IPv4 untouched", () => {
    assert.equal(coarsenIp("not-an-ip"), "not-an-ip");
    assert.equal(coarsenIp("1.2.3"), "1.2.3");
  });

  it("never returns a full address for a well-formed input", () => {
    for (const ip of ["203.0.113.45", "2001:db8::1:2:3:4"]) {
      assert.notEqual(coarsenIp(ip), ip, `${ip} was not coarsened`);
    }
  });
});

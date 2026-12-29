import { expect, it } from "vitest";
import rules from "../src/block-own-pixel.json";
import { newTrackingId } from "../src/lib/tracking-id";

// Uses urlFilter, not regexFilter: Chrome silently ignored the regex version of
// this rule for going over its memory limit.
it("blocks the tracking pixel in the sender's Gmail, and nothing else on the server", () => {
  const { urlFilter } = rules[0].condition;
  expect(urlFilter).toBe("/p/*-*-*-*-*.png|");
  const blocked = /\/p\/.*-.*-.*-.*-.*\.png$/; // what that filter means
  const id = newTrackingId();
  expect(`https://readtrace.example.workers.dev/p/${id}.png`).toMatch(blocked);
  expect(`https://readtrace.example.workers.dev/c/${id}?u=https%3A%2F%2Fa.example%2F`).not.toMatch(blocked);
});

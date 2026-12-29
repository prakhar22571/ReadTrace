import { expect, it, vi } from "vitest";

it("finds bare URLs without the punctuation around them", async () => {
  vi.stubGlobal("chrome", {
    storage: { sync: { get: async () => ({}) }, onChanged: { addListener: () => {} } },
  });
  const { BARE_URL_PATTERN } = await import("../src/content/compose-hook");
  const found = (text: string) => text.match(BARE_URL_PATTERN);

  expect(found("See https://a.example/page.")).toEqual(["https://a.example/page"]);
  expect(found("(https://a.example/x?y=1&z=2), https://b.example!")).toEqual([
    "https://a.example/x?y=1&z=2",
    "https://b.example",
  ]);
  expect(found("https://en.wikipedia.org/wiki/Foo_(bar).")).toEqual(["https://en.wikipedia.org/wiki/Foo_(bar)"]);
  expect(found("https://a.example/v1.2/file.tar.gz")).toEqual(["https://a.example/v1.2/file.tar.gz"]);
  expect(found("nothing at https://")).toBeNull();
});

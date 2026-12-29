import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { enqueueRegistration, flushOutbox, outboxSize } from "../src/background/outbox";
import type { RegisterEmailPayload } from "../src/lib/messages";

function fakeStorageArea() {
  const data: Record<string, unknown> = {};
  return {
    get: async (keys: string | string[]) =>
      structuredClone(
        Object.fromEntries([keys].flat().filter((k) => k in data).map((k) => [k, data[k]])),
      ),
    set: async (items: Record<string, unknown>) => {
      Object.assign(data, structuredClone(items));
    },
    remove: async (key: string) => {
      delete data[key];
    },
  };
}

function payload(trackingId: string): RegisterEmailPayload {
  return { trackingId, subject: trackingId, sender: "", recipients: "x", isReply: false, links: [] };
}

/** Each fetch waits here until the test answers it, so overlap is explicit. */
let requests: { id: string; respond: (status: number) => void }[];

async function nextRequest(index: number) {
  await vi.waitFor(() => expect(requests.length).toBeGreaterThan(index));
  return requests[index];
}

beforeEach(() => {
  requests = [];
  vi.stubGlobal("chrome", { storage: { local: fakeStorageArea(), sync: fakeStorageArea() } });
  vi.stubGlobal(
    "fetch",
    (_url: string, init: { body: string }) =>
      new Promise<Response>((resolve) => {
        requests.push({
          id: (JSON.parse(init.body) as RegisterEmailPayload).trackingId,
          respond: (status) => resolve(new Response("", { status })),
        });
      }),
  );
});

afterEach(() => vi.useRealTimers());

describe("rejected registrations", () => {
  async function flushAnswering(status: number) {
    const index = requests.length;
    const flush = flushOutbox();
    (await nextRequest(index)).respond(status);
    return flush;
  }

  it("keeps retrying a wrong API key, reports it once, and recovers when it's fixed", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    await enqueueRegistration(payload("A"));

    expect((await flushAnswering(401)).failed).toMatchObject([{ error: "HTTP 401", willRetry: true }]);
    for (let i = 0; i < 20; i++) {
      vi.setSystemTime(Date.now() + 15 * 60 * 1000);
      expect((await flushAnswering(401)).failed).toEqual([]);
    }

    vi.setSystemTime(Date.now() + 15 * 60 * 1000);
    expect((await flushAnswering(201)).delivered).toBe(1);
    expect(await outboxSize()).toBe(0);
  });

  it("gives up after 24 hours, or at once if the payload itself is rejected", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    await enqueueRegistration(payload("A"));
    expect((await flushAnswering(400)).failed).toMatchObject([{ willRetry: false }]);

    await enqueueRegistration(payload("B"));
    vi.setSystemTime(Date.now() + 25 * 60 * 60 * 1000);
    expect((await flushOutbox()).failed).toMatchObject([{ willRetry: false }]);
    expect(await outboxSize()).toBe(0);
  });
});

describe("overlapping outbox flushes", () => {
  it("keeps an email queued while an earlier flush was still on the network", async () => {
    await enqueueRegistration(payload("A"));
    const first = flushOutbox();
    const firstA = await nextRequest(0);

    await enqueueRegistration(payload("B"));
    const second = flushOutbox();
    (await nextRequest(1)).respond(503);
    (await nextRequest(2)).respond(503);
    await second;

    firstA.respond(503);
    await first;

    expect(await outboxSize()).toBe(2);
  });

  it("doesn't bring back an email another flush already delivered", async () => {
    await enqueueRegistration(payload("A"));
    const first = flushOutbox();
    const firstA = await nextRequest(0);

    const second = flushOutbox();
    (await nextRequest(1)).respond(201);
    expect((await second).delivered).toBe(1);

    firstA.respond(503);
    await first;

    expect(await outboxSize()).toBe(0);
  });

  it("keeps every email when several are queued at once", async () => {
    await Promise.all(["A", "B", "C"].map((id) => enqueueRegistration(payload(id))));
    expect(await outboxSize()).toBe(3);
  });
});

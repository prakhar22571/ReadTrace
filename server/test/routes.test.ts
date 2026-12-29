import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { beforeEach, describe, it } from "vitest";
import app from "../src/index";

// Runs the real routes and SQL against in-memory SQLite. Needs Node 22.13+ for
// node:sqlite, loaded this way because Vite 5 doesn't recognise the module.
const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
const schema = readFileSync(new URL("../src/db/schema.sql", import.meta.url), "utf8");

const TRACKING_ID = "b7f28c0c-c87c-4f60-81a2-287b41011c2f";
const API_KEY = "test-api-key-0123456789";

let db: InstanceType<typeof DatabaseSync>;
let env: Record<string, unknown>;
let background: Promise<unknown>[];

function fakeD1() {
  return {
    prepare(sql: string) {
      let args: any[] = [];
      const statement = {
        bind: (...values: any[]) => ((args = values), statement),
        first: async () => db.prepare(sql).get(...args) ?? null,
        all: async () => ({ results: db.prepare(sql).all(...args) }),
        run: async () => db.prepare(sql).run(...args),
      };
      return statement;
    },
    batch: (statements: { all(): Promise<unknown> }[]) => Promise.all(statements.map((s) => s.all())),
  };
}

function request(path: string, init: RequestInit = {}) {
  return app.request(path, init, env, {
    waitUntil: (p: Promise<unknown>) => void background.push(p),
    passThroughOnException: () => {},
  } as any);
}

function register(overrides: Record<string, unknown> = {}) {
  return request("/api/emails", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Api-Key": API_KEY },
    body: JSON.stringify({ trackingId: TRACKING_ID, subject: "Hi", recipients: "you@example.com", ...overrides }),
  });
}

function click(url: string, trackingId = TRACKING_ID) {
  return request(`/c/${trackingId}?u=${encodeURIComponent(url)}`);
}

function login(password: string) {
  return request("/dashboard/login", {
    method: "POST",
    headers: { "CF-Connecting-IP": "203.0.113.9", "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ password }).toString(),
  });
}

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  db.exec(schema);
  background = [];
  env = {
    DB: fakeD1(),
    API_KEY,
    SESSION_SECRET: "test-session-secret-0123",
    DASHBOARD_PASSWORD: "correct-password",
  };
});

describe("click redirects", () => {
  it("redirects straight to a registered link and records the click", async () => {
    await register({ links: ["https://example.com/a?x=1&y=2", "https://example.com/b"] });

    const res = await click("https://example.com/a?x=1&y=2");
    assert.equal(res.status, 302);
    assert.equal(res.headers.get("Location"), "https://example.com/a?x=1&y=2");

    await Promise.all(background);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM clicks").get()!.n, 1);
  });

  it("asks before leaving when a tracked email's link was never registered", async () => {
    // Emails sent before email_links existed, or by an older extension.
    await register();

    const res = await click("https://old.example.com/page?a=1&b=<script>#\"><script>alert(1)</script>");
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("Location"), null);

    const page = await res.text();
    assert.match(page, /href="https:\/\/old\.example\.com\/page\?a=1&amp;b=/);
    assert.doesNotMatch(page, /<script/);
  });

  it("refuses unknown tracking ids and non-http destinations", async () => {
    await register();
    assert.equal((await click("https://evil.example/", crypto.randomUUID())).status, 404);
    assert.equal((await click("javascript:alert(1)")).status, 400);
  });
});

describe("registration", () => {
  it("accepts emails with more links or recipients than it stores", async () => {
    const links = Array.from({ length: 300 }, (_, i) => `https://example.com/${i}`);
    assert.equal((await register({ links, recipients: "someone@example.com, ".repeat(500) })).status, 201);
    assert.equal((await click(links[0])).status, 302);
    assert.equal((await click(links[299])).status, 200);
  });
});

describe("dashboard login limit", () => {
  it("holds when guesses arrive in parallel", async () => {
    const statuses = (await Promise.all(Array.from({ length: 30 }, () => login("wrong")))).map((r) => r.status);
    assert.equal(statuses.filter((s) => s === 401).length, 10);
    assert.equal(statuses.filter((s) => s === 429).length, 20);
    assert.equal((await login("correct-password")).status, 429);
  });

  it("starts over after a successful login or an expired window", async () => {
    for (let i = 0; i < 9; i++) await login("wrong");
    assert.equal((await login("correct-password")).status, 302);
    for (let i = 0; i < 10; i++) assert.equal((await login("wrong")).status, 401);
    assert.equal((await login("wrong")).status, 429);

    db.exec("UPDATE login_attempts SET window_start = strftime('%Y-%m-%dT%H:%M:%SZ', 'now', '-16 minutes')");
    assert.equal((await login("wrong")).status, 401);
  });
});

describe("secret checks", () => {
  it("only take down the surface that uses the bad secret", async () => {
    env.DASHBOARD_PASSWORD = "short";
    assert.equal((await register()).status, 201);
    assert.equal((await request("/dashboard/login")).status, 503);

    env.DASHBOARD_PASSWORD = "correct-password";
    env.API_KEY = undefined;
    assert.equal((await register()).status, 503);
    assert.equal((await request("/dashboard/login")).status, 200);
  });
});

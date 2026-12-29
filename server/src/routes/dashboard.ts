import { Hono, type Context } from "hono";
import type { Env, Variables } from "../types";
import { constantTimeEqual, createSessionToken, getCookie, verifySessionToken } from "../lib/session";
import { dashboardPage, loginPage } from "../dashboard/templates";
import { trackedEmailStatsQuery, trackedEmailsQuery } from "../db/sql";
import { coarsenIp } from "../lib/auth";
import { clearLoginAttempts, takeLoginAttempt } from "../lib/rate-limit";

export const dashboardRoute = new Hono<{ Bindings: Env; Variables: Variables }>();

const SESSION_COOKIE = "mt_session";
const SESSION_MAX_AGE = 60 * 60 * 24 * 30; // 30 days, matches session.ts TTL

async function hasValidSession(c: Context<{ Bindings: Env; Variables: Variables }>): Promise<boolean> {
  const token = getCookie(c.req.raw, SESSION_COOKIE);
  return verifySessionToken(token, c.env.SESSION_SECRET);
}

function sessionCookieHeader(token: string): string {
  return `${SESSION_COOKIE}=${token}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${SESSION_MAX_AGE}`;
}

const CLEAR_COOKIE_HEADER = `${SESSION_COOKIE}=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0`;

dashboardRoute.get("/login", async (c) => {
  if (await hasValidSession(c)) return c.redirect("/dashboard");
  return c.html(loginPage());
});

dashboardRoute.post("/login", async (c) => {
  const ip = coarsenIp(c.req.header("CF-Connecting-IP") ?? null);

  const limit = await takeLoginAttempt(c.env.DB, ip);
  if (!limit.allowed) {
    c.header("Retry-After", String(limit.retryAfterSeconds));
    return c.html(
      loginPage(`Too many failed attempts. Try again in ${Math.ceil(limit.retryAfterSeconds / 60)} minute(s).`),
      429,
    );
  }

  const body = await c.req.parseBody();
  const password = typeof body.password === "string" ? body.password : "";

  const ok = await constantTimeEqual(password, c.env.DASHBOARD_PASSWORD);
  if (!ok) {
    return c.html(loginPage("Incorrect password."), 401);
  }

  await clearLoginAttempts(c.env.DB, ip);
  const token = await createSessionToken(c.env.SESSION_SECRET);
  c.header("Set-Cookie", sessionCookieHeader(token));
  return c.redirect("/dashboard");
});

dashboardRoute.post("/logout", async (c) => {
  c.header("Set-Cookie", CLEAR_COOKIE_HEADER);
  return c.redirect("/dashboard/login");
});

dashboardRoute.get("/", async (c) => {
  if (!(await hasValidSession(c))) return c.redirect("/dashboard/login");
  return c.html(dashboardPage());
});

const DASHBOARD_EMAIL_LIMIT = 500;

dashboardRoute.get("/api/emails", async (c) => {
  if (!(await hasValidSession(c))) return c.json({ error: "unauthorized" }, 401);

  // Totals come from their own aggregate rather than from the returned page.
  // The dashboard used to derive "Tracked emails", "Open rate" and click
  // totals from this list, so every headline number silently described only
  // the most recent 500 emails once the database grew past that.
  const [emails, stats] = await c.env.DB.batch<Record<string, unknown>>([
    c.env.DB.prepare(trackedEmailsQuery(DASHBOARD_EMAIL_LIMIT)),
    c.env.DB.prepare(trackedEmailStatsQuery()),
  ]);

  return c.json({
    emails: emails.results,
    stats: stats.results[0],
    listLimit: DASHBOARD_EMAIL_LIMIT,
  });
});

import { Hono } from "hono";
import type { Env, Variables } from "../types";
import { coarsenIp } from "../lib/auth";
import { leavingPage } from "../dashboard/templates";

export const clickRoute = new Hono<{ Bindings: Env; Variables: Variables }>();

// GET /c/:trackingId?u=<encoded original url> - logs a click, then redirects.
clickRoute.get("/:trackingId", async (c) => {
  const trackingId = c.req.param("trackingId");
  const rawUrl = c.req.query("u");

  if (!rawUrl) {
    return c.json({ error: "missing u query param" }, 400);
  }

  let target: URL;
  try {
    target = new URL(rawUrl);
  } catch {
    return c.json({ error: "invalid url" }, 400);
  }
  if (target.protocol !== "http:" && target.protocol !== "https:") {
    return c.json({ error: "unsupported url scheme" }, 400);
  }

  // Only destinations registered for this email when it was sent redirect
  // straight away. Without this check anyone could point
  // /c/<anything>?u=<their url> at this Worker and borrow its domain for a
  // phishing redirect. An unregistered link in an email we do know (sent before
  // links were registered, or by an older extension) gets a page that shows the
  // destination and asks first, so the recipient isn't left with a dead link.
  //
  // This lookup is the one piece of DB work that has to finish before we
  // answer: it is the authorization decision, so a D1 failure has to fail
  // closed (no redirect) rather than fall through to redirecting blindly.
  // Recording the click doesn't gate anything, so it goes to waitUntil below.
  let email: { id: number; registered: number } | null;
  try {
    email = await c.env.DB.prepare(
      `SELECT e.id AS id,
              EXISTS (SELECT 1 FROM email_links l WHERE l.email_id = e.id AND l.url = ?) AS registered
         FROM emails e
        WHERE e.tracking_id = ?`,
    )
      .bind(target.toString(), trackingId)
      .first<{ id: number; registered: number }>();
  } catch (err) {
    console.error("click: destination lookup failed", err);
    return c.json({ error: "temporarily unavailable" }, 503);
  }

  if (!email) {
    return c.json({ error: "unknown tracking link" }, 404);
  }

  const emailId = email.id;
  const ip = coarsenIp(c.req.header("CF-Connecting-IP") ?? null);
  const userAgent = c.req.header("User-Agent") ?? null;

  c.executionCtx.waitUntil(
    c.env.DB.prepare(
      "INSERT INTO clicks (email_id, url, ip_coarse, user_agent) VALUES (?, ?, ?, ?)",
    )
      .bind(emailId, target.toString(), ip, userAgent)
      .run()
      .catch((err) => console.error("click: failed to record click", err)),
  );

  if (!email.registered) {
    c.header("Cache-Control", "no-store");
    c.header("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'");
    return c.html(leavingPage(target));
  }
  return c.redirect(target.toString(), 302);
});

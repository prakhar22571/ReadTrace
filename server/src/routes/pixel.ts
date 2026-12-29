import { Hono } from "hono";
import type { Env, Variables } from "../types";
import { coarsenIp } from "../lib/auth";
import { transparentPngBytes } from "../lib/pixel";

export const pixelRoute = new Hono<{ Bindings: Env; Variables: Variables }>();

// GET /p/:trackingId.png - logs an open event, always returns the pixel
// regardless of whether the trackingId is known (never leak tracking state
// to the response, and never fail the image load in the recipient's client).
//
// Nothing in the response depends on the lookup, so the whole analytics write
// runs after the response via waitUntil(). That keeps the "always returns the
// pixel" promise true even during a D1 outage, which awaiting the query here
// previously did not: a transient DB error turned into a broken image.
pixelRoute.get("/:trackingIdPng", async (c) => {
  const trackingId = c.req.param("trackingIdPng").replace(/\.png$/i, "");
  const ip = coarsenIp(c.req.header("CF-Connecting-IP") ?? null);
  const userAgent = c.req.header("User-Agent") ?? null;

  c.executionCtx.waitUntil(recordOpen(c.env.DB, trackingId, ip, userAgent));

  return new Response(transparentPngBytes(), {
    headers: {
      "Content-Type": "image/png",
      "Cache-Control": "no-store, no-cache, must-revalidate, private",
    },
  });
});

async function recordOpen(
  db: D1Database,
  trackingId: string,
  ip: string | null,
  userAgent: string | null,
): Promise<void> {
  try {
    const email = await db
      .prepare("SELECT id FROM emails WHERE tracking_id = ?")
      .bind(trackingId)
      .first<{ id: number }>();
    if (!email) return;

    await db
      .prepare("INSERT INTO opens (email_id, ip_coarse, user_agent) VALUES (?, ?, ?)")
      .bind(email.id, ip, userAgent)
      .run();
  } catch (err) {
    console.error("pixel: failed to record open", err);
  }
}

import { Hono } from "hono";
import type { Env, Variables } from "../types";
import { requireApiKey } from "../lib/auth";
import { parseRegisterEmailBody } from "../lib/validate";
import { trackedEmailsQuery } from "../db/sql";

export const emailsRoute = new Hono<{ Bindings: Env; Variables: Variables }>();

emailsRoute.use("*", requireApiKey);

emailsRoute.post("/", async (c) => {
  if (!c.req.header("Content-Type")?.toLowerCase().includes("application/json")) {
    return c.json({ error: "expected Content-Type: application/json" }, 415);
  }

  // c.req.json() throws on malformed input, which Hono turns into a 500. A bad
  // body is a client error, so parse it explicitly.
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    return c.json({ error: "invalid JSON body" }, 400);
  }

  const parsed = parseRegisterEmailBody(raw);
  if (!parsed.ok) {
    return c.json({ error: "invalid request body", details: parsed.errors }, 400);
  }
  const { trackingId, subject, sender, recipients, isReply, links } = parsed.value;

  // One batch so the email row and its allowed destinations commit together -
  // a half-registered email would have working pixels but dead links. The
  // links go in as one statement however many there are, and look email_id up
  // rather than using a returned id, so this works unchanged when the email row
  // was already registered by an earlier attempt.
  await c.env.DB.batch([
    c.env.DB.prepare(
      `INSERT INTO emails (tracking_id, subject, sender, recipients, is_reply)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(tracking_id) DO NOTHING`,
    ).bind(trackingId, subject, sender, recipients, isReply ? 1 : 0),
    c.env.DB.prepare(
      `INSERT OR IGNORE INTO email_links (email_id, url)
       SELECT e.id, link.value FROM emails e, json_each(?) link WHERE e.tracking_id = ?`,
    ).bind(JSON.stringify(links), trackingId),
  ]);

  return c.json({ ok: true, trackingId, linkCount: links.length }, 201);
});

const EXTENSION_EMAIL_LIMIT = 200;

emailsRoute.get("/", async (c) => {
  const { results } = await c.env.DB.prepare(
    trackedEmailsQuery(EXTENSION_EMAIL_LIMIT),
  ).all();

  return c.json({ emails: results });
});

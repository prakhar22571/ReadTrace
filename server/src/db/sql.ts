/**
 * SQLite can't ALTER an existing column's DEFAULT, so a database created
 * before the schema switched to ISO-8601 keeps writing "YYYY-MM-DD HH:MM:SS"
 * for new rows even after the backfill migration - rebuilding all three tables
 * to change three defaults isn't worth the risk. Normalising on read makes the
 * API's output correct regardless of which default produced the row, so this
 * stays even once every deployment has migrated.
 *
 * Both formats are UTC; only the marker differs. NULL passes through as NULL
 * (`NULL LIKE ...` is NULL, so the CASE falls to ELSE).
 *
 * The argument is always a literal column reference from the queries in this
 * repo, never request input.
 */
export function isoUtc(columnExpr: string): string {
  return `CASE WHEN ${columnExpr} LIKE '% %' THEN REPLACE(${columnExpr}, ' ', 'T') || 'Z' ELSE ${columnExpr} END`;
}

/**
 * Which rows of `opens o`, joined to their `emails e`, count as someone opening
 * the email. The rest are automatic:
 *
 * - Anything in the first few seconds. That's the sender's own Gmail loading
 *   the pixel from the compose window (extensions before block-own-pixel.json
 *   did this on every send) or from the message it has just sent.
 * - Google fetching the images on delivery. Those requests come from Google's
 *   network claiming to be Edge 12, a 2015 browser.
 *
 * Applied when counting rather than when recording, so it also corrects emails
 * logged earlier, and the raw log stays available if the rule needs to change.
 */
const IS_REAL_OPEN = `
  unixepoch(o.opened_at) - unixepoch(e.sent_at) > 5
  AND COALESCE(o.user_agent, '') NOT LIKE '%Edge/12.246 Mozilla/5.0'`;

/**
 * Whole-database totals for the dashboard's headline stats, independent of the
 * page size used for the table below them.
 */
export function trackedEmailStatsQuery(): string {
  return `
    SELECT
      (SELECT COUNT(*) FROM emails) AS totalEmails,
      (SELECT COUNT(DISTINCT o.email_id)
         FROM opens o JOIN emails e ON e.id = o.email_id
        WHERE ${IS_REAL_OPEN}) AS openedEmails,
      (SELECT COUNT(*) FROM clicks) AS totalClicks
  `;
}

/**
 * The tracked-email list, shared by the extension API and the dashboard.
 *
 * The page of emails is selected first and the open/click counts are then
 * aggregated only for that page. The previous form ran three correlated
 * subqueries per row, which re-scanned `opens` and `clicks` once per email on
 * a query the extension polls continuously.
 *
 * Newest first goes by id, not sent_at: a migrated database holds both timestamp
 * formats, and as text they sort wrongly against each other within a day.
 *
 * `limit` is interpolated rather than bound because SQLite won't accept a
 * parameter in LIMIT on a prepared statement here; every caller passes an
 * integer constant from this repo, and it's coerced below regardless.
 */
export function trackedEmailsQuery(limit: number): string {
  const safeLimit = Math.max(1, Math.floor(limit));
  return `
    WITH recent AS (
      SELECT id, tracking_id, subject, sender, recipients, is_reply, sent_at
      FROM emails
      ORDER BY id DESC
      LIMIT ${safeLimit}
    ),
    open_stats AS (
      SELECT o.email_id, COUNT(*) AS cnt, MAX(${isoUtc("o.opened_at")}) AS last_at
      FROM opens o JOIN recent e ON e.id = o.email_id
      WHERE ${IS_REAL_OPEN}
      GROUP BY o.email_id
    ),
    click_stats AS (
      SELECT email_id, COUNT(*) AS cnt
      FROM clicks
      WHERE email_id IN (SELECT id FROM recent)
      GROUP BY email_id
    )
    SELECT
      e.tracking_id AS trackingId,
      e.subject AS subject,
      e.sender AS sender,
      e.recipients AS recipients,
      e.is_reply AS isReply,
      ${isoUtc("e.sent_at")} AS sentAt,
      COALESCE(o.cnt, 0) AS openCount,
      o.last_at AS lastOpenedAt,
      COALESCE(c.cnt, 0) AS clickCount
    FROM recent e
    LEFT JOIN open_stats o ON o.email_id = e.id
    LEFT JOIN click_stats c ON c.email_id = e.id
    ORDER BY e.id DESC
  `;
}

const MAX_ATTEMPTS = 10;
const WINDOW_SECONDS = 15 * 60;

export type RateLimitResult = { allowed: true } | { allowed: false; retryAfterSeconds: number };

/**
 * Fixed-window limiter for dashboard logins, keyed by coarsened IP and backed
 * by D1 because Workers keep no state between requests.
 *
 * Counts the attempt and reads the total in one statement, before the password
 * is checked. Checking first and recording failures afterwards let any number
 * of parallel guesses through, since they all read the count before any of
 * them had added to it. A successful login clears the count, so only failures
 * end up using budget.
 *
 * The window is fixed rather than sliding, which lets a determined caller get
 * up to two windows' worth of attempts across a boundary - acceptable for
 * slowing down password guessing, and far simpler than the alternatives.
 */
export async function takeLoginAttempt(db: D1Database, ip: string | null): Promise<RateLimitResult> {
  if (!ip) return { allowed: true };

  const row = await db
    .prepare(
      `INSERT INTO login_attempts (ip, attempts, window_start)
       VALUES (?, 1, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
       ON CONFLICT(ip) DO UPDATE SET
         attempts = CASE
           WHEN unixepoch('now') - unixepoch(window_start) >= ${WINDOW_SECONDS} THEN 1
           ELSE attempts + 1
         END,
         window_start = CASE
           WHEN unixepoch('now') - unixepoch(window_start) >= ${WINDOW_SECONDS} THEN excluded.window_start
           ELSE window_start
         END
       RETURNING attempts, unixepoch('now') - unixepoch(window_start) AS elapsed`,
    )
    .bind(ip)
    .first<{ attempts: number; elapsed: number }>();

  if (!row || row.attempts <= MAX_ATTEMPTS) return { allowed: true };
  return { allowed: false, retryAfterSeconds: Math.max(1, WINDOW_SECONDS - row.elapsed) };
}

export async function clearLoginAttempts(db: D1Database, ip: string | null): Promise<void> {
  if (!ip) return;
  await db.prepare("DELETE FROM login_attempts WHERE ip = ?").bind(ip).run();
}

-- Rate-limit state for POST /dashboard/login. The dashboard is a single
-- password on a public URL and previously accepted guesses as fast as the
-- Worker would answer them.
CREATE TABLE IF NOT EXISTS login_attempts (
  ip TEXT PRIMARY KEY,
  attempts INTEGER NOT NULL DEFAULT 0,
  window_start TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

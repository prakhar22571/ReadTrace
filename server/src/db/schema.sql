CREATE TABLE IF NOT EXISTS emails (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tracking_id TEXT NOT NULL UNIQUE,
  subject TEXT NOT NULL,
  sender TEXT NOT NULL DEFAULT '',
  recipients TEXT NOT NULL,
  is_reply INTEGER NOT NULL DEFAULT 0,
  -- ISO-8601 with an explicit Z. datetime('now') yields "YYYY-MM-DD HH:MM:SS",
  -- which is UTC but carries no zone marker, so `new Date(value)` in the popup
  -- and dashboard parsed it as *local* time and displayed every timestamp off
  -- by the viewer's UTC offset.
  sent_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

-- No index on tracking_id: the UNIQUE constraint above already creates one.

-- Every list query orders by sent_at DESC, and the extension polls one of
-- them; without this SQLite sorts the whole table on each call.
CREATE INDEX IF NOT EXISTS idx_emails_sent_at ON emails(sent_at DESC);

-- Destinations allowed for /c/:tracking_id. The click endpoint redirects only
-- to URLs registered here for that email, so the Worker domain can't be used
-- as an open redirector by anyone who guesses the URL shape.
CREATE TABLE IF NOT EXISTS email_links (
  email_id INTEGER NOT NULL REFERENCES emails(id) ON DELETE CASCADE,
  url TEXT NOT NULL,
  PRIMARY KEY (email_id, url)
);

CREATE TABLE IF NOT EXISTS opens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email_id INTEGER NOT NULL REFERENCES emails(id),
  opened_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  ip_coarse TEXT,
  user_agent TEXT
);

CREATE INDEX IF NOT EXISTS idx_opens_email_id ON opens(email_id);

CREATE TABLE IF NOT EXISTS clicks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email_id INTEGER NOT NULL REFERENCES emails(id),
  url TEXT NOT NULL,
  clicked_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  ip_coarse TEXT,
  user_agent TEXT
);

CREATE INDEX IF NOT EXISTS idx_clicks_email_id ON clicks(email_id);

-- Failed dashboard logins, per coarsened IP. The dashboard is a single
-- password on a public URL, so without this it can be guessed at as fast as
-- the Worker will answer.
CREATE TABLE IF NOT EXISTS login_attempts (
  ip TEXT PRIMARY KEY,
  attempts INTEGER NOT NULL DEFAULT 0,
  window_start TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

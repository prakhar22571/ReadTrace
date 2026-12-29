-- Both list queries (the extension's polled /api/emails and the dashboard's)
-- order by sent_at DESC with no index to satisfy it.
CREATE INDEX IF NOT EXISTS idx_emails_sent_at ON emails(sent_at DESC);

-- Redundant: emails.tracking_id is declared UNIQUE, which already creates an
-- index SQLite uses for the tracking-id lookups in /p and /c. Carrying a
-- second copy only costs write time and space.
DROP INDEX IF EXISTS idx_emails_tracking_id;

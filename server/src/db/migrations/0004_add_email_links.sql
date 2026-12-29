-- Adds the destination allow-list used by /c/:tracking_id. Before this table
-- existed the click route redirected to whatever ?u= contained, for any
-- tracking id, which made the Worker domain usable as an open redirector.
--
-- schema.sql already has this table for fresh installs; this migration is only
-- needed against a database created before the change.
CREATE TABLE IF NOT EXISTS email_links (
  email_id INTEGER NOT NULL REFERENCES emails(id) ON DELETE CASCADE,
  url TEXT NOT NULL,
  PRIMARY KEY (email_id, url)
);

-- Links already sent out can't be recovered - the extension only started
-- reporting them at registration time as of this change. Recorded clicks are
-- the one surviving record of destinations that really were in a tracked
-- email, so seed those to keep previously-clicked links working. Anything
-- sent but never clicked shows the recipient the destination and asks before
-- continuing, rather than redirecting on its own.
INSERT OR IGNORE INTO email_links (email_id, url)
SELECT DISTINCT email_id, url FROM clicks;

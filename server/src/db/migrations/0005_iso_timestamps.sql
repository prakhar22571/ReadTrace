-- Rewrites existing "YYYY-MM-DD HH:MM:SS" timestamps to ISO-8601 with an
-- explicit Z. The stored values were always UTC, but without a zone marker
-- `new Date(value)` in the popup and dashboard parsed them as local time and
-- displayed every timestamp shifted by the viewer's UTC offset.
--
-- Only rows still in the old format are touched (the space is what
-- distinguishes them), so this is safe to re-run.
--
-- SQLite can't ALTER an existing column's DEFAULT, so new rows in an
-- already-deployed database keep arriving in the old format. The API
-- normalises on read (see src/db/sql.ts) to cover that; this migration just
-- means the stored data matches what fresh installs write.
UPDATE emails
   SET sent_at = REPLACE(sent_at, ' ', 'T') || 'Z'
 WHERE sent_at LIKE '% %';

UPDATE opens
   SET opened_at = REPLACE(opened_at, ' ', 'T') || 'Z'
 WHERE opened_at LIKE '% %';

UPDATE clicks
   SET clicked_at = REPLACE(clicked_at, ' ', 'T') || 'Z'
 WHERE clicked_at LIKE '% %';

-- 0002_comment_notifications.sql
-- Comment approval confirmation & reply email notifications (encrypted at rest, hash-only preferences)

ALTER TABLE comments ADD COLUMN notify_status TEXT NOT NULL DEFAULT 'none'
  CHECK (notify_status IN ('none', 'pending_confirm', 'active', 'unsubscribed'));

ALTER TABLE comments ADD COLUMN notify_email_enc TEXT NOT NULL DEFAULT '';
ALTER TABLE comments ADD COLUMN notify_email_hash TEXT NOT NULL DEFAULT '';
ALTER TABLE comments ADD COLUMN notify_email_masked TEXT NOT NULL DEFAULT '';
ALTER TABLE comments ADD COLUMN confirm_sent_at INTEGER;
ALTER TABLE comments ADD COLUMN reply_notified_at INTEGER;
ALTER TABLE comments ADD COLUMN notify_last_error TEXT NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_comments_notify_email_hash
  ON comments(notify_email_hash);

CREATE TABLE IF NOT EXISTS email_preferences (
  email_hash TEXT PRIMARY KEY,
  status TEXT NOT NULL CHECK (status IN ('verified', 'opted_out')),
  updated_at INTEGER NOT NULL
);

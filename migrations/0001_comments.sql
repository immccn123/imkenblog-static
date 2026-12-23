-- 0001_comments.sql
-- Cloudflare D1 schema for ImkenBlog comments & salted-hash Gravatar proxy

CREATE TABLE IF NOT EXISTS avatars (
  token TEXT PRIMARY KEY,
  gravatar_hash TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS comments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT NOT NULL,
  parent_id INTEGER REFERENCES comments(id) ON DELETE CASCADE,
  author_name TEXT NOT NULL,
  author_url TEXT NOT NULL DEFAULT '',
  avatar_token TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  is_admin INTEGER NOT NULL DEFAULT 0,
  ip_hash TEXT NOT NULL DEFAULT '',
  user_agent TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_comments_slug_status_created
  ON comments(slug, status, created_at ASC);

CREATE INDEX IF NOT EXISTS idx_comments_status_created
  ON comments(status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_comments_ip_created
  ON comments(ip_hash, created_at DESC);

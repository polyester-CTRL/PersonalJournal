CREATE TABLE posts (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL CHECK(type IN ('note','article')),
  status TEXT NOT NULL CHECK(status IN ('draft','published','deleted')),
  slug TEXT UNIQUE,
  title TEXT,
  body TEXT NOT NULL,
  body_html TEXT NOT NULL,
  summary TEXT,
  federate INTEGER NOT NULL CHECK(federate IN (0,1)),
  version INTEGER NOT NULL CHECK(version > 0),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  published_at INTEGER,
  deleted_at INTEGER,
  mutation_token TEXT NOT NULL,
  CHECK (status <> 'published' OR published_at IS NOT NULL)
);
CREATE INDEX posts_timeline ON posts(status,published_at DESC,id DESC);
CREATE INDEX posts_type_timeline ON posts(type,status,published_at DESC,id DESC);
CREATE INDEX posts_management ON posts(status,updated_at DESC,id DESC);
CREATE TABLE post_revisions (
  post_id TEXT NOT NULL REFERENCES posts(id),
  version INTEGER NOT NULL,
  title TEXT,
  body TEXT NOT NULL,
  summary TEXT,
  body_html TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY(post_id,version)
);
CREATE TABLE tags (name TEXT PRIMARY KEY);
CREATE TABLE post_tags (
  post_id TEXT NOT NULL REFERENCES posts(id),
  tag_id TEXT NOT NULL REFERENCES tags(name),
  PRIMARY KEY(post_id,tag_id)
);
CREATE INDEX post_tags_by_tag ON post_tags(tag_id,post_id);
CREATE TABLE idempotency_keys (
  key TEXT PRIMARY KEY,
  request_hash TEXT NOT NULL,
  result_id TEXT NOT NULL REFERENCES posts(id),
  response_code INTEGER NOT NULL,
  response_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

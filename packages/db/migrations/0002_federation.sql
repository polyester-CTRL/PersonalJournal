CREATE TABLE followers (
  actor_uri TEXT PRIMARY KEY,
  inbox_uri TEXT NOT NULL,
  shared_inbox_uri TEXT,
  follow_activity_id TEXT NOT NULL UNIQUE,
  state TEXT NOT NULL CHECK(state IN ('active','removed')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX followers_active ON followers(state,actor_uri);
CREATE TABLE inbox_events (
  activity_uri TEXT PRIMARY KEY,
  actor_uri TEXT NOT NULL,
  type TEXT NOT NULL CHECK(type IN ('Follow','Undo')),
  received_at INTEGER NOT NULL,
  processed_at INTEGER NOT NULL,
  mutation_token TEXT NOT NULL
);
CREATE TABLE activities (
  id TEXT PRIMARY KEY,
  post_id TEXT REFERENCES posts(id),
  type TEXT NOT NULL CHECK(type IN ('Create','Update','Delete','Accept')),
  actor_uri TEXT NOT NULL,
  object_uri TEXT NOT NULL,
  payload_json TEXT,
  post_version INTEGER,
  recipient_inbox TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE(post_id,post_version)
);
CREATE INDEX activities_post ON activities(post_id, type);
CREATE TABLE outbox_events (
  id TEXT PRIMARY KEY,
  activity_id TEXT NOT NULL UNIQUE REFERENCES activities(id),
  status TEXT NOT NULL CHECK(status IN ('pending','expanding','expanded','cancelled')),
  cursor TEXT,
  lease_token TEXT,
  lease_until INTEGER,
  attempt_count INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX outbox_due ON outbox_events(status,next_attempt_at,id);
CREATE TABLE delivery_jobs (
  id TEXT PRIMARY KEY,
  activity_id TEXT NOT NULL REFERENCES activities(id),
  inbox_uri TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('pending','inflight','succeeded','retry','dead','cancelled')),
  attempts INTEGER NOT NULL DEFAULT 0,
  lease_token TEXT,
  lease_until INTEGER,
  next_retry_at INTEGER NOT NULL,
  last_error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(activity_id,inbox_uri)
);
CREATE INDEX jobs_due ON delivery_jobs(status,next_retry_at,id);
CREATE TABLE delivery_targets (
  activity_id TEXT NOT NULL REFERENCES activities(id),
  inbox_uri TEXT NOT NULL,
  actor_uri TEXT NOT NULL,
  PRIMARY KEY(activity_id,inbox_uri,actor_uri)
);
CREATE TABLE delivery_usage (day INTEGER PRIMARY KEY, attempts INTEGER NOT NULL);
CREATE TABLE delivery_retries (
  key TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES delivery_jobs(id),
  created_at INTEGER NOT NULL,
  mutation_token TEXT NOT NULL
);
CREATE TABLE delivery_audience (
  post_id TEXT NOT NULL REFERENCES posts(id),
  actor_uri TEXT NOT NULL,
  inbox_uri TEXT NOT NULL,
  first_activity_id TEXT NOT NULL REFERENCES activities(id),
  PRIMARY KEY(post_id,actor_uri,inbox_uri)
);

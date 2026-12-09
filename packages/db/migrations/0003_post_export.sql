CREATE TABLE post_export_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  revision TEXT NOT NULL
);

INSERT INTO post_export_state VALUES (1, lower(hex(randomblob(16))));

-- The idempotency record is inserted once, in the same batch as the post and tags.
CREATE TRIGGER post_export_revision AFTER INSERT ON idempotency_keys
BEGIN
  UPDATE post_export_state SET revision = lower(hex(randomblob(16))) WHERE id = 1;
END;

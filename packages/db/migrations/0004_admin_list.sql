CREATE INDEX posts_admin_list ON posts(updated_at DESC, id DESC) WHERE status <> 'deleted';

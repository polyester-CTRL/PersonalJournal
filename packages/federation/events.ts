import { actorUrl } from './identity'
import type { SiteEnv } from '../shared/config'
import type { Snapshot } from './representations'

export function postEvent(env: SiteEnv, postId: string, version: number, kind: 'Create' | 'Update' | 'Delete',
  state: Snapshot, token: string, now: number) {
  const { DB: db } = env
  const id = crypto.randomUUID()
  const activityId = new URL('/ap/activities/' + id, env.BASE_URL).href
  const objectId = new URL('/ap/objects/' + postId, env.BASE_URL).href
  const actor = actorUrl(env)
  const payload = kind === 'Delete' ? null : JSON.stringify(state)
  const statements = []
  if (kind === 'Delete') {
    statements.push(
      db.prepare(`UPDATE outbox_events SET status='cancelled' WHERE status IN ('pending','expanding')
        AND activity_id IN (SELECT id FROM activities WHERE post_id=? AND type IN ('Create','Update'))
        AND EXISTS (SELECT 1 FROM posts WHERE id=? AND mutation_token=?)`).bind(postId, postId, token),
      db.prepare(`UPDATE delivery_jobs SET status='cancelled',updated_at=? WHERE status IN ('pending','retry','dead')
        AND activity_id IN (SELECT id FROM activities WHERE post_id=? AND type IN ('Create','Update'))
        AND EXISTS (SELECT 1 FROM posts WHERE id=? AND mutation_token=?)`).bind(now, postId, postId, token),
      db.prepare(`UPDATE activities SET payload_json=NULL WHERE post_id=? AND type IN ('Create','Update')
        AND EXISTS (SELECT 1 FROM posts WHERE id=? AND mutation_token=?)`).bind(postId, postId, token),
    )
  }
  statements.push(
    db.prepare(`INSERT INTO activities (id,post_id,type,actor_uri,object_uri,payload_json,post_version,created_at)
      SELECT ?,?,?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM posts WHERE id=? AND mutation_token=?)`)
      .bind(activityId, postId, kind, actor, objectId, payload, version, now, postId, token),
    db.prepare(`INSERT INTO outbox_events (id,activity_id,status,next_attempt_at,created_at)
      SELECT ?,?,'pending',?,? WHERE EXISTS (SELECT 1 FROM activities WHERE id=?)`)
      .bind(id, activityId, now, now, activityId),
  )
  return statements
}

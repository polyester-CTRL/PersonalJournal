import type { SiteEnv } from '../shared/config'
import { actorUrl } from './identity'

export function activityIdentifier(value: URL | null | undefined) {
  if (!value || value.protocol !== 'https:' || value.username || value.password || value.href.length > 2048) return
  return value.href
}

export function endpoint(value: URL | null | undefined) {
  return value?.hash ? undefined : activityIdentifier(value)
}

interface FollowEvent {
  activityId: string
  actor: string
  inbox: string
  sharedInbox: string | null
}
export async function saveFollow(env: SiteEnv, event: FollowEvent) {
  const { DB: db } = env
  const now = Date.now()
  const token = crypto.randomUUID()
  const outbox = crypto.randomUUID()
  const accept = new URL('/ap/activities/' + outbox, env.BASE_URL).href
  const localActor = actorUrl(env)
  const follow = JSON.stringify({ type: 'Follow', id: event.activityId, actor: event.actor, object: localActor })
  const guard = 'EXISTS (SELECT 1 FROM inbox_events WHERE activity_uri=? AND mutation_token=?)'
  await db.batch([
    db.prepare("INSERT OR IGNORE INTO inbox_events VALUES (?,?,'Follow',?,?,?)")
      .bind(event.activityId, event.actor, now, now, token),
    db.prepare(`INSERT INTO followers (actor_uri,inbox_uri,shared_inbox_uri,follow_activity_id,state,created_at,updated_at)
      SELECT ?,?,?,?,'active',?,? WHERE ${guard}
      ON CONFLICT(actor_uri) DO UPDATE SET inbox_uri=excluded.inbox_uri,shared_inbox_uri=excluded.shared_inbox_uri,
        follow_activity_id=excluded.follow_activity_id,state='active',updated_at=excluded.updated_at`)
      .bind(event.actor, event.inbox, event.sharedInbox, event.activityId, now, now, event.activityId, token),
    db.prepare(`INSERT INTO activities (id,type,actor_uri,object_uri,payload_json,recipient_inbox,created_at)
      SELECT ?,'Accept',?,?,?,?,? WHERE ${guard}`)
      .bind(accept, localActor, event.activityId, follow, event.inbox, now, event.activityId, token),
    db.prepare(`INSERT INTO outbox_events (id,activity_id,status,next_attempt_at,created_at)
      SELECT ?,?,'pending',?,? WHERE ${guard}`).bind(outbox, accept, now, now, event.activityId, token),
  ])
}

export async function saveUndo(env: SiteEnv, activityId: string, actor: string, followId: string) {
  const { DB: db } = env
  const now = Date.now()
  const token = crypto.randomUUID()
  await db.batch([
    db.prepare("INSERT OR IGNORE INTO inbox_events VALUES (?,?,'Undo',?,?,?)")
      .bind(activityId, actor, now, now, token),
    db.prepare(`UPDATE followers SET state='removed',updated_at=? WHERE actor_uri=? AND follow_activity_id=?
      AND state='active' AND EXISTS (SELECT 1 FROM inbox_events WHERE activity_uri=? AND mutation_token=?)`)
      .bind(now, actor, followId, activityId, token),
  ])
}

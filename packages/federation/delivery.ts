export type Message = { kind: 'expand' | 'deliver'; id: string }
export interface ActivityRow {
  id: string
  type: 'Create' | 'Update' | 'Delete' | 'Accept'
  post_id: string | null
  actor_uri: string
  object_uri: string
  payload_json: string | null
  post_version: number | null
  recipient_inbox: string | null
  created_at: number
}
type Outbox = ActivityRow & { cursor: string | null }
type Job = { id: string; activity_id: string; inbox_uri: string; attempts: number; created_at: number }
type Target = { actor: string; inbox: string; key: string }
const leaseLength = 60_000
const dayLength = 86_400_000
export const dailyDeliveryBudget = 2000
const maxAttempts = 7
const retryWindow = 7 * dayLength
const retryDelays = [60_000, 300_000, 1_800_000, 7_200_000, 43_200_000, 86_400_000, 172_800_000]
const hasNoPredecessor = `NOT EXISTS (
  SELECT 1 FROM activities current JOIN activities older ON current.post_id=older.post_id AND older.post_version<current.post_version
  JOIN delivery_jobs j ON j.activity_id=older.id AND j.inbox_uri=delivery_jobs.inbox_uri
  WHERE current.id=delivery_jobs.activity_id AND j.status IN ('pending','retry','inflight')
)`
const remainingBudget = 'coalesce((SELECT attempts FROM delivery_usage WHERE day=?),0)<?'

export async function expand(db: D1Database, id: string, now: number) {
  const token = crypto.randomUUID()
  const claimed = await db.prepare(`UPDATE outbox_events SET status='expanding',lease_token=?,lease_until=?,attempt_count=attempt_count+1
    WHERE id=? AND next_attempt_at<=? AND (status='pending' OR (status='expanding' AND lease_until<=?))
    AND NOT EXISTS (
      SELECT 1 FROM activities current JOIN activities older ON current.post_id=older.post_id AND older.post_version<current.post_version
      JOIN outbox_events original ON original.activity_id=older.id
      WHERE current.id=outbox_events.activity_id AND (
        original.status IN ('pending','expanding') OR EXISTS (
          SELECT 1 FROM delivery_jobs j WHERE j.activity_id=older.id AND j.status IN ('pending','retry','inflight')
        )
      )
    ) RETURNING activity_id,cursor`).bind(token, now + leaseLength, id, now, now)
    .first<{ activity_id: string; cursor: string | null }>()
  if (!claimed) return
  const activity = await db.prepare('SELECT * FROM activities WHERE id=?').bind(claimed.activity_id).first<ActivityRow>()
  if (!activity) throw new Error('Missing activity')
  const event: Outbox = { ...activity, cursor: claimed.cursor }
  let targets: Target[]
  if (event.type === 'Accept') targets = event.recipient_inbox ? [{ actor: '', inbox: event.recipient_inbox, key: '' }] : []
  else if (event.type === 'Create') {
    targets = (await db.prepare(`SELECT actor_uri AS actor,coalesce(shared_inbox_uri,inbox_uri) AS inbox,actor_uri AS key
      FROM followers WHERE state='active' AND actor_uri>? AND created_at<=? ORDER BY actor_uri LIMIT 21`)
      .bind(event.cursor ?? '', event.created_at).all<Target>()).results
  } else {
    targets = (await db.prepare(`SELECT min(actor_uri) AS actor,inbox_uri AS inbox,inbox_uri AS key
      FROM delivery_audience WHERE post_id=? AND inbox_uri>? GROUP BY inbox_uri ORDER BY inbox_uri LIMIT 21`)
      .bind(event.post_id, event.cursor ?? '').all<Target>()).results
  }
  const page = targets.slice(0, 20)
  const cursor = page.at(-1)?.key ?? null
  const guard = "EXISTS (SELECT 1 FROM outbox_events WHERE id=? AND status='expanding' AND lease_token=?)"
  const statements: D1PreparedStatement[] = []
  for (const target of page) {
    const active = event.type === 'Create' ? `AND EXISTS (
      SELECT 1 FROM followers WHERE actor_uri=? AND state='active' AND coalesce(shared_inbox_uri,inbox_uri)=?
    )` : ''
    const condition = event.type === 'Create' ? [target.actor, target.inbox] : []
    statements.push(db.prepare(`INSERT OR IGNORE INTO delivery_jobs
      (id,activity_id,inbox_uri,status,next_retry_at,created_at,updated_at)
      SELECT ?,?,?,'pending',?,?,? WHERE ${guard} ${active}`)
      .bind(crypto.randomUUID(), event.id, target.inbox, now, now, now, id, token, ...condition))
    if (event.type === 'Create') {
      statements.push(db.prepare(`INSERT OR IGNORE INTO delivery_targets (activity_id,inbox_uri,actor_uri)
        SELECT ?,?,? WHERE ${guard} ${active}`)
        .bind(event.id, target.inbox, target.actor, id, token, ...condition))
    }
  }
  statements.push(db.prepare(`UPDATE outbox_events SET status=?,cursor=?,lease_token=NULL,lease_until=NULL
    WHERE id=? AND status='expanding' AND lease_token=?`).bind(targets.length > page.length ? 'pending' : 'expanded', cursor, id, token))
  await db.batch(statements)
}

export type Transport = (activity: ActivityRow, inbox: string) => Promise<{ status: number; retryAfter?: string }>
export async function deliver(db: D1Database, id: string, now: number, budget: number, transport: Transport) {
  const token = crypto.randomUUID()
  const day = Math.floor(now / dayLength)
  const guard = "EXISTS (SELECT 1 FROM delivery_jobs WHERE id=? AND status='inflight' AND lease_token=?)"
  const jobs = await db.batch<Job>([
    db.prepare(`UPDATE delivery_jobs SET status='inflight',lease_token=?,lease_until=?,attempts=attempts+1,updated_at=?
      WHERE id=? AND next_retry_at<=? AND attempts<? AND created_at>? AND (
        status IN ('pending','retry') OR (status='inflight' AND lease_until<=?)
      ) AND ${remainingBudget}
      AND EXISTS (SELECT 1 FROM outbox_events o WHERE o.activity_id=delivery_jobs.activity_id AND o.status='expanded')
      AND ${hasNoPredecessor} RETURNING id,activity_id,inbox_uri,attempts,created_at`)
      .bind(token, now + leaseLength, now, id, now, maxAttempts, now - retryWindow, now, day, budget),
    db.prepare(`INSERT INTO delivery_usage SELECT ?,1 WHERE ${guard}
      ON CONFLICT(day) DO UPDATE SET attempts=attempts+1`).bind(day, id, token),
    db.prepare(`INSERT OR IGNORE INTO delivery_audience
      SELECT a.post_id,d.actor_uri,j.inbox_uri,a.id FROM delivery_jobs j JOIN activities a ON a.id=j.activity_id
      JOIN delivery_targets d ON d.activity_id=a.id AND d.inbox_uri=j.inbox_uri
      JOIN followers f ON f.actor_uri=d.actor_uri AND f.state='active' AND coalesce(f.shared_inbox_uri,f.inbox_uri)=j.inbox_uri
      WHERE j.id=? AND j.lease_token=? AND a.type='Create'`).bind(id, token),
  ])
  const job = jobs[0]?.results[0]
  if (!job) {
    await db.prepare(`UPDATE delivery_jobs SET status='dead',last_error='retry window exhausted',updated_at=?,lease_token=NULL,lease_until=NULL
      WHERE id=? AND (status IN ('pending','retry') OR (status='inflight' AND lease_until<=?))
      AND (attempts>=? OR created_at<=?)`).bind(now, id, now, maxAttempts, now - retryWindow).run()
    return
  }
  const activity = await db.prepare('SELECT * FROM activities WHERE id=?').bind(job.activity_id).first<ActivityRow>()
  if (!activity) throw new Error('Missing activity')
  let status = 'cancelled'
  let error: string | null = null
  let retryAt = now
  const active = activity.type !== 'Create' || await db.prepare(`SELECT 1 FROM followers f
    JOIN delivery_targets d ON d.actor_uri=f.actor_uri WHERE d.activity_id=? AND d.inbox_uri=?
      AND f.state='active' AND coalesce(f.shared_inbox_uri,f.inbox_uri)=?`)
    .bind(job.activity_id, job.inbox_uri, job.inbox_uri).first()
  if (active && (activity.payload_json || activity.type === 'Accept' || activity.type === 'Delete')) {
    let response: Awaited<ReturnType<Transport>>
    try { response = await transport(activity, job.inbox_uri) }
    catch { response = { status: 0 } }
    const result = response.status
    if (result >= 200 && result < 300) status = 'succeeded'
    else {
      error = result ? 'HTTP ' + result : 'transport failure'
      status = (result === 0 || result === 429 || result >= 500) && job.attempts < maxAttempts ? 'retry' : 'dead'
      const header = response.retryAfter
      const retryAfter = header && /^\d+$/.test(header) ? Number(header) * 1000 : Date.parse(header ?? '') - now
      const backoff = retryDelays[job.attempts - 1] * (0.9 + Math.random() * 0.2)
      retryAt += Math.max(backoff, Math.min(dayLength, retryAfter || 0))
    }
  }
  await db.prepare(`UPDATE delivery_jobs SET status=?,last_error=?,next_retry_at=?,updated_at=?,lease_token=NULL,lease_until=NULL
    WHERE id=? AND status='inflight' AND lease_token=?`).bind(status, error, Math.floor(retryAt), now, id, token).run()
}

export async function dueMessages(db: D1Database, now: number, budget = dailyDeliveryBudget): Promise<Message[]> {
  const rows = await db.batch<Message>([
    db.prepare(`SELECT 'deliver' AS kind,delivery_jobs.id FROM delivery_jobs
      JOIN outbox_events o ON o.activity_id=delivery_jobs.activity_id
      WHERE o.status='expanded' AND (delivery_jobs.status IN ('pending','retry') OR (delivery_jobs.status='inflight' AND delivery_jobs.lease_until<=?))
      AND (delivery_jobs.attempts>=? OR delivery_jobs.created_at<=? OR
        (next_retry_at<=? AND ${remainingBudget} AND ${hasNoPredecessor}))
      ORDER BY next_retry_at,delivery_jobs.id LIMIT 10`)
      .bind(now, maxAttempts, now - retryWindow, now, Math.floor(now / dayLength), budget),
    db.prepare(`SELECT 'expand' AS kind,e.id FROM outbox_events e
      WHERE e.next_attempt_at<=? AND (e.status='pending' OR (e.status='expanding' AND e.lease_until<=?))
      AND NOT EXISTS (
        SELECT 1 FROM activities current JOIN activities older ON current.post_id=older.post_id AND older.post_version<current.post_version
        JOIN outbox_events original ON original.activity_id=older.id
        WHERE current.id=e.activity_id AND (original.status IN ('pending','expanding') OR EXISTS (
          SELECT 1 FROM delivery_jobs j WHERE j.activity_id=older.id AND j.status IN ('pending','retry','inflight')
        ))
      ) ORDER BY e.next_attempt_at,e.id LIMIT 10`).bind(now, now),
  ])
  return rows.flatMap(row => row.results)
}

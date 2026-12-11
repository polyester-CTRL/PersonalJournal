import { afterAll, beforeAll, expect, it } from 'vitest'
import { journalHarness } from '../fixtures/harness'
import { deliver, dueMessages, expand } from '../../packages/federation/delivery'
import type { ExportPage } from '../../packages/shared/post-export'
import { bodyByteLimit } from '../../packages/shared/post-limits'

let fixture: Awaited<ReturnType<typeof journalHarness>>
beforeAll(async () => { fixture = await journalHarness(true) }, 60000)
afterAll(async () => { await fixture?.harness.close() })
const note = { type: 'note', body: '日本語 & 日記', status: 'published', tags: ['日記'] }
function mutation(method: string, path: string, json: object, id = crypto.randomUUID(), origin = fixture.url.origin) {
  return fixture.admin.fetch(new URL('/api/v1/posts' + path, fixture.url), { method,
    body: JSON.stringify(json), headers: { 'Content-Type': 'application/json', Origin: origin,
      'Cf-Access-Jwt-Assertion': fixture.token, 'Idempotency-Key': id } })
}

it('rejects missing credentials, forged identities, expired tokens, wrong audiences, and cross-origin writes', async () => {
  const me = new URL('/api/v1/me', fixture.url)
  expect((await fixture.admin.fetch(me)).status).toBe(401)
  for (const token of ['invalid', await fixture.sign({ expires: 1 }), await fixture.sign({ audience: 'wrong' }),
    await fixture.sign({ subject: 'another-user' })]) {
    expect((await fixture.admin.fetch(me, { headers: { 'Cf-Access-Jwt-Assertion': token } })).status).toBe(401)
  }
  expect((await fixture.admin.fetch(me, { headers: { 'Cf-Access-Jwt-Assertion': fixture.token } })).status).toBe(200)
  expect((await mutation('POST', '', note, undefined, 'https://untrusted.example')).status).toBe(403)
  const production = fixture.harness.getWorker('journal-admin')
  expect((await production.fetch('http://localhost:8787/api/v1/me',
    { headers: { 'Cf-Access-Jwt-Assertion': fixture.token } })).status).toBe(401)
  expect((await production.fetch('http://localhost:8787/')).status).toBe(401)
})

it('serializes duplicate writes and edits and keeps drafts out of public HTML and RSS', async () => {
  const key = crypto.randomUUID()
  const [first, second] = await Promise.all([mutation('POST', '', note, key), mutation('POST', '', note, key)])
  expect(first.status).toBe(201)
  expect(second.status).toBe(201)
  const { id } = await first.json() as { id: string }
  expect(await second.json()).toMatchObject({ id, version: 1 })
  expect((await mutation('POST', '', { ...note, body: 'different' }, key)).status).toBe(409)
  const results = await Promise.all([
    mutation('PATCH', '/' + id, { ...note, expectedVersion: 1 }),
    mutation('PATCH', '/' + id, { ...note, expectedVersion: 1 }),
  ])
  expect(results.map(({ status }) => status).sort()).toEqual([200, 409])
  expect((await mutation('POST', '', { ...note, status: 'draft', body: 'draft-only-marker' })).status).toBe(201)
  const publicWorker = fixture.harness.getWorker('journal-public')
  const rss = await publicWorker.fetch('https://journal.example/rss.xml')
  expect(rss.headers.get('Content-Type')).toContain('application/rss+xml')
  const xml = await rss.text()
  expect(xml).toContain(id)
  expect(xml).not.toContain('draft-only-marker')
  const tag = await publicWorker.fetch('https://journal.example/tags/' + encodeURIComponent('日記'))
  expect(await tag.text()).toContain('日本語 &amp; 日記')
  expect((await mutation('DELETE', '/' + id, { expectedVersion: 2 })).status).toBe(200)
  expect((await publicWorker.fetch('https://journal.example/notes/' + id)).status).toBe(404)
  expect(await fixture.db.prepare('SELECT COUNT(*) AS count FROM post_revisions WHERE post_id=?').bind(id).first('count')).toBe(0)
})

it('deduplicates shared inboxes, resumes after a retry and lease expiry, and preserves Delete order', async () => {
  const { db } = fixture
  const begin = Date.now() - 1000
  const shared = 'https://peer.example/inbox'
  for (const n of [1, 2]) {
    await db.prepare("INSERT INTO followers VALUES (?,?,?,?,'active',?,?)")
      .bind('https://peer.example/actor/' + n, shared + '/' + n, shared, 'https://peer.example/follow/' + n, begin, begin).run()
  }
  const posted = await mutation('POST', '', { ...note, federate: true })
  expect(posted.status).toBe(201)
  const { id } = await posted.json() as { id: string }
  const now = Date.now() + 1000
  const messages = await dueMessages(db, now)
  expect(messages).toHaveLength(1)
  await expand(db, messages[0].id, now)
  await expand(db, messages[0].id, now)
  const deliveries = await dueMessages(db, now)
  expect(deliveries).toHaveLength(1)
  const job = deliveries[0].id
  const calls: string[] = []
  await deliver(db, job, now, 2000, async (activity, inbox) => {
    expect(inbox).toBe(shared)
    calls.push(activity.id)
    return { status: 429, retryAfter: '7200' }
  })
  expect(await dueMessages(db, now + 1)).toEqual([])
  const retry = now + 7_200_001
  await db.prepare("UPDATE delivery_jobs SET status='inflight',lease_token='lost',lease_until=? WHERE id=?")
    .bind(retry + 30_000, job).run()
  expect(await dueMessages(db, retry)).toEqual([])
  await deliver(db, job, retry + 30_001, 2000, async activity => {
    calls.push(activity.id)
    return { status: 202 }
  })
  expect(calls).toHaveLength(2)
  expect(calls[0]).toBe(calls[1])
  await db.prepare("UPDATE followers SET state='removed'").run()
  expect((await mutation('DELETE', '/' + id, { expectedVersion: 1 })).status).toBe(200)
  const [deleteEvent] = await dueMessages(db, retry + 30_002)
  expect(deleteEvent.kind).toBe('expand')
  await expand(db, deleteEvent.id, retry + 30_002)
  const [deleteJob] = await dueMessages(db, retry + 30_002)
  expect(deleteJob.kind).toBe('deliver')
  const deliverySummary = await fixture.admin.fetch(new URL('/api/v1/deliveries', fixture.url), {
    headers: { 'Cf-Access-Jwt-Assertion': fixture.token },
  })
  expect(await deliverySummary.json()).toMatchObject({ summary: { pending: 1, dead: 0, oldest: retry + 30_002, unexpanded: 0 } })
  await deliver(db, deleteJob.id, retry + 30_002, 2000, async (activity, inbox) => {
    expect(inbox).toBe(shared)
    expect(activity.type).toBe('Delete')
    expect(activity.object_uri).toBe('https://journal.example/ap/objects/' + id)
    return { status: 200 }
  })
  expect(await db.prepare('SELECT status FROM delivery_jobs WHERE id=?').bind(deleteJob.id).first('status')).toBe('succeeded')
  expect(await db.prepare("SELECT payload_json FROM activities WHERE id=?").bind(calls[0]).first('payload_json')).toBeNull()
})

it('publishes a Markdown article, paginates mixed posts, and exports original content', async () => {
  const article = { type: 'article', title: '日記の見出し', body: '## Markdown見出し\n\n[link](https://example.com)', tags: ['記事'],
    status: 'published', slug: 'markdown-entry', summary: '記事の要約' }
  const published = await mutation('POST', '', article)
  expect(published.status).toBe(201)
  expect(await published.json()).toMatchObject({ url: 'https://journal.example/blog/markdown-entry' })
  const publicWorker = fixture.harness.getWorker('journal-public')
  const entry = await publicWorker.fetch('https://journal.example/blog/markdown-entry')
  expect(entry.status).toBe(200)
  expect(entry.headers.get('Cache-Control')).toBe('no-store')
  expect(entry.headers.get('Content-Security-Policy')).toContain("frame-ancestors 'none'")
  const entryHtml = await entry.text()
  expect(entryHtml).toContain('<h2>Markdown見出し</h2>')
  expect(entryHtml).toContain('rel="canonical" href="https://journal.example/blog/markdown-entry"')
  const head = await publicWorker.fetch('https://journal.example/blog/markdown-entry', { method: 'HEAD' })
  expect(head.status).toBe(200)
  expect(await head.text()).toBe('')
  expect((await publicWorker.fetch('https://journal.example/?cursor=invalid')).status).toBe(400)
  expect(await (await publicWorker.fetch('https://journal.example/blog.xml')).text()).toContain('markdown-entry')
  const now = Date.now()
  await fixture.db.batch(Array.from({ length: 20 }, (_, i) => fixture.db.prepare(`INSERT INTO posts
      (id,type,status,body,body_html,federate,version,created_at,updated_at,published_at,mutation_token)
      VALUES (?,'note','published',?,?,0,1,?,?,?,?)`)
    .bind(crypto.randomUUID(), 'page-fixture-' + i, '<p>page-fixture-' + i + '</p>', now, now, now + i, crypto.randomUUID())))
  const first = await (await publicWorker.fetch('https://journal.example/')).text()
  const nextPath = /href="(\?cursor=[^"]+)"/.exec(first)?.[1]
  expect(nextPath).toBeDefined()
  expect(first).not.toContain('日記の見出し')
  expect(await (await publicWorker.fetch('https://journal.example/' + nextPath)).text()).toContain('日記の見出し')
  const exported = await fixture.admin.fetch(new URL('/api/v1/export', fixture.url), {
    headers: { 'Cf-Access-Jwt-Assertion': fixture.token },
  })
  expect(exported.status).toBe(200)
  expect(exported.headers.get('Cache-Control')).toBe('no-store')
  expect(await exported.json()).toMatchObject({ version: 1, posts: expect.arrayContaining([expect.objectContaining({
    slug: 'markdown-entry', body: article.body, tags: article.tags,
  })]) })
  const plan = await fixture.db.prepare(`EXPLAIN QUERY PLAN SELECT id FROM posts
    WHERE status='published' ORDER BY published_at DESC,id DESC LIMIT 21`).all<{ detail: string }>()
  expect(plan.results.map(row => row.detail).join(' ')).toContain('posts_timeline')
  const admin = await fixture.admin.fetch(new URL('/api/v1/posts', fixture.url), {
    headers: { 'Cf-Access-Jwt-Assertion': fixture.token },
  })
  const page = await admin.json() as { items: { id: string }[]; cursor: string | null }
  expect(page.items).toHaveLength(20)
  expect(Object.keys(page.items[0]).sort()).toEqual(['id', 'status', 'title', 'type', 'updated_at', 'version'])
  expect(page.cursor).toBeTruthy()
  const adminPlan = await fixture.db.prepare(`EXPLAIN QUERY PLAN SELECT id,title,status,type,updated_at,version FROM posts
    WHERE status <> 'deleted' ORDER BY updated_at DESC,id DESC LIMIT 21`).all<{ detail: string }>()
  expect(adminPlan.results.map(row => row.detail).join(' ')).toContain('posts_admin_list')
})

it('exports all posts in bounded pages and rejects a cursor after an edit or deletion', async () => {
  const headers = { 'Cf-Access-Jwt-Assertion': fixture.token }
  const pageUrl = new URL('/api/v1/export/page', fixture.url)
  const fetchPage = (cursor?: string) => fixture.admin.fetch(cursor ? `${pageUrl.href}?cursor=${encodeURIComponent(cursor)}` : pageUrl, { headers })
  expect((await fixture.admin.fetch(pageUrl)).status).toBe(401)
  expect((await fetchPage('invalid')).status).toBe(422)

  const body = 'a'.repeat(bodyByteLimit)
  const article = { type: 'article', title: '最大長の記事', body, status: 'draft', tags: ['z', 'a'] }
  const createKey = crypto.randomUUID()
  const created = await mutation('POST', '', article, createKey)
  expect(created.status).toBe(201)
  const { id } = await created.json() as { id: string }
  const now = Date.now()
  const { results: existing } = await fixture.db.prepare("SELECT id FROM posts WHERE status<>'deleted'").all<{ id: string }>()
  const ids = Array.from({ length: 100 - existing.length }, () => crypto.randomUUID())
  await fixture.db.batch(ids.map(id => fixture.db.prepare(`INSERT INTO posts
      (id,type,status,body,body_html,federate,version,created_at,updated_at,mutation_token)
      VALUES (?,'note','draft','original','original',0,1,?,?,?)`)
    .bind(id, now, now, crypto.randomUUID())))

  const head = await fetchPage()
  expect(head.status).toBe(200)
  expect(head.headers.get('Cache-Control')).toBe('no-store')
  const first = await head.json() as ExportPage
  expect(first.cursor).toBeTruthy()
  expect((await mutation('POST', '', article, createKey)).status).toBe(201)

  const posts = [...first.posts]
  let cursor = first.cursor
  for (let page = 1; cursor && page < 20; page++) {
    const response = await fetchPage(cursor)
    expect(response.status).toBe(200)
    const next = await response.json() as ExportPage
    expect(next.posts).toHaveLength(5)
    posts.push(...next.posts)
    cursor = next.cursor
  }
  expect(cursor).toBeNull()
  expect(posts.map(post => post.id)).toEqual([...ids, ...existing.map(row => row.id)].sort())
  expect(posts.find(post => post.id === id)).toMatchObject({ body, tags: ['a', 'z'], status: 'draft', federate: false })
  const legacy = await fixture.admin.fetch(new URL('/api/v1/export', fixture.url), { headers })
  expect(legacy.status).toBe(422)
  expect(legacy.headers.get('Content-Disposition')).toBeNull()

  expect((await mutation('PATCH', '/' + id, { ...article, body: '更新', tags: [], expectedVersion: 1 })).status).toBe(200)
  expect((await fetchPage(first.cursor!)).status).toBe(409)
  const afterEdit = await (await fetchPage()).json() as ExportPage
  expect((await mutation('DELETE', '/' + id, { expectedVersion: 2 })).status).toBe(200)
  expect((await fetchPage(afterEdit.cursor!)).status).toBe(409)
}, 30000)

it('rescans independent deliveries while older versions wait and expires jobs despite budget exhaustion', async ({ onTestFinished }) => {
  const { db, harness } = await journalHarness()
  onTestFinished(() => harness.close())
  const now = Date.UTC(2026, 11, 9, 12)
  const day = 86_400_000
  const created = now - 1000
  const inbox = 'https://peer.example/recovery-fixture'
  const post = crypto.randomUUID()
  const statements = [db.prepare(`INSERT INTO posts
    (id,type,status,body,body_html,federate,version,created_at,updated_at,published_at,mutation_token)
    VALUES (?,'note','published','fixture','fixture',1,1,?,?,?,?)`).bind(post, created, created, created, post)]
  for (let version = 1; version <= 11; version++) {
    const id = `recovery-dependent-${version}`
    statements.push(
      db.prepare(`INSERT INTO activities (id,post_id,type,actor_uri,object_uri,post_version,created_at)
        VALUES (?,?,'Update','fixture','fixture',?,?)`).bind(id, post, version, created),
      db.prepare(`INSERT INTO outbox_events (id,activity_id,status,next_attempt_at,created_at)
        VALUES (?,?,'expanded',?,?)`).bind(id, id, created, created),
      db.prepare(`INSERT INTO delivery_jobs (id,activity_id,inbox_uri,status,next_retry_at,created_at,updated_at)
        VALUES (?,?,?,'retry',?,?,?)`).bind(id, id, inbox, version === 1 ? now + 1000 : created, created, created),
    )
  }
  for (const id of ['recovery-independent', 'recovery-expired']) {
    const expired = id === 'recovery-expired'
    statements.push(
      db.prepare(`INSERT INTO activities (id,type,actor_uri,object_uri,created_at)
        VALUES (?,'Accept','fixture','fixture',?)`).bind(id, created),
      db.prepare(`INSERT INTO outbox_events (id,activity_id,status,next_attempt_at,created_at)
        VALUES (?,?,'expanded',?,?)`).bind(id, id, created, created),
      db.prepare(`INSERT INTO delivery_jobs (id,activity_id,inbox_uri,status,next_retry_at,created_at,updated_at)
        VALUES (?,?,?,'retry',?,?,?)`).bind(id, id, inbox, expired ? now + 1000 : now, expired ? now - 7 * day : created, now),
    )
  }
  await db.batch(statements)
  await db.prepare(`UPDATE delivery_jobs SET status='inflight',lease_token='expired-fixture',lease_until=?
    WHERE id='recovery-expired'`).bind(now - 1).run()
  expect((await dueMessages(db, now)).map(message => message.id)).toEqual(['recovery-independent', 'recovery-expired'])
  await db.prepare('INSERT INTO delivery_usage VALUES (?,?)').bind(Math.floor(now / day), 1).run()
  expect((await dueMessages(db, now, 1)).map(message => message.id)).toEqual(['recovery-expired'])
  await deliver(db, 'recovery-expired', now, 1, () => { throw new Error('Expired work must not reach transport') })
  expect(await db.prepare("SELECT status,lease_token,lease_until FROM delivery_jobs WHERE id='recovery-expired'").first())
    .toEqual({ status: 'dead', lease_token: null, lease_until: null })
  expect((await dueMessages(db, now + day, 1)).map(message => message.id)).toEqual(['recovery-independent', 'recovery-dependent-1'])

  const sent: string[] = []
  const id = 'recovery-independent'
  const state = () => db.prepare('SELECT status,last_error,next_retry_at FROM delivery_jobs WHERE id=?').bind(id)
    .first<{ status: string; last_error: string | null; next_retry_at: number }>()
  await deliver(db, id, now + day, 3, async activity => {
    sent.push(activity.id)
    return { status: 500 }
  })
  const afterServerError = await state()
  expect(afterServerError).toMatchObject({ status: 'retry', last_error: 'HTTP 500' })
  await deliver(db, id, afterServerError!.next_retry_at, 3, async activity => {
    sent.push(activity.id)
    throw new DOMException('Timed out', 'TimeoutError')
  })
  const afterTimeout = await state()
  expect(afterTimeout).toMatchObject({ status: 'retry', last_error: 'transport failure' })
  await deliver(db, id, afterTimeout!.next_retry_at, 3, async activity => {
    sent.push(activity.id)
    return { status: 202 }
  })
  expect(await state()).toMatchObject({ status: 'succeeded', last_error: null })
  expect(sent).toEqual([id, id, id])
})

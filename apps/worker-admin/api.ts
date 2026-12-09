import { Hono } from 'hono'
import { routePath } from 'hono/route'
import type { verifyAccess } from './auth'
import type { AdminEnv } from './auth'
import { listAdminPosts, postDetails } from '../../packages/db/read'
import { readExportPage } from '../../packages/db/post-export'
import { mutatePost, MutationError, type Action } from '../../packages/db/mutations'
import { decodeCursor } from '../../packages/shared/cursor'
import { postInput, versionInput } from '../../packages/shared/input'
import { readBody } from '../../packages/shared/body'
import { renderBody } from '../../packages/markdown/render'
import { exportMarkdown } from '../../packages/shared/post-export'

type Context = import('hono').Context<{ Bindings: AdminEnv; Variables: { identity: { id?: string } } }>
const idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const error = (c: Context, status: 401 | 403 | 404 | 409 | 422 | 503, code: string, message: string) =>
  c.json({ error: { code, message } }, status)
const editableFields = ['title', 'summary', 'slug', 'body', 'tags']
function inputError(c: Context, issues: readonly { path: PropertyKey[]; message: string; code: string }[]) {
  const fields: Record<string, string> = {}
  for (const issue of issues) {
    const field = issue.path[0]
    if (typeof field !== 'string' || !editableFields.includes(field) || fields[field]) continue
    fields[field] = issue.code === 'invalid_type' ? 'この項目の入力形式を確認してください' : issue.message
  }
  return c.json({ error: { code: 'invalid_input', message: '入力内容を確認してください', fields } }, 422)
}

export function createAdmin(authenticate: typeof verifyAccess) {
  const app = new Hono<{ Bindings: AdminEnv; Variables: { identity: { id?: string } } }>()
  app.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store')
    c.header('X-Content-Type-Options', 'nosniff')
    c.header('Referrer-Policy', 'no-referrer')
    c.header('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; worker-src 'self'; manifest-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
    const identity = new URL(c.req.url).origin === c.env.ADMIN_ORIGIN
      ? await authenticate(c.req.raw, c.env) : undefined
    if (!identity) return error(c, 401, 'unauthorized', '認証が必要です')
    c.set('identity', identity)
    return next()
  })
  app.get('/api/v1/me', c => c.json(c.get('identity')))
  app.get('/api/v1/posts', async c => {
    const { status, type, cursor } = c.req.query()
    if ((status !== undefined && status !== 'draft' && status !== 'published') ||
        (type !== undefined && type !== 'note' && type !== 'article')) {
      return error(c, 422, 'invalid_input', '絞り込み条件が無効です')
    }
    try { decodeCursor(cursor) } catch { return error(c, 422, 'invalid_cursor', 'カーソルが無効です') }
    return c.json(await listAdminPosts(c.env.DB, { status, type, cursor }))
  })
  app.get('/api/v1/posts/:id', async c => {
    const post = await postDetails(c.env.DB, { id: c.req.param('id') })
    return post ? c.json(post) : error(c, 404, 'not_found', '投稿が見つかりません')
  })
  const write = (action: Action) => async (c: Context) => {
    if (c.req.header('Origin') !== c.env.ADMIN_ORIGIN) return error(c, 403, 'origin', '送信元が無効です')
    const key = c.req.header('Idempotency-Key')
    const id = action === 'create' ? crypto.randomUUID() : c.req.param('id')
    if (!key || !idPattern.test(key) || !id || !idPattern.test(id) ||
        c.req.header('Content-Type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json') {
      return error(c, 422, 'invalid_input', '入力形式が無効です')
    }
    const bytes = await readBody(c.req.raw, 400_000)
    if (!bytes) return error(c, 422, 'body_size', '本文が大きすぎます')
    const raw = new TextDecoder().decode(bytes)
    let json: unknown
    try { json = JSON.parse(raw) } catch { return error(c, 422, 'invalid_json', 'JSON形式が無効です') }
    const result = (action === 'create' || action === 'edit' ? postInput : versionInput).safeParse(json)
    if (!result.success) return inputError(c, result.error.issues)
    if (action !== 'create' && !result.data.expectedVersion) {
      return error(c, 422, 'invalid_input', '入力内容を確認してください')
    }
    const fingerprint = new TextEncoder().encode(c.req.method + '\n' + c.req.path + '\n' + raw)
    const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', fingerprint)))
      .map(byte => byte.toString(16).padStart(2, '0')).join('')
    try {
      const saved = await mutatePost(c.env, action, id, result.data, key.toLowerCase(), hash)
      return c.json(saved.body, saved.status)
    } catch (cause) {
      if (cause instanceof MutationError) return error(c, cause.status, 'mutation', cause.message)
      throw cause
    }
  }
  app.post('/api/v1/posts', write('create'))
  app.patch('/api/v1/posts/:id', write('edit'))
  app.post('/api/v1/posts/:id/publish', write('publish'))
  app.delete('/api/v1/posts/:id', write('delete'))
  app.post('/api/v1/preview', async c => {
    if (c.req.header('Origin') !== c.env.ADMIN_ORIGIN) return error(c, 403, 'origin', '送信元が無効です')
    if (c.req.header('Content-Type')?.split(';')[0]?.trim() !== 'application/json') {
      return error(c, 422, 'invalid_input', '入力形式が無効です')
    }
    const bytes = await readBody(c.req.raw, 400_000)
    let value: unknown
    try { value = bytes && JSON.parse(new TextDecoder().decode(bytes)) } catch { value = null }
    const input = postInput.safeParse(value)
    if (!input.success) return inputError(c, input.error.issues)
    return c.json({ html: renderBody(input.data.type, input.data.body) })
  })
  app.get('/api/v1/followers', async c => {
    const after = c.req.query('cursor') ?? ''
    if (after.length > 2048) return error(c, 422, 'invalid_cursor', 'カーソルが無効です')
    const { results } = await c.env.DB.prepare(`SELECT actor_uri,state,updated_at FROM followers
      WHERE actor_uri>? ORDER BY actor_uri LIMIT 21`).bind(after).all<{ actor_uri: string }>()
    return c.json({ items: results.slice(0, 20), cursor: results.length > 20 ? results[19].actor_uri : null })
  })
  app.get('/api/v1/deliveries', async c => {
    const status = c.req.query('status') || ''
    if (status && !['pending', 'inflight', 'succeeded', 'retry', 'dead', 'cancelled'].includes(status)) {
      return error(c, 422, 'invalid_input', '状態が無効です')
    }
    let cursor: ReturnType<typeof decodeCursor>
    try { cursor = decodeCursor(c.req.query('cursor') ?? null) } catch { return error(c, 422, 'invalid_cursor', 'カーソルが無効です') }
    const [jobs, summary, outbox] = await c.env.DB.batch<Record<string, string | number | null>>([
      c.env.DB.prepare(`SELECT j.id,j.status,j.attempts,j.created_at,j.next_retry_at,j.last_error,a.type
        FROM delivery_jobs j JOIN activities a ON a.id=j.activity_id WHERE (?='' OR j.status=?)
        AND (j.created_at<? OR (j.created_at=? AND j.id<?))
        ORDER BY j.created_at DESC,j.id DESC LIMIT 21`)
        .bind(status, status, cursor?.time ?? Number.MAX_SAFE_INTEGER, cursor?.time ?? 0, cursor?.id ?? ''),
      c.env.DB.prepare(`SELECT count(*) FILTER (WHERE status IN ('pending','retry','inflight')) AS pending,
        count(*) FILTER (WHERE status='dead') AS dead,
        min(created_at) FILTER (WHERE status IN ('pending','retry','inflight')) AS oldest
        FROM delivery_jobs WHERE status IN ('pending','retry','inflight','dead')`),
      c.env.DB.prepare("SELECT count(*) AS unexpanded FROM outbox_events WHERE status IN ('pending','expanding')"),
    ])
    const last = jobs.results[19]
    return c.json({ status: 'paused', items: jobs.results.slice(0, 20),
      cursor: jobs.results.length > 20 && last ? last.created_at + '.' + last.id : null,
      summary: { ...summary.results[0], ...outbox.results[0] } })
  })
  app.post('/api/v1/deliveries/:id/retry', async c => {
    if (c.req.header('Origin') !== c.env.ADMIN_ORIGIN) return error(c, 403, 'origin', '送信元が無効です')
    const id = c.req.param('id')
    const key = c.req.header('Idempotency-Key')?.toLowerCase()
    if (!key || !idPattern.test(key) || !idPattern.test(id) ||
      c.req.header('Content-Type')?.split(';')[0]?.trim() !== 'application/json') {
      return error(c, 422, 'invalid_input', '入力形式が無効です')
    }
    const bytes = await readBody(c.req.raw, 16)
    if (!bytes || new TextDecoder().decode(bytes).trim() !== '{}') return error(c, 422, 'invalid_input', '入力形式が無効です')
    const now = Date.now()
    const marker = crypto.randomUUID()
    await c.env.DB.batch([
      c.env.DB.prepare(`INSERT OR IGNORE INTO delivery_retries
        SELECT ?,j.id,?,? FROM delivery_jobs j JOIN activities a ON a.id=j.activity_id
        WHERE j.id=? AND j.status IN ('dead','retry')
        AND (a.payload_json IS NOT NULL OR a.type IN ('Delete','Accept'))
        AND NOT EXISTS (SELECT 1 FROM activities newer JOIN outbox_events o ON o.activity_id=newer.id
          WHERE newer.post_id=a.post_id AND newer.post_version>a.post_version AND o.status IN ('expanding','expanded'))`)
        .bind(key, now, marker, id),
      c.env.DB.prepare(`UPDATE delivery_jobs SET status='pending',attempts=0,lease_token=NULL,lease_until=NULL,
        next_retry_at=?,created_at=?,updated_at=?,last_error=NULL
        WHERE id=? AND EXISTS (SELECT 1 FROM delivery_retries WHERE key=? AND mutation_token=?)`)
        .bind(now, now, now, id, key, marker),
    ])
    const saved = await c.env.DB.prepare('SELECT job_id FROM delivery_retries WHERE key=?').bind(key).first<string>('job_id')
    return saved === id ? c.json({ id, status: 'paused' }) : error(c, 409, 'retry_conflict', 'この配送は再登録できません')
  })
  app.get('/api/v1/export', async c => {
    const markdown = c.req.query('format') === 'markdown'
    const page = await readExportPage(c.env.DB, 24)
    if (!page) throw new Error('Unexpected export revision conflict')
    if (page.cursor) return error(c, 422, 'use_paginated_export', '投稿が25件以上あります。管理画面からエクスポートしてください')
    const { version, posts } = page
    posts.sort((a, b) => b.updated_at - a.updated_at || (a.id < b.id ? 1 : -1))
    return c.body(markdown ? posts.map(exportMarkdown).join('') : JSON.stringify({ version, posts }), 200, {
      'Content-Type': (markdown ? 'text/markdown' : 'application/json') + '; charset=utf-8',
      'Content-Disposition': 'attachment; filename="journal.' + (markdown ? 'md' : 'json') + '"',
    })
  })
  app.get('/api/v1/export/page', async c => {
    const cursor = c.req.query('cursor')
    const [revision, after, extra] = cursor?.split('.', 3) ?? []
    if (cursor !== undefined && (extra !== undefined || !/^[0-9a-f]{32}$/.test(revision) || !idPattern.test(after))) {
      return error(c, 422, 'invalid_cursor', 'カーソルが無効です')
    }
    const page = await readExportPage(c.env.DB, 5, after, revision)
    return page ? c.json(page) : error(c, 409, 'export_changed', '取得中に投稿が変更されました。最初からやり直してください')
  })
  app.all('/api/*', c => error(c, 404, 'not_found', 'APIが見つかりません'))
  app.get('*', c => c.env.ASSETS.fetch(c.req.raw))
  app.notFound(c => error(c, 404, 'not_found', 'ページが見つかりません'))
  app.onError((cause, c) => {
    const requestId = crypto.randomUUID()
    const category = cause.message.startsWith('D1_ERROR') ? 'd1' :
      cause.name === 'AbortError' || cause.name === 'TimeoutError' ? 'timeout_or_abort' : 'unexpected'
    // Use the registered route and a fixed classification. Request URLs and error messages may contain private data.
    console.error(JSON.stringify({ event: 'admin_request_failed', requestId, route: routePath(c), category, status: 503 }))
    c.header('X-Request-Id', requestId)
    return error(c, 503, 'unavailable', '一時的に処理できません')
  })
  return app
}

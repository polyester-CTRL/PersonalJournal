import type { PostInput } from '../shared/input'
import { postPath, type SiteEnv } from '../shared/config'
import { postDetails } from './read'
import { renderBody } from '../markdown/render'
import { postEvent } from '../federation/events'

export type Action = 'create' | 'edit' | 'publish' | 'delete'
type Saved = { request_hash: string; response_json: string; response_code: number }

export class MutationError extends Error {
  constructor(public status: 404 | 409 | 422, message: string) { super(message) }
}

export async function mutatePost(env: SiteEnv, action: Action, id: string, input: Partial<PostInput>,
  key: string, requestHash: string) {
  const { DB: db } = env
  const savedResponse = () => db.prepare('SELECT request_hash,response_json,response_code FROM idempotency_keys WHERE key=?')
    .bind(key).first<Saved>()
  const replay = (saved: Saved) => {
    if (saved.request_hash !== requestHash) throw new MutationError(409, '同じキーが別の操作で使われています')
    return { body: JSON.parse(saved.response_json), status: saved.response_code as 200 | 201 }
  }
  const previous = await savedResponse()
  if (previous) return replay(previous)
  const current = action === 'create' ? undefined : await postDetails(db, { id })
  if (action !== 'create' && !current) {
    const concurrent = await savedResponse()
    if (concurrent) return replay(concurrent)
    throw new MutationError(404, '投稿が見つかりません')
  }
  if (current && current.version !== input.expectedVersion) {
    const concurrent = await savedResponse()
    if (concurrent) return replay(concurrent)
    throw new MutationError(409, '投稿が更新されています')
  }
  if (action === 'publish' && current?.status !== 'draft') throw new MutationError(409, '公開済みです')
  const editing = action === 'create' || action === 'edit'
  const type = editing ? input.type! : current!.type
  const status = action === 'delete' ? 'deleted' : action === 'publish' ? 'published' : input.status!
  const title = type === 'article' && status !== 'deleted' ? (editing ? input.title : current?.title) ?? null : null
  const body = status === 'deleted' ? '' : editing ? input.body! : current!.body
  const summary = type === 'article' && status !== 'deleted' ? (editing ? input.summary : current?.summary) ?? null : null
  const federate = editing ? input.federate! : current!.federate
  if (current?.status === 'published' && (status === 'draft' || type !== current.type ||
    federate !== current.federate || (input.slug !== undefined && input.slug !== current.slug))) {
    throw new MutationError(409, '公開済みの投稿形式、連合設定、URLは固定です')
  }
  if (status === 'published' && (!body.trim() || (type === 'article' && !title))) {
    throw new MutationError(422, '公開には本文と、記事の場合はタイトルが必要です')
  }
  const slug = type === 'article' ? current?.status === 'published' ? current.slug :
    input.slug ?? current?.slug ?? (status === 'published' ? id : null) : null
  const html = status === 'deleted' ? '' : editing ? renderBody(type, body) : current!.body_html
  const now = Date.now()
  const token = crypto.randomUUID()
  const version = (current?.version ?? 0) + 1
  const published = current?.published_at ?? (status === 'published' ? now : null)
  const values = [type, status, slug, title, body, html, summary, Number(federate), version, now,
    published, status === 'deleted' ? now : null, token]
  const available = 'NOT EXISTS (SELECT 1 FROM idempotency_keys WHERE key=?)'
  const changed = 'EXISTS (SELECT 1 FROM posts WHERE id=? AND mutation_token=?)'
  const statements = [current
    ? db.prepare(`UPDATE posts SET type=?,status=?,slug=?,title=?,body=?,body_html=?,summary=?,federate=?,version=?,
        updated_at=?,published_at=?,deleted_at=?,mutation_token=? WHERE id=? AND version=? AND ${available}`)
        .bind(...values, id, current.version, key)
    : db.prepare(`INSERT INTO posts
        (type,status,slug,title,body,body_html,summary,federate,version,updated_at,published_at,deleted_at,mutation_token,id,created_at)
        SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,?,? WHERE ${available}`).bind(...values, id, now, key)]
  const tags = editing ? Array.from(new Set(input.tags ?? [])) : current?.tags ?? []
  if (editing || status === 'deleted') {
    statements.push(db.prepare(`DELETE FROM post_tags WHERE post_id=? AND ${changed}`).bind(id, id, token))
    for (const tag of status === 'deleted' ? [] : tags) {
      statements.push(db.prepare(`INSERT OR IGNORE INTO tags SELECT ? WHERE ${changed}`).bind(tag, id, token))
      statements.push(db.prepare(`INSERT INTO post_tags SELECT ?,? WHERE ${changed}`).bind(id, tag, id, token))
    }
  }
  if (status === 'published') {
    statements.push(db.prepare(`INSERT INTO post_revisions
      SELECT id,version,title,body,summary,body_html,updated_at FROM posts WHERE id=? AND mutation_token=?`).bind(id, token))
  } else if (status === 'deleted') {
    statements.push(db.prepare(`DELETE FROM post_revisions WHERE post_id=? AND ${changed}`).bind(id, id, token))
  }
  const response = { id, status, version,
    url: status === 'published' ? new URL(postPath({ type, slug, id }), env.BASE_URL).href : null,
    federationStatus: federate && published !== null ? 'paused' : 'disabled' }
  const responseCode = action === 'create' ? 201 : 200
  if (federate && published !== null) {
    const kind = status === 'deleted' ? 'Delete' : current?.status === 'published' ? 'Update' : 'Create'
    statements.push(...postEvent(env, id, version, kind,
      { type, body, html, title, summary, url: response.url, published, tags }, token, now))
  }
  statements.push(db.prepare(`INSERT INTO idempotency_keys
    SELECT ?,?,?,?,?,? WHERE ${changed}`).bind(key, requestHash, id, responseCode, JSON.stringify(response), now, id, token))
  try {
    await db.batch(statements)
  } catch (error) {
    if (String(error).includes('UNIQUE constraint failed: posts.slug')) throw new MutationError(409, 'このURLは使用済みです')
    throw error
  }
  const result = await savedResponse()
  if (!result) throw new MutationError(409, '投稿が更新されています')
  return replay(result)
}

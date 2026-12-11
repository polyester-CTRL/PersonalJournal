import { decodeCursor } from '../shared/cursor'
import { listPage, pageSize } from './pagination'
import type { Post } from './schema'

type PublicListItem = Pick<Post, 'id' | 'type' | 'slug' | 'title' | 'summary' | 'published_at' | 'body' | 'body_html'>
type PublicListFilters = { type?: Post['type']; cursor?: string | null; tag?: string }

export async function listPublicPosts(db: D1Database, { type, cursor, tag }: PublicListFilters, feed = false) {
  const conditions = ["status = 'published'"]
  const values: Array<string | number> = []
  const position = decodeCursor(cursor ?? null)
  if (type) {
    conditions.push('type = ?')
    values.push(type)
  }
  if (position) {
    conditions.push('(published_at, id) < (?, ?)')
    values.push(position.time, position.id)
  }
  if (tag) {
    conditions.push('EXISTS (SELECT 1 FROM post_tags WHERE post_id = posts.id AND tag_id = ?)')
    values.push(tag)
  }
  const bodyHtml = feed ? 'body_html' : "CASE WHEN type = 'note' THEN body_html ELSE '' END"
  const body = feed ? "CASE WHEN title IS NULL OR title = '' THEN body ELSE '' END" : "''"
  const { results } = await db.prepare(`SELECT id, type, slug, title, summary, published_at,
    ${bodyHtml} AS body_html, ${body} AS body
    FROM posts WHERE ${conditions.join(' AND ')}
    ORDER BY published_at DESC, id DESC LIMIT ?`).bind(...values, pageSize + 1).all<PublicListItem>()
  return listPage(results, row => row.published_at)
}

export async function publicPostDetails(db: D1Database, type: Post['type'], value: string) {
  const identifier = type === 'article' ? 'slug' : 'id'
  const row = await db.prepare(`SELECT type, title, body, body_html, summary, published_at,
    (SELECT json_group_array(tag_id ORDER BY tag_id) FROM post_tags WHERE post_id = posts.id) AS tag_json
    FROM posts WHERE status = 'published' AND type = ? AND ${identifier} = ?`).bind(type, value)
    .first<Pick<Post, 'type' | 'title' | 'body' | 'body_html' | 'summary' | 'published_at'> & { tag_json: string }>()
  if (!row) return undefined
  const { tag_json, ...post } = row
  return { ...post, tags: JSON.parse(tag_json) as string[] }
}

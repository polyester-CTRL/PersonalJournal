import { and, desc, eq, exists, lt, or, sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/d1'
import { posts, postTags, type Post } from './schema'
import { decodeCursor } from '../shared/cursor'

type ListFilters = {
  status?: Post['status']; type?: Post['type']; cursor?: string | null; tag?: string; admin?: boolean
}

function listQuery(db: D1Database, filters: ListFilters) {
  const connection = drizzle(db)
  const time = filters.admin ? posts.updated_at : posts.published_at
  const cursor = decodeCursor(filters.cursor ?? null)
  const where = and(
    filters.status ? eq(posts.status, filters.status) : sql`${posts.status} <> 'deleted'`,
    filters.type && eq(posts.type, filters.type),
    cursor ? or(lt(time, cursor.time), and(eq(time, cursor.time), lt(posts.id, cursor.id))) : undefined,
    filters.tag ? exists(connection.select({ tag: postTags.tag_id }).from(postTags)
      .where(and(eq(postTags.post_id, posts.id), eq(postTags.tag_id, filters.tag)))) : undefined,
  )
  return { connection, where, order: [desc(time), desc(posts.id)] }
}

function listPage<T extends { id: string }>(rows: T[], time: (row: T) => number | null) {
  const last = rows[19]
  return { items: rows.slice(0, 20), cursor: rows.length > 20 && last ? time(last) + '.' + last.id : null }
}

export async function listAdminPosts(db: D1Database, filters: Pick<ListFilters, 'status' | 'type' | 'cursor'>) {
  const { connection, where, order } = listQuery(db, { ...filters, admin: true })
  const rows = await connection.select({ id: posts.id, type: posts.type, status: posts.status,
    title: posts.title, updated_at: posts.updated_at, version: posts.version })
    .from(posts).where(where).orderBy(...order).limit(21)
  return listPage(rows, row => row.updated_at)
}

export async function listPublicPosts(db: D1Database, filters: Pick<ListFilters, 'type' | 'cursor' | 'tag'>, feed = false) {
  const { connection, where, order } = listQuery(db, { ...filters, status: 'published' })
  const rows = await connection.select({ id: posts.id, type: posts.type, slug: posts.slug,
    title: posts.title, summary: posts.summary, published_at: posts.published_at,
    body_html: feed ? posts.body_html : sql<string>`CASE WHEN ${posts.type}='note' THEN ${posts.body_html} ELSE '' END`,
    body: feed ? sql<string>`CASE WHEN ${posts.title} IS NULL OR ${posts.title}='' THEN ${posts.body} ELSE '' END` : sql<string>`''`,
  }).from(posts).where(where).orderBy(...order).limit(21)
  return listPage(rows, row => row.published_at)
}

export async function postDetails(db: D1Database, condition: { id?: string; slug?: string; publicOnly?: boolean }) {
  const connection = drizzle(db)
  const row = await connection.select().from(posts).where(and(
    condition.id ? eq(posts.id, condition.id) : eq(posts.slug, condition.slug ?? ''),
    condition.publicOnly ? eq(posts.status, 'published') : sql`${posts.status} <> 'deleted'`,
  )).get()
  if (!row) return undefined
  const tags = await connection.select({ tag: postTags.tag_id }).from(postTags)
    .where(eq(postTags.post_id, row.id)).orderBy(postTags.tag_id)
  return { ...row, tags: tags.map(({ tag }) => tag) }
}

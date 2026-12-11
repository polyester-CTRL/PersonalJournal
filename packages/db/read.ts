import { and, desc, eq, lt, or, sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/d1'
import { posts, postTags, type Post } from './schema'
import { decodeCursor } from '../shared/cursor'
import { listPage, pageSize } from './pagination'

type ListFilters = { status?: Post['status']; type?: Post['type']; cursor?: string | null }

export async function listAdminPosts(db: D1Database, filters: ListFilters) {
  const connection = drizzle(db)
  const time = posts.updated_at
  const cursor = decodeCursor(filters.cursor ?? null)
  const where = and(
    filters.status ? eq(posts.status, filters.status) : sql`${posts.status} <> 'deleted'`,
    filters.type && eq(posts.type, filters.type),
    cursor ? or(lt(time, cursor.time), and(eq(time, cursor.time), lt(posts.id, cursor.id))) : undefined,
  )
  const rows = await connection.select({ id: posts.id, type: posts.type, status: posts.status,
    title: posts.title, updated_at: posts.updated_at, version: posts.version })
    .from(posts).where(where).orderBy(desc(time), desc(posts.id)).limit(pageSize + 1)
  return listPage(rows, row => row.updated_at)
}

export async function postDetails(db: D1Database, condition: { id: string }) {
  const connection = drizzle(db)
  const row = await connection.select().from(posts).where(and(
    eq(posts.id, condition.id), sql`${posts.status} <> 'deleted'`,
  )).get()
  if (!row) return undefined
  const tags = await connection.select({ tag: postTags.tag_id }).from(postTags)
    .where(eq(postTags.post_id, row.id)).orderBy(postTags.tag_id)
  return { ...row, tags: tags.map(({ tag }) => tag) }
}

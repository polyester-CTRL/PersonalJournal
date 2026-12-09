import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'

export const posts = sqliteTable('posts', {
  id: text().primaryKey(),
  type: text({ enum: ['note', 'article'] }).notNull(),
  status: text({ enum: ['draft', 'published', 'deleted'] }).notNull(),
  slug: text(),
  title: text(),
  body: text().notNull(),
  body_html: text().notNull(),
  summary: text(),
  federate: integer({ mode: 'boolean' }).notNull(),
  version: integer().notNull(),
  created_at: integer().notNull(),
  updated_at: integer().notNull(),
  published_at: integer(),
  deleted_at: integer(),
  mutation_token: text().notNull(),
})
export type Post = typeof posts.$inferSelect

export const postTags = sqliteTable('post_tags', {
  post_id: text().notNull(),
  tag_id: text().notNull(),
})

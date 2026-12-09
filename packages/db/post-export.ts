import type { ExportPage, ExportPost } from '../shared/post-export'

type ExportRow = Omit<ExportPost, 'federate' | 'tags'> & { federate: number; tags: string; revision: string }

export async function readExportPage(db: D1Database, limit: number, after = '', expectedRevision?: string): Promise<ExportPage | null> {
  // Read the revision and all contents for this page in one SQLite snapshot.
  const { results } = await db.prepare(`SELECT state.revision, page.* FROM post_export_state state
    LEFT JOIN (
      SELECT p.id,p.type,p.status,p.slug,p.title,p.body,p.summary,p.federate,p.version,
        p.created_at,p.updated_at,p.published_at,
        (SELECT json_group_array(tag_id) FROM (
          SELECT tag_id FROM post_tags WHERE post_id=p.id ORDER BY tag_id
        )) AS tags
      FROM posts p WHERE p.id>? AND p.status<>'deleted' ORDER BY p.id LIMIT ?
    ) page ON (? IS NULL OR state.revision=?)
    WHERE state.id=1 ORDER BY page.id`)
    .bind(after, limit + 1, expectedRevision ?? null, expectedRevision ?? null)
    .all<ExportRow | { revision: string; id: null }>()
  const first = results[0]
  if (!first) throw new Error('Missing post export state')
  if (expectedRevision !== undefined && expectedRevision !== first.revision) return null

  const posts = results.slice(0, limit).flatMap(row => {
    if (row.id === null) return []
    const { id, type, status, slug, title, body, summary, federate, version, created_at, updated_at, published_at, tags } = row
    return [{ id, type, status, slug, title, body, summary, federate: Boolean(federate), version,
      created_at, updated_at, published_at, tags: JSON.parse(tags) as string[] }]
  })
  return { version: 1, posts, cursor: results.length > limit ? `${first.revision}.${posts[limit - 1].id}` : null }
}

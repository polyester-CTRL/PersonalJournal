import { Activity, Note, Tombstone, type Object as ActivityObject } from '@fedify/fedify/vocab'
import type { DocumentLoader } from '@fedify/fedify'
import type { SiteEnv } from '../shared/config'
import { escapeHtml } from '../shared/config'
import type { ActivityRow } from './delivery'
import { publicAudience } from './identity'

const context = ['https://www.w3.org/ns/activitystreams', { Hashtag: 'as:Hashtag' }]
export type Snapshot = {
  type: 'note' | 'article'; body: string; html: string; title: string | null; summary: string | null
  url: string | null; published: number; tags: string[]
}
function plain(html: string) {
  return html.replace(/<[^>]+>/g, ' ').replace(/&(amp|lt|gt|quot|#39);/g, (_, value: string) => ({
    amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'",
  })[value]!).replace(/\s+/g, ' ').trim()
}

export function objectDocument(env: SiteEnv, row: ActivityRow, snapshot: Snapshot) {
  const url = snapshot.url ?? ''
  let content = snapshot.html
  if (snapshot.type === 'article') {
    const prefix = (snapshot.title ?? '') + '\n' + (snapshot.summary || plain(snapshot.html))
    const length = Array.from(url).length
    const summary = Array.from(prefix).slice(0, Math.max(0, 499 - length)).join('').trim()
    content = '<p>' + escapeHtml(summary).replace(/\n/g, '<br>') + '<br><a href="' + escapeHtml(url) + '">' +
      escapeHtml(url) + '</a></p>'
  }
  return { id: row.object_uri, type: 'Note', attributedTo: row.actor_uri, url, content,
    published: new Date(snapshot.published).toISOString(), updated: new Date(row.created_at).toISOString(),
    to: [publicAudience], cc: [row.actor_uri + '/followers'],
    tag: snapshot.tags.map(tag => ({ type: 'Hashtag', name: '#' + tag,
      href: new URL('/tags/' + encodeURIComponent(tag), env.BASE_URL).href })) }
}
export async function asActivity(env: SiteEnv, row: ActivityRow, contextLoader: DocumentLoader) {
  const object = row.type === 'Accept' ? (row.payload_json ? JSON.parse(row.payload_json) : row.object_uri) : row.type === 'Delete'
    ? tombstoneDocument(row)
    : row.payload_json ? objectDocument(env, row, JSON.parse(row.payload_json)) : null
  if (!object) return null
  return Activity.fromJsonLd({ '@context': context, id: row.id, type: row.type, actor: row.actor_uri, object,
    ...(row.type === 'Accept' ? {} : { to: [publicAudience], cc: [row.actor_uri + '/followers'] }) }, { contextLoader })
}
export async function asObject(env: SiteEnv, row: ActivityRow, contextLoader: DocumentLoader): Promise<ActivityObject | null> {
  if (row.type === 'Delete') return Tombstone.fromJsonLd({ '@context': context, ...tombstoneDocument(row) }, { contextLoader })
  return row.payload_json ? Note.fromJsonLd({ '@context': context,
    ...objectDocument(env, row, JSON.parse(row.payload_json)) }, { contextLoader }) : null
}

function tombstoneDocument(row: ActivityRow) {
  return { id: row.object_uri, type: 'Tombstone', formerType: { '@id': Note.typeId.href },
    deleted: new Date(row.created_at).toISOString() }
}

import { expect, it } from 'vitest'
import { postInput } from '../../packages/shared/input'
import { renderBody } from '../../packages/markdown/render'
import { readBody } from '../../packages/shared/body'
import { fixtureContextLoader } from '../../apps/poc/contexts'
import { asActivity, asObject } from '../../packages/federation/representations'
import type { ActivityRow } from '../../packages/federation/delivery'

it('counts Unicode code points and checks the UTF-8 boundary', () => {
  const note = { type: 'note', status: 'published' }
  expect(postInput.safeParse({ ...note, body: '😀'.repeat(500) }).success).toBe(true)
  expect(postInput.safeParse({ ...note, body: '😀'.repeat(501) }).success).toBe(false)
  expect(postInput.safeParse({ ...note, body: ' ' }).success).toBe(false)
  expect(postInput.safeParse({ type: 'article', body: '😀'.repeat(16385) }).success).toBe(false)
})

it('escapes raw HTML and strips unsafe link schemes', () => {
  const html = renderBody('article', '# 見出し\n\n<script>alert(1)</script>\n\n[リンク](javascript:alert%281%29)')
  expect(html).toContain('<h1>見出し</h1>')
  expect(html).toContain('&lt;script&gt;')
  expect(html).not.toContain('href="javascript:')
  expect(renderBody('note', '<b>x</b>\nhttps://example.com')).toContain('&lt;b&gt;x&lt;/b&gt;<br><a href="https://example.com"')
})

it('caps the body even when the length header is absent', async () => {
  const body = new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(10)); controller.close() } })
  const request = new Request('https://journal.example', { method: 'POST', body, duplex: 'half' } as RequestInit)
  expect(await readBody(request, 8)).toBeNull()
})

it('serializes an article summary and retains the original object ID in a tombstone', async () => {
  const env = { BASE_URL: 'https://example.com', DB: {} as D1Database }
  const snapshot = { type: 'article', title: '記事', body: '非公開の配信用原文',
    html: '<p>原文から要約</p>', summary: '字'.repeat(600), url: 'https://example.com/blog/entry',
    published: 1800000000000, tags: ['日記'] }
  const event: ActivityRow = { id: 'https://example.com/ap/activities/create', type: 'Create',
    post_id: 'post', actor_uri: 'https://example.com/ap/users/me', object_uri: 'https://example.com/ap/objects/post',
    payload_json: JSON.stringify(snapshot), post_version: 1, recipient_inbox: null, created_at: snapshot.published }
  const create = await asActivity(env, event, fixtureContextLoader)
  const object = await create?.getObject()
  expect(object?.id?.href).toBe(event.object_uri)
  const note = await object?.toJsonLd() as { content: string; tag: unknown }
  expect(note.content).toContain(snapshot.url)
  expect(note.content).not.toContain(snapshot.body)
  expect(Array.from(note.content.replace(/<br>/g, '\n').replace(/<[^>]+>/g, '')).length).toBeLessThanOrEqual(500)
  expect(note.tag).toBeDefined()
  const tombstone = await asObject(env, { ...event, id: 'https://example.com/ap/activities/delete',
    type: 'Delete', payload_json: null }, fixtureContextLoader)
  expect(tombstone?.id?.href).toBe(event.object_uri)
  expect(await tombstone?.toJsonLd()).toMatchObject({ type: 'Tombstone',
    formerType: { '@id': 'https://www.w3.org/ns/activitystreams#Note' } })
})

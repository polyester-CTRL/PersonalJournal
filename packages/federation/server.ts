import { createFederation, MemoryKvStore, type DocumentLoader, type InboxRequestReport } from '@fedify/fedify'
import { CryptographicKey, Follow, OrderedCollection, OrderedCollectionPage, Person, Undo } from '@fedify/fedify/vocab'
import type { SiteEnv } from '../shared/config'
import { readBody } from '../shared/body'
import { actorUrl } from './identity'
import { activityIdentifier, endpoint, saveFollow, saveUndo } from './follows'
import { asActivity, asObject } from './representations'
import type { ActivityRow } from './delivery'
import { decodeCursor } from '../shared/cursor'

interface FederationOptions {
  keys: CryptoKeyPair
  loader: DocumentLoader
  contextLoader: DocumentLoader
  report?: (report: InboxRequestReport) => void
}

export function localFederation(env: SiteEnv, options: FederationOptions) {
  const actor = new URL(actorUrl(env))
  const username = env.ACTOR_USERNAME || 'me'
  const federation = createFederation<SiteEnv>({
    origin: actor.origin,
    kv: new MemoryKvStore(),
    documentLoaderFactory: () => options.loader,
    contextLoaderFactory: () => options.contextLoader,
    authenticatedDocumentLoaderFactory: () => options.loader,
    signatureTimeWindow: { minutes: 5 },
  })
  federation.setActorDispatcher('/ap/users/{identifier}', (_context, identifier) => {
    if (identifier !== username) return null
    return new Person({
      id: actor, preferredUsername: username, name: env.SITE_NAME || 'Personal Journal',
      summary: env.SITE_DESCRIPTION, url: new URL(env.BASE_URL), manuallyApprovesFollowers: false,
      inbox: new URL(actor.href + '/inbox'), outbox: new URL(actor.href + '/outbox'),
      followers: new URL(actor.href + '/followers'), following: new URL(actor.href + '/following'),
      publicKey: new CryptographicKey({ id: new URL(actor.href + '#main-key'), owner: actor, publicKey: options.keys.publicKey }),
    })
  }).setKeyPairsDispatcher((_context, identifier) => identifier === username ? [options.keys] : [])
  federation.setInboxListeners('/ap/users/{identifier}/inbox')
    .onRequestFinished((_context, report) => options.report?.(report))
    .on(Follow, async (context, activity) => {
      const id = activityIdentifier(activity.id)
      const owner = endpoint(activity.actorId)
      if (!id || !owner || activity.objectId?.href !== actor.href) return
      const follower = await activity.getActor({ documentLoader: options.loader, contextLoader: options.contextLoader })
      const inbox = endpoint(follower?.inboxId)
      if (!inbox || follower?.id?.href !== owner) return
      await saveFollow(context.data, { activityId: id, actor: owner, inbox, sharedInbox: endpoint(follower.endpoints?.sharedInbox) ?? null })
    })
    .on(Undo, async (context, activity) => {
      const id = activityIdentifier(activity.id)
      const owner = endpoint(activity.actorId)
      const target = await activity.getObject({ documentLoader: options.loader, contextLoader: options.contextLoader })
      if (!id || !owner || !(target instanceof Follow) || target.actorId?.href !== owner ||
          target.objectId?.href !== actor.href) return
      const followId = activityIdentifier(target.id)
      if (followId) await saveUndo(context.data, id, owner, followId)
    })
  return async (request: Request) => {
    const url = new URL(request.url)
    if (url.origin !== actor.origin) return new Response(null, { status: 404 })
    const json = async (object: { toJsonLd: (opts: { contextLoader: DocumentLoader }) => Promise<unknown> }, status = 200) =>
      Response.json(await object.toJsonLd({ contextLoader: options.contextLoader }), {
        status, headers: { 'Content-Type': 'application/activity+json', 'Cache-Control': 'no-store' },
      })
    if (request.method === 'GET' && url.pathname.startsWith('/ap/')) {
      const name = url.pathname.slice(actor.pathname.length)
      if (url.pathname === actor.pathname + name && (name === '/followers' || name === '/following' || name === '/outbox')) {
        const count = name === '/followers' ? await env.DB.prepare("SELECT count(*) AS count FROM followers WHERE state='active'").first<number>('count')
          : name === '/outbox' ? await env.DB.prepare(`SELECT count(*) AS count FROM activities a JOIN posts p ON p.id=a.post_id
            WHERE a.type='Create' AND p.status='published' AND p.federate=1`).first<number>('count') : 0
        if (name !== '/outbox' || !url.searchParams.has('page')) {
          const first = name === '/outbox' && count ? new URL(url.origin + url.pathname + '?page=1') : null
          return json(new OrderedCollection({ id: new URL(url.origin + url.pathname), totalItems: count ?? 0, first }))
        }
        let cursor: ReturnType<typeof decodeCursor>
        try { cursor = decodeCursor(url.searchParams.get('cursor')) } catch { return new Response(null, { status: 400 }) }
        const page = await env.DB.prepare(`SELECT a.* FROM activities a JOIN posts p ON p.id=a.post_id
          WHERE a.type='Create' AND p.status='published' AND p.federate=1
          AND (a.created_at<? OR (a.created_at=? AND p.id<?))
          ORDER BY a.created_at DESC,p.id DESC LIMIT 21`).bind(cursor?.time ?? Number.MAX_SAFE_INTEGER, cursor?.time ?? 0, cursor?.id ?? '')
          .all<ActivityRow>()
        const items = page.results.slice(0, 20).map(row => new URL(row.id))
        const last = page.results[19]
        const next = page.results.length > 20 && last ? new URL(url.origin + url.pathname + '?page=1&cursor=' + last.created_at + '.' + last.post_id) : null
        return json(new OrderedCollectionPage({ id: url, partOf: new URL(url.origin + url.pathname), items, next }))
      }
      if (/^\/ap\/objects\/[0-9a-f-]{36}$/.test(url.pathname)) {
        const row = await env.DB.prepare(`SELECT a.* FROM activities a JOIN posts p ON p.id=a.post_id
          WHERE p.id=? AND p.federate=1 AND p.status IN ('published','deleted') ORDER BY a.post_version DESC LIMIT 1`)
          .bind(url.pathname.split('/').at(-1)).first<ActivityRow>()
        const object = row && await asObject(env, row, options.contextLoader)
        return object && row ? json(object, row.type === 'Delete' ? 410 : 200) : new Response(null, { status: 404 })
      }
      if (/^\/ap\/activities\/[0-9a-f-]{36}$/.test(url.pathname)) {
        const row = await env.DB.prepare(`SELECT a.* FROM activities a JOIN posts p ON p.id=a.post_id
          WHERE a.id=? AND p.federate=1 AND (p.status='published' OR (p.status='deleted' AND a.type='Delete'))`)
          .bind(url.origin + url.pathname).first<ActivityRow>()
        const activity = row && await asActivity(env, row, options.contextLoader)
        return activity ? json(activity) : new Response(null, { status: 404 })
      }
    }
    if (request.method === 'POST') {
      if (!/^application\/(activity\+json|ld\+json)(?:\s*;|$)/i.test(request.headers.get('content-type') ?? '')) {
        return new Response(null, { status: 415 })
      }
      const bytes = await readBody(request, 256 * 1024)
      if (!bytes) return new Response(null, { status: 413 })
      request = new Request(request.url, { method: request.method, headers: request.headers, body: bytes })
    }
    return federation.fetch(request, { contextData: env })
  }
}

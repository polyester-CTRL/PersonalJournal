import { DurableObject } from 'cloudflare:workers'
import { importJwk, signRequest } from '@fedify/fedify'
import { localFederation } from '../../packages/federation/server'
import { fixtureContextLoader } from './contexts'
import { dailyDeliveryBudget, dueMessages, expand, deliver } from '../../packages/federation/delivery'
import { asActivity } from '../../packages/federation/representations'
import { actorUrl } from '../../packages/federation/identity'
import { mutatePost } from '../../packages/db/mutations'
import type { SiteEnv } from '../../packages/shared/config'

interface Env extends SiteEnv {
  LAB: DurableObjectNamespace<FederationLab>
  LAB_PUBLIC_KEY: string
  LAB_PRIVATE_KEY: string
  LAB_EGRESS_PORT: number
}

export class FederationLab extends DurableObject<Env> {
  private handler?: Promise<ReturnType<typeof localFederation>>

  private async keys() {
    return {
      publicKey: await importJwk(JSON.parse(this.env.LAB_PUBLIC_KEY), 'public'),
      privateKey: await importJwk(JSON.parse(this.env.LAB_PRIVATE_KEY), 'private'),
    }
  }

  private egress(url: string, request?: Request, body?: string) {
    return fetch('http://127.0.0.1:' + this.env.LAB_EGRESS_PORT, {
      method: 'POST',
      body: JSON.stringify({ url, method: request?.method ?? 'GET',
        headers: request ? Object.fromEntries(request.headers) : {}, body }),
    })
  }

  async peerHttp(path: string, method: string, headers: Record<string, string>, body?: string) {
    this.handler ??= this.keys().then(keys => localFederation(this.env, {
      keys, contextLoader: fixtureContextLoader,
      loader: async url => {
        const request = await signRequest(new Request(url, {
          headers: { Accept: 'application/activity+json' },
        }), keys.privateKey, new URL(actorUrl(this.env) + '#main-key'))
        const response = await this.egress(url, request)
        if (!response.ok) throw new Error('Lab peer document unavailable')
        return { document: await response.json(), documentUrl: url, contextUrl: null }
      },
    }))
    const url = new URL(path, this.env.BASE_URL)
    if (url.origin !== this.env.BASE_URL) return new Response(null, { status: 404 })
    return (await this.handler)(new Request(url, { method, headers, body }))
  }

  async publish(body: string) {
    if (!/^journal-local-[a-z0-9-]{1,100}$/.test(body)) throw new Error('Invalid lab post')
    return mutatePost(this.env, 'create', crypto.randomUUID(), {
      type: 'note', status: 'published', federate: true, tags: [], body,
    }, crypto.randomUUID(), crypto.randomUUID())
  }

  async state() {
    const [followers, deliveries] = await this.env.DB.batch([
      this.env.DB.prepare('SELECT actor_uri,state FROM followers ORDER BY actor_uri'),
      this.env.DB.prepare('SELECT a.type,j.status,j.last_error,j.inbox_uri FROM delivery_jobs j JOIN activities a ON a.id=j.activity_id ORDER BY j.created_at'),
    ])
    return { followers: followers.results, deliveries: deliveries.results }
  }

  async tick() {
    const now = Date.now()
    for (const message of await dueMessages(this.env.DB, now)) {
      if (message.kind === 'expand') {
        await expand(this.env.DB, message.id, now)
      } else {
        await deliver(this.env.DB, message.id, now, dailyDeliveryBudget, async (row, inbox) => {
          const activity = await asActivity(this.env, row, fixtureContextLoader)
          if (!activity) return { status: 410 }
          const body = JSON.stringify(await activity.toJsonLd())
          const request = await signRequest(new Request(inbox, {
            method: 'POST', headers: { 'Content-Type': 'application/activity+json' }, body,
          }), (await this.keys()).privateKey, new URL(actorUrl(this.env) + '#main-key'))
          const response = await this.egress(inbox, request, body)
          return { status: response.status, retryAfter: response.headers.get('Retry-After') ?? undefined }
        })
      }
    }
  }
}

export default { fetch: () => new Response(null, { status: 404 }) }

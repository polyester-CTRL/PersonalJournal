import { DurableObject } from 'cloudflare:workers'
import { CryptographicKey, Note, Person } from '@fedify/fedify/vocab'
import { importJwk, signRequest, verifyRequest } from '@fedify/fedify'
import { localFederation } from '../../packages/federation/server'
import type { SiteEnv } from '../../packages/shared/config'
import { fixtureContextLoader } from './contexts'
import { dailyDeliveryBudget, deliver, dueMessages, expand, type Message } from '../../packages/federation/delivery'
import { actorUrl } from '../../packages/federation/identity'
import { asActivity } from '../../packages/federation/representations'

interface Env extends SiteEnv {
  PROBE: DurableObjectNamespace<Probe>
  JOBS: Queue<string | Message>
  FIXTURE_DOCUMENT: string
  FIXTURE_PUBLIC_KEY: string
  FIXTURE_PRIVATE_KEY: string
}

export class Probe extends DurableObject<Env> {
  private federation?: ReturnType<typeof localFederation>
  private keys?: Promise<CryptoKeyPair>

  private getKeys() {
    this.keys ??= Promise.all([
      importJwk(JSON.parse(this.env.FIXTURE_PUBLIC_KEY), 'public'),
      importJwk(JSON.parse(this.env.FIXTURE_PRIVATE_KEY), 'private'),
    ]).then(([publicKey, privateKey]) => ({ publicKey, privateKey }))
    return this.keys
  }

  async fetch(request: Request) {
    const peer = 'https://peer.example/users/alice'
    const document = JSON.parse(this.env.FIXTURE_DOCUMENT)
    const loader = async (url: string) => {
      if (url !== peer && url !== peer + '#main-key') throw new Error('Fixture URL unavailable')
      return { document, documentUrl: peer, contextUrl: null }
    }
    if (!this.federation) {
      this.federation = localFederation(this.env, {
        keys: await this.getKeys(),
        loader,
        contextLoader: fixtureContextLoader,
        report(report) {
          if (report.authentication.status === 'rejected') {
            console.info('Fixture inbox verification', report.attempts.map(attempt =>
              attempt.status === 'rejected' ? [attempt.mechanism, attempt.reason.type,
                attempt.checks.map(check => check.status === 'rejected' ? check.reason.type : check.status)] : attempt.status))
          }
        },
      })
    }
    return this.federation(request)
  }

  async vocabulary() {
    const note = new Note({ id: new URL('https://poc.example/notes/1'), content: '疎通試験' })
    return note.toJsonLd({ format: 'compact' })
  }

  async fixtureInbox(headers: Record<string, string>, body: string) {
    const response = await this.fetch(new Request(actorUrl(this.env) + '/inbox', {
      method: 'POST', headers, body,
    }))
    return { status: response.status, message: await response.text() }
  }

  async dispatch(message: Message) {
    const { DB: db } = this.env
    const now = Date.now()
    if (message.kind === 'expand') return expand(db, message.id, now)
    return deliver(db, message.id, now, dailyDeliveryBudget, async (row, inbox) => {
      if (inbox !== 'https://peer.example/users/alice/inbox') return { status: 403 }
      const actor = new URL(actorUrl(this.env))
      const keyId = new URL(actor.href + '#main-key')
      const keys = await this.getKeys()
      const activity = await asActivity(this.env, row, fixtureContextLoader)
      if (!activity) return { status: 410 }
      const contentType = 'application/activity+json'
      const request = await signRequest(new Request(inbox, {
        method: 'POST', headers: { 'Content-Type': contentType }, body: JSON.stringify(await activity.toJsonLd()),
      }), keys.privateKey, keyId)
      const keyDocument = await new Person({ id: actor, preferredUsername: 'me',
        publicKey: new CryptographicKey({ id: keyId, owner: actor, publicKey: keys.publicKey }),
      }).toJsonLd({ contextLoader: fixtureContextLoader })
      const verified = await verifyRequest(request, { contextLoader: fixtureContextLoader,
        async documentLoader(url) {
          if (url !== keyId.href && url !== actor.href) throw new Error('Fixture URL unavailable')
          return { document: keyDocument, documentUrl: actor.href, contextUrl: null }
        },
      })
      return { status: verified?.ownerId?.href === actor.href ? 202 : 401 }
    })
  }
}

export default {
  async fetch(request: Request, env: Env) {
    const url = new URL(request.url)
    if (url.pathname.startsWith('/ap/') || url.pathname === '/.well-known/webfinger') {
      return env.PROBE.getByName('fixture').fetch(request)
    }
    if (request.method === 'POST' && url.pathname === '/run') {
      await env.JOBS.send('fixture')
      return Response.json(await env.PROBE.getByName('fixture').vocabulary())
    }
    if (request.method === 'GET' && url.pathname === '/result') {
      const result = await env.DB.prepare('SELECT id FROM poc WHERE id = ?').bind('fixture').first()
      return Response.json(result)
    }
    return new Response(null, { status: 404 })
  },
  async queue(batch: MessageBatch<string | Message>, env: Env) {
    for (const { body } of batch.messages) {
      if (typeof body === 'string') await env.DB.prepare('INSERT OR IGNORE INTO poc (id) VALUES (?)').bind(body).run()
      else await env.PROBE.getByName('fixture').dispatch(body)
    }
  },
  async scheduled(_event, env) {
    const messages = await dueMessages(env.DB, Date.now())
    if (messages.length) await env.JOBS.sendBatch(messages.map(body => ({ body })))
  },
} satisfies ExportedHandler<Env, string | Message>

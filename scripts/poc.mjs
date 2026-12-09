import assert from 'node:assert/strict'
import { performance } from 'node:perf_hooks'
import { readFile } from 'node:fs/promises'
import { createTestHarness, unstable_splitSqlQuery } from 'wrangler'
import { exportJwk, generateCryptoKeyPair, signRequest, verifyRequestDetailed } from '@fedify/fedify/sig'
import { CryptographicKey, Follow, Person, Undo } from '@fedify/fedify/vocab'
import { fixtureContextLoader } from '../apps/poc/contexts.ts'

const local = new URL('https://journal.example/ap/users/me')
const peer = new URL('https://peer.example/users/alice')
const keyId = new URL(peer.href + '#main-key')
const keys = await generateCryptoKeyPair()
const localKeys = await generateCryptoKeyPair()
const actor = new Person({
  id: peer, preferredUsername: 'alice', inbox: new URL(peer.href + '/inbox'),
  publicKey: new CryptographicKey({ id: keyId, owner: peer, publicKey: keys.publicKey }),
})
const peerDocument = await actor.toJsonLd({ contextLoader: fixtureContextLoader })
const harness = createTestHarness({ workers: [{ configPath: 'apps/poc/wrangler.jsonc', vars: {
  FIXTURE_DOCUMENT: JSON.stringify(peerDocument),
  FIXTURE_PUBLIC_KEY: JSON.stringify(await exportJwk(localKeys.publicKey)),
  FIXTURE_PRIVATE_KEY: JSON.stringify(await exportJwk(localKeys.privateKey)),
} }] })
try {
  await harness.listen()
  const worker = harness.getWorker()
  const bindings = await worker.getEnv()
  const db = bindings.DB
  const probe = bindings.PROBE.getByName('fixture')
  for (const file of ['0001_initial.sql', '0002_federation.sql']) {
    const sql = await readFile('packages/db/migrations/' + file, 'utf8')
    await db.batch(unstable_splitSqlQuery(sql).map(statement => db.prepare(statement)))
  }
  await db.prepare('CREATE TABLE IF NOT EXISTS poc (id TEXT PRIMARY KEY)').run()
  const actorResponse = await worker.fetch(local.href, { headers: { Accept: 'application/activity+json' } })
  assert.equal(actorResponse.status, 200)
  assert.match(actorResponse.headers.get('content-type'), /application\/(activity\+json|ld\+json)/)
  assert.equal((await actorResponse.json()).id, local.href)
  const webfinger = await worker.fetch(local.origin + '/.well-known/webfinger?resource=acct:me@journal.example')
  assert.equal(webfinger.status, 200)
  assert.match(webfinger.headers.get('content-type'), /application\/jrd\+json/)
  assert.equal((await worker.fetch(local.origin + '/.well-known/webfinger?resource=acct:no@journal.example')).status, 404)

  const follow = number => new Follow({ id: new URL('https://peer.example/activities/follow-' + number), actor: peer, object: local })
  const deliver = async (activity, signed = true) => {
    const body = JSON.stringify(await activity.toJsonLd({ format: 'compact', contextLoader: fixtureContextLoader }))
    let request = new Request(local.href + '/inbox', {
      method: 'POST', headers: { 'Content-Type': 'application/activity+json' }, body,
    })
    if (signed) {
      request = await signRequest(request, keys.privateKey, keyId)
      const check = await verifyRequestDetailed(request, { contextLoader: fixtureContextLoader,
        async documentLoader(url) {
          assert.ok([peer.href, keyId.href].includes(url))
          return { document: peerDocument, documentUrl: peer.href, contextUrl: null }
        },
      })
      assert.equal(check.verified, true, 'Node fixture: ' + (check.reason?.type ?? 'verified'))
    }
    // The local preview proxy rewrites Host. Deliver original signed bytes directly to the test DO.
    return probe.fixtureInbox(Object.fromEntries(request.headers), body)
  }
  const first = follow(1)
  const second = follow(2)
  assert.equal((await deliver(first, false)).status, 401)
  const mismatch = new Follow({ id: new URL('https://peer.example/activities/mismatch'),
    actor: new URL('https://peer.example/users/someone-else'), object: local })
  assert.equal((await deliver(mismatch)).status, 401)
  for (const activity of [first, first, second]) {
    const response = await deliver(activity)
    assert.equal(response.status, 202, response.message)
  }
  const undo = (number, target) => new Undo({ id: new URL(peer.href + '#undo-' + number), actor: peer, object: target })
  assert.equal((await deliver(undo(1, first))).status, 202)
  assert.equal(await db.prepare('SELECT state FROM followers').first('state'), 'active')
  assert.equal((await deliver(undo(2, second))).status, 202)
  assert.equal(await db.prepare('SELECT state FROM followers').first('state'), 'removed')
  assert.equal(await db.prepare("SELECT COUNT(*) AS count FROM activities WHERE type='Accept'").first('count'), 2)
  for (let i = 0; i < 24; i++) {
    await worker.scheduled({ cron: '*/15 * * * *' })
    const delivered = await db.prepare("SELECT count(*) AS count FROM delivery_jobs WHERE status='succeeded'").first('count')
    if (delivered === 2) break
    if (i === 23) assert.fail('Signed Accept was not delivered to the local signature verifier')
    await new Promise(resolve => setTimeout(resolve, 250))
  }
  assert.equal((await worker.fetch(local.href + '/inbox', { method: 'POST',
    headers: { 'Content-Type': 'application/activity+json' }, body: 'x'.repeat(262145) })).status, 413)
  const times = []
  for (let i = 0; i < 100; i++) {
    const start = performance.now()
    const response = await worker.fetch('http://localhost/run', { method: 'POST' })
    assert.equal(response.status, 200)
    assert.equal((await response.json()).type, 'Note')
    times.push(performance.now() - start)
  }
  for (let i = 0; i < 40; i++) {
    const response = await worker.fetch('http://localhost/result')
    if ((await response.json())?.id === 'fixture') break
    if (i === 39) assert.fail('Queue did not persist the fixture')
    await new Promise(resolve => setTimeout(resolve, 250))
  }
  const firstMs = times[0]
  times.sort((a, b) => a - b)
  console.log(JSON.stringify({ samples: times.length, firstMs, wallP50Ms: times[49],
    wallP95Ms: times[94], wallP99Ms: times[98], wallMaxMs: times[99] }))
} finally {
  await harness.close()
}

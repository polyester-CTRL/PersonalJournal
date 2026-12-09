import { createServer } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { once } from 'node:events'
import { readFile, writeFile } from 'node:fs/promises'
import { createTestHarness, unstable_splitSqlQuery } from 'wrangler'
import { generateCryptoKeyPair, exportJwk } from '@fedify/fedify/sig'

const origin = 'https://journal.test'
const gateway = '172.29.93.10'
const peers = new Set(['mastodon.test', 'misskey.test'])
const ca = await readFile('/lab/tls/ca.crt')
const signatures = ['accept', 'content-type', 'date', 'digest', 'host', 'signature', 'signature-input', 'content-digest']

async function readBounded(stream, maxBytes) {
  const chunks = []
  let length = 0
  for await (const chunk of stream) {
    length += chunk.length
    if (length > maxBytes) throw new Error('Lab request too large')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

const egress = createServer(async (incoming, outgoing) => {
  try {
    if (incoming.method !== 'POST') return outgoing.writeHead(405).end()
    const { url, method, body, headers } = JSON.parse(await readBounded(incoming, 300_000))
    const target = new URL(url)
    if (target.protocol !== 'https:' || target.port || target.username || target.password ||
      !peers.has(target.hostname) || !['GET', 'POST'].includes(method) ||
      !(method === 'GET' ? /^\/(?:ap\/)?users\/[a-z0-9_-]+\/?$/i : /^\/(?:ap\/)?(?:inbox|users\/[a-z0-9_-]+\/inbox)\/?$/i).test(target.pathname) ||
      target.search) return outgoing.writeHead(403).end()
    const forwarded = Object.fromEntries(Object.entries(headers).filter(([name]) => signatures.includes(name)))
    forwarded.host = target.host
    if (method === 'GET') forwarded.accept = 'application/activity+json'
    if (method === 'POST') forwarded['content-length'] = Buffer.byteLength(body)
    const peer = httpsRequest({ hostname: gateway, path: target.pathname, servername: target.hostname,
      port: 443, method, ca, headers: forwarded }, async response => {
      try {
        if (response.statusCode >= 300 && response.statusCode < 400) {
          response.resume()
          return outgoing.writeHead(502).end()
        }
        const bytes = await readBounded(response, 256 * 1024)
        const retryAfter = response.headers['retry-after']
        outgoing.writeHead(response.statusCode, retryAfter ? { 'Retry-After': retryAfter } : {})
        outgoing.end(bytes)
      } catch { outgoing.writeHead(502).end() }
    })
    const deadline = setTimeout(() => peer.destroy(), 6000)
    peer.once('close', () => clearTimeout(deadline))
    peer.once('error', () => { if (!outgoing.headersSent) outgoing.writeHead(502).end() })
    peer.end(body)
  } catch { outgoing.writeHead(400).end() }
})
egress.listen(0, '127.0.0.1')
await once(egress, 'listening')

async function labKeys() {
  const path = '/lab/keys/actor.json'
  try { return JSON.parse(await readFile(path, 'utf8')) }
  catch (error) { if (error.code !== 'ENOENT') throw error }
  const pair = await generateCryptoKeyPair()
  const keys = { publicKey: await exportJwk(pair.publicKey), privateKey: await exportJwk(pair.privateKey) }
  await writeFile(path, JSON.stringify(keys), { mode: 0o600, flag: 'wx' })
  return keys
}
const keys = await labKeys()
const harness = createTestHarness({ workers: [{ configPath: 'apps/poc/lab-wrangler.jsonc', secrets: {
  LAB_PUBLIC_KEY: JSON.stringify(keys.publicKey),
  LAB_PRIVATE_KEY: JSON.stringify(keys.privateKey),
}, vars: { LAB_EGRESS_PORT: egress.address().port } }] })
await harness.listen()
const bindings = await harness.getWorker().getEnv()
for (const name of ['0001_initial.sql', '0002_federation.sql']) {
  const sql = await readFile('packages/db/migrations/' + name, 'utf8')
  await bindings.DB.batch(unstable_splitSqlQuery(sql).map(statement => bindings.DB.prepare(statement)))
}
const lab = bindings.LAB.getByName('local')
const web = createServer(async (req, res) => {
  try {
    if (req.headers.host !== 'journal.test') return res.writeHead(421).end()
    const path = new URL(req.url, origin)
    if (path.origin !== origin) return res.writeHead(404).end()
    const json = result => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(result))
    if (path.pathname === '/health' && req.method === 'GET') return json({ ready: true })
    if (path.pathname === '/lab/state' && req.method === 'GET') return json(await lab.state())
    if (path.pathname === '/lab/publish' && req.method === 'POST') {
      const { text } = JSON.parse(await readBounded(req, 2048))
      return json(await lab.publish(text))
    }
    if (path.pathname !== '/.well-known/webfinger' && !path.pathname.startsWith('/ap/')) return res.writeHead(404).end()
    const body = req.method === 'POST' ? (await readBounded(req, 256 * 1024)).toString('utf8') : undefined
    const result = await lab.peerHttp(path.pathname + path.search, req.method, req.headers, body)
    res.writeHead(result.status, Object.fromEntries(result.headers))
    res.end(Buffer.from(await result.arrayBuffer()))
  } catch { if (!res.headersSent) res.writeHead(503).end() }
})
web.listen(3000, '0.0.0.0')
let ticking = false
const timer = setInterval(async () => {
  if (ticking) return
  ticking = true
  try { await lab.tick() } catch { console.error('Lab dispatch failed') } finally { ticking = false }
}, 600)
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, async () => {
  clearInterval(timer)
  web.close()
  egress.close()
  await harness.close()
})

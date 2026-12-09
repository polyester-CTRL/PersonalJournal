import { createServer } from 'node:http'
import { once } from 'node:events'
import { Readable } from 'node:stream'
import { journalHarness } from '../tests/fixtures/harness.ts'

const server = createServer(async (incoming, outgoing) => {
  if (!['GET', 'HEAD'].includes(incoming.method) || !worker) {
    outgoing.writeHead(worker ? 405 : 503).end()
    return
  }
  try {
    const target = new URL(incoming.url, origin)
    if (target.origin !== origin) return outgoing.writeHead(400).end()
    const response = await worker.fetch(target, { method: incoming.method })
    outgoing.writeHead(response.status, Object.fromEntries(response.headers))
    if (response.body) Readable.fromWeb(response.body).pipe(outgoing)
    else outgoing.end()
  } catch {
    outgoing.writeHead(503).end()
  }
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const origin = 'http://127.0.0.1:' + server.address().port
let worker
let fixture
try {
  fixture = await journalHarness(true, origin)
  worker = fixture.harness.getWorker('journal-public')
  console.log('管理画面 (テスト用認証・一時DB) ' + fixture.url.href)
  console.log('公開サイト ' + origin)
  console.log('終了するには Ctrl+C を押してください。')
  await new Promise(resolve => {
    process.once('SIGINT', resolve)
    process.once('SIGTERM', resolve)
  })
} finally {
  server.close()
  await fixture?.harness.close()
}

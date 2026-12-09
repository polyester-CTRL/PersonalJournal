import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { expect, test } from '@playwright/test'

test('keeps the previous offline shell until all files for the new release are available', async ({ page, context }) => {
  const dist = 'apps/admin/dist/'
  const [html, worker] = await Promise.all([
    readFile(dist + 'index.html', 'utf8'),
    readFile(dist + 'sw.js', 'utf8'),
  ])
  const revision = JSON.parse(worker.slice('const shell = '.length, worker.indexOf('\n'))) as
    { version: string; htmlHash: string; assets: string[] }
  const script = revision.assets.find(path => path.endsWith('.js'))!
  const nextScript = '/assets/test-next-release.js'
  const nextHtml = html.replace(script, nextScript)
  const nextVersion = 'test-next-release'
  const nextWorker = worker.replace(revision.version, nextVersion)
    .replace(revision.htmlHash, createHash('sha256').update(nextHtml).digest('hex'))
    .replace(script, nextScript)
  let release: 'initial' | 'incomplete' | 'complete' = 'initial'
  let missingAssetRequests = 0
  const server = createServer(async (request, response) => {
    const path = request.url
    const send = (type: string, body: string | Buffer) => {
      response.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' })
      response.end(body)
    }
    try {
      if (path === '/') return send('text/html', release === 'initial' ? html : nextHtml)
      if (path === '/sw.js') return send('text/javascript', release === 'initial' ? worker : nextWorker)
      if (path === '/api/v1/posts') return send('application/json', '{"items":[],"cursor":null}')
      if (path === nextScript) {
        if (release === 'complete') return send('text/javascript', await readFile(dist + script.slice(1)))
        missingAssetRequests++
      } else if (path && revision.assets.includes(path)) {
        return send(path.endsWith('.js') ? 'text/javascript' : 'text/css', await readFile(dist + path.slice(1)))
      }
      response.writeHead(404).end()
    } catch { response.writeHead(500).end() }
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  try {
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing fixture address')
    const url = 'http://127.0.0.1:' + address.port
    const firstCache = 'journal-shell-' + revision.version
    const nextCache = 'journal-shell-' + nextVersion
    await page.goto(url)
    await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true)
    release = 'incomplete'
    await page.evaluate(async () => { await (await navigator.serviceWorker.ready).update() })
    await expect.poll(() => missingAssetRequests).toBeGreaterThan(0)
    await expect.poll(() => page.evaluate(async () => !(await navigator.serviceWorker.ready).installing)).toBe(true)
    expect(await page.evaluate(() => caches.keys())).toEqual([firstCache])
    await context.setOffline(true)
    await page.reload()
    await expect(page.getByLabel('本文')).toBeEditable()

    await context.setOffline(false)
    release = 'complete'
    await page.evaluate(async () => { await (await navigator.serviceWorker.ready).update() })
    await expect.poll(() => page.evaluate(async () => (await navigator.serviceWorker.ready).waiting?.state)).toBe('installed')
    await page.close()
    const reopened = await context.newPage()
    await reopened.goto(url)
    await expect.poll(() => reopened.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true)
    await context.setOffline(true)
    await reopened.reload()
    await expect(reopened.getByLabel('本文')).toBeEditable()
    await expect(reopened.locator('script[type="module"]')).toHaveAttribute('src', nextScript)
    expect(await reopened.evaluate(() => caches.keys())).toEqual([firstCache, nextCache])
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
  }
})

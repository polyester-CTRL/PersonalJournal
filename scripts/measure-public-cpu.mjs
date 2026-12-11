import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
const [version, mode, result] = process.argv.slice(2)
assert.match(version ?? '', /^[a-f0-9-]{36}$/)
const host = 'https://journal-staging.polyester.jp'
const worker = 'journal-public-staging'
const paths = mode === 'fixtures'
  ? [['/', 200, 'Journal CPU fixture note'], ['/rss.xml', 200, 'Journal CPU fixture note'],
    ['/blog.xml', 200, 'Journal CPU fixture article'],
    ['/blog/benchmark-fixture', 200, 'Journal CPU fixture article'], ['/tags/staging-cpu', 200, 'Journal CPU fixture note']]
  : [['/', 200, 'タイムライン'], ['/rss.xml', 200, '<rss '], ['/about', 200, 'このサイトについて'],
    ['/blog/hono-cpu-missing', 404, 'ページが見つかりません'], ['/?cursor=invalid', 400, 'ページ指定が無効です']]
const counts = {}
const start = new Date().toISOString()
for (let iteration = 0; iteration < 9; iteration++) {
  for (const [path, status, marker] of paths) {
    const response = await fetch(host + path, { redirect: 'manual', headers: {
      'Cloudflare-Workers-Version-Overrides': worker + '="' + version + '"',
    } })
    assert.equal(response.status, status, path)
    assert.match(response.headers.get('content-security-policy') ?? '', /frame-ancestors 'none'/, path)
    assert.equal(response.headers.get('cache-control'), 'no-store', path)
    const body = await response.text()
    assert.ok(body.includes(marker), path)
    assert.ok(!body.includes('journal-fixture-draft-only'), path)
    const colo = response.headers.get('cf-ray')?.split('-').at(-1) ?? 'unknown'
    counts[colo] = (counts[colo] ?? 0) + 1
  }
  await new Promise(resolve => setTimeout(resolve, 200))
}
const data = { version, mode, start, end: new Date().toISOString(), counts }
if (result) await writeFile(result, JSON.stringify(data))
console.log(JSON.stringify(data))

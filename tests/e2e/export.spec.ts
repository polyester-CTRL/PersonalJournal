import { readFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'
import { journalHarness } from '../fixtures/harness'

test('saves complete JSON and Markdown files and offers no file after a failed page', async ({ page, context }) => {
  const fixture = await journalHarness()
  try {
    const now = Date.now()
    await fixture.db.batch(Array.from({ length: 6 }, (_, index) => fixture.db.prepare(`INSERT INTO posts
      (id,type,status,body,body_html,federate,version,created_at,updated_at,mutation_token)
      VALUES (?,'note','draft',?,'',0,1,?,?,?)`).bind(crypto.randomUUID(), `エクスポート ${index}`, now, now, crypto.randomUUID())))
    await context.addCookies([{ name: 'fixture_access', value: fixture.token, url: fixture.url.origin }])
    await page.goto(fixture.url.href)
    const jsonButton = page.getByRole('button', { name: 'JSON を準備' })
    const jsonFile = page.getByRole('link', { name: 'journal.json を保存' })
    const failedPage = '**/api/v1/export/page?cursor=*'
    await page.route(failedPage, route => route.abort())
    await jsonButton.click()
    await expect(page.getByRole('status')).toContainText('エクスポートを取得できませんでした')
    await expect(jsonFile).toHaveCount(0)
    await page.unroute(failedPage)

    await jsonButton.click()
    const json = page.waitForEvent('download')
    await jsonFile.click()
    const jsonDownload = await json
    expect(jsonDownload.suggestedFilename()).toBe('journal.json')
    const exported = JSON.parse(await readFile(await jsonDownload.path(), 'utf8')) as { version: number; posts: { body: string }[] }
    expect(exported.version).toBe(1)
    const bodies = Array.from({ length: 6 }, (_, index) => `エクスポート ${index}`)
    expect(exported.posts.map(post => post.body).sort()).toEqual(bodies)

    await page.getByRole('button', { name: 'Markdown を準備' }).click()
    const markdown = page.waitForEvent('download')
    await page.getByRole('link', { name: 'journal.md を保存' }).click()
    const markdownDownload = await markdown
    expect(markdownDownload.suggestedFilename()).toBe('journal.md')
    const contents = await readFile(await markdownDownload.path(), 'utf8')
    expect(contents.match(/^    エクスポート \d$/gm)?.sort()).toEqual(bodies.map(body => `    ${body}`))
    await expect(jsonFile).toHaveCount(0)
  } finally {
    await fixture.harness.close()
  }
})

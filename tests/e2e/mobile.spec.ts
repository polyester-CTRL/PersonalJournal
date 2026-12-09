import { expect, test } from '@playwright/test'
import { journalHarness } from '../fixtures/harness'

test('keeps a local draft offline and retries a lost response without creating a second post', async ({ page, context }) => {
  const fixture = await journalHarness()
  try {
    await context.addCookies([{ name: 'fixture_access', value: fixture.token, url: fixture.url.origin }])
    await page.goto(fixture.url.href)
    const input = page.getByLabel('本文')
    await expect(input).toBeEnabled()
    await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller), { timeout: 15000 }).toBe(true)
    await page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const open = indexedDB.open('journal-editor', 1)
        open.onsuccess = () => resolve(open.result)
        open.onerror = () => reject(open.error)
      })
      try {
        await new Promise<void>((resolve, reject) => {
          const transaction = db.transaction('draft', 'readwrite')
          transaction.objectStore('draft').put({
            editor: { type: 'note', status: 'draft', body: '更新前の原文', title: '', summary: '', slug: '', tags: '', federate: false },
            updatedAt: Date.now(),
          }, 'active')
          transaction.oncomplete = () => resolve()
          transaction.onabort = () => reject(transaction.error)
        })
      } finally { db.close() }
    })
    await page.reload()
    await expect(input).toHaveValue('更新前の原文')
    await input.fill('😀'.repeat(501))
    await expect(input).toHaveAttribute('aria-invalid', 'true')
    await expect(input).toHaveAccessibleDescription(/500文字以内/)
    await page.getByRole('button', { name: '公開', exact: true }).click()
    await expect(input).toBeFocused()
    await input.fill('😀'.repeat(500))
    await expect(input).toHaveAttribute('aria-invalid', 'false')
    await input.fill('通信切断をまたいだ短文')
    await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true)
    await context.setOffline(true)
    await page.reload()
    await expect(input).toHaveValue('通信切断をまたいだ短文')
    await page.getByRole('button', { name: '公開', exact: true }).click()
    await expect(page.getByRole('status')).toContainText('端末に保存しました')
    await context.setOffline(false)
    await page.evaluate(async () => {
      const native = window.fetch
      window.fetch = async (resource, init) => {
        const response = await native(resource, init)
        if (init?.method === 'POST') throw new Error('Fixture: response lost after commit')
        return response
      }
    })
    await page.getByRole('button', { name: '同じ操作を再送' }).click()
    await expect(page.getByRole('status')).toContainText('送信結果を確認できません')
    await page.reload()
    await page.getByRole('button', { name: '同じ操作を再送' }).click()
    await expect(page.getByRole('status')).toHaveText('公開しました')
    await expect(input).toHaveValue('')
    expect(await fixture.db.prepare('SELECT COUNT(*) AS count FROM posts').first('count')).toBe(1)
    await page.getByRole('button', { name: 'ポスト · 公開済み' }).click()
    await expect(input).toHaveValue('通信切断をまたいだ短文')
    await input.fill('編集した短文')
    await page.getByRole('button', { name: '変更を公開' }).click()
    await expect(page.getByRole('status')).toHaveText('公開しました')
    await page.getByRole('button', { name: 'ポスト · 公開済み' }).click()
    await expect(input).toHaveValue('編集した短文')
    page.once('dialog', dialog => dialog.accept())
    await page.getByRole('button', { name: '投稿を削除' }).click()
    await expect(page.getByRole('status')).toHaveText('削除しました')
    await page.getByLabel('投稿の種類').selectOption('article')
    await page.getByLabel('タイトル').fill('Markdown記事')
    await input.fill('## プレビュー見出し\n\n記事本文')
    await page.getByRole('button', { name: 'プレビュー', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'プレビュー見出し' })).toBeVisible()
    await page.getByRole('button', { name: '下書きを保存' }).click()
    await expect(page.getByRole('status')).toHaveText('下書きを保存しました')
  } finally {
    await fixture.harness.close()
  }
})

test('preserves both edits and the original pending request when tabs conflict', async ({ page, context }) => {
  const fixture = await journalHarness()
  try {
    await context.addCookies([{ name: 'fixture_access', value: fixture.token, url: fixture.url.origin }])
    const other = await context.newPage()
    await Promise.all([page.goto(fixture.url.href), other.goto(fixture.url.href)])
    await expect(page.getByLabel('本文')).toBeEnabled()
    await expect(other.getByLabel('本文')).toBeEnabled()
    await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true)
    await page.getByLabel('本文').fill('先に保存した内容')
    await context.setOffline(true)
    await page.getByRole('button', { name: '公開', exact: true }).click()
    await expect(page.getByRole('status')).toContainText('端末に保存しました')
    await other.getByLabel('本文').fill('別タブで保存した内容')
    await expect(other.getByText('この内容は復元用の下書きに保存されています', { exact: false })).toBeVisible()
    await context.setOffline(false)
    await page.reload()
    await expect(page.getByLabel('本文')).toHaveValue('先に保存した内容')
    await page.getByRole('button', { name: '同じ操作を再送' }).click()
    await expect(page.getByRole('status')).toHaveText('公開しました')
    await page.getByRole('button', { name: '別タブで保存した内容' }).click()
    await expect(page.getByLabel('本文')).toHaveValue('別タブで保存した内容')
    expect(await fixture.db.prepare('SELECT body FROM posts').first('body')).toBe('先に保存した内容')
  } finally { await fixture.harness.close() }
})

test('allows editing after a storage failure and reuses the in-memory key after opt-in', async ({ page, context }) => {
  const fixture = await journalHarness()
  try {
    await context.addCookies([{ name: 'fixture_access', value: fixture.token, url: fixture.url.origin }])
    await page.addInitScript(() => {
      indexedDB.open = () => { throw new DOMException('Test storage failure', 'SecurityError') }
    })
    await page.goto(fixture.url.href)
    const publish = page.getByRole('button', { name: '公開', exact: true })
    await page.getByLabel('本文').fill('端末保存なしの原文')
    await publish.click()
    await expect(page.getByRole('status')).toContainText('送信していません')
    await expect(page.getByLabel('本文')).toBeEditable()
    expect(await fixture.db.prepare('SELECT COUNT(*) AS count FROM posts').first('count')).toBe(0)

    await page.getByRole('checkbox', { name: /端末に保存せず送信する/ }).check()
    const keys: (string | undefined)[] = []
    page.on('request', request => {
      if (request.method() === 'POST') keys.push(request.headers()['idempotency-key'])
    })
    await page.evaluate(() => {
      const fetchNormally = window.fetch
      let loseNextResponse = true
      window.fetch = async (resource, init) => {
        const response = await fetchNormally(resource, init)
        if (loseNextResponse && init?.method === 'POST') {
          loseNextResponse = false
          throw new Error('Fixture: response lost after commit')
        }
        return response
      }
    })
    await publish.click()
    await expect(page.getByRole('status')).toContainText('送信結果を確認できません')
    await expect(page.getByText('再送情報はこの画面を開いている間だけ保持されます。')).toBeVisible()
    await expect(page.getByLabel('本文')).toHaveAttribute('readonly', '')
    await expect(page.getByLabel('本文')).toHaveValue('端末保存なしの原文')
    await page.getByRole('button', { name: '同じ操作を再送' }).click()
    await expect(page.getByRole('status')).toHaveText('公開しました')
    expect(keys).toHaveLength(2)
    expect(keys[0]).toBeTruthy()
    expect(keys[1]).toBe(keys[0])
    expect(await fixture.db.prepare('SELECT COUNT(*) AS count FROM posts').first('count')).toBe(1)
  } finally { await fixture.harness.close() }
})

test('focuses the first invalid field and presents field-specific API errors', async ({ page, context }) => {
  const fixture = await journalHarness()
  try {
    await context.addCookies([{ name: 'fixture_access', value: fixture.token, url: fixture.url.origin }])
    await page.goto(fixture.url.href)
    await page.getByLabel('投稿の種類').selectOption('article')
    const title = page.getByLabel('タイトル（公開時必須）')
    const body = page.getByLabel('本文')
    const publish = page.getByRole('button', { name: '公開', exact: true })
    await expect(title).toHaveAttribute('aria-invalid', 'false')
    await publish.click()
    await expect(title).toBeFocused()
    await expect(title).toHaveAccessibleDescription('タイトルを入力してください')
    await expect(body).toHaveAccessibleDescription(/本文を入力してください/)
    await title.fill('有効なタイトル')
    await body.fill('本文')
    const slug = page.getByLabel('URLスラッグ（省略可）')
    await slug.fill('Invalid Slug')
    await publish.click()
    await expect(slug).toBeFocused()
    await expect(slug).toHaveAttribute('aria-invalid', 'true')
    await expect(slug).toHaveAccessibleDescription(/半角小文字/)
    await slug.fill('valid-slug')
    await expect(slug).toHaveAttribute('aria-invalid', 'false')
    await publish.click()
    await expect(page.getByRole('status')).toHaveText('公開しました')
  } finally { await fixture.harness.close() }
})

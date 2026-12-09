import { readFile, readdir } from 'node:fs/promises'
import { createTestHarness, unstable_splitSqlQuery } from 'wrangler'
import { exportJWK, generateKeyPair, SignJWT } from 'jose'

const issuer = 'https://fixture.cloudflareaccess.com'
export async function journalHarness(withPublic = false, previewOrigin?: string) {
  const { privateKey, publicKey } = await generateKeyPair('RS256')
  const sign = (options: { audience?: string; expires?: number | string; subject?: string } = {}) =>
    new SignJWT({ email: 'fixture@example.com' }).setProtectedHeader({ alg: 'RS256' })
      .setIssuer(issuer).setAudience(options.audience ?? 'journal-fixture')
      .setSubject(options.subject ?? 'owner').setExpirationTime(options.expires ?? '1h').sign(privateKey)
  const token = await sign()
  const publicConfig = 'apps/public/dist/server/wrangler.json'
  const harness = createTestHarness({ workers: [
    { configPath: 'tests/fixtures/wrangler.jsonc', vars: { TEST_JWK: await exportJWK(publicKey),
      ACCESS_TEAM_DOMAIN: 'fixture.cloudflareaccess.com', ACCESS_AUD: 'journal-fixture',
      ACCESS_ALLOWED_SUBJECT: 'owner', BASE_URL: previewOrigin ?? 'https://journal.example',
      ...(previewOrigin ? { TEST_PREVIEW_TOKEN: token } : {}) } },
    ...(withPublic ? [{ configPath: publicConfig, vars: { BASE_URL: previewOrigin ?? 'https://journal.example' } }] : []),
    ...(!previewOrigin && withPublic ? [{ configPath: 'apps/worker-admin/wrangler.jsonc' }] : []),
  ] })
  try {
    const { url } = await harness.listen()
    const admin = harness.getWorker('journal-test-admin')
    const db = (await admin.getEnv()).DB as D1Database
    const migrations = 'packages/db/migrations'
    for (const file of (await readdir(migrations)).filter(name => /^\d+_.*\.sql$/.test(name)).sort()) {
      const migration = await readFile(`${migrations}/${file}`, 'utf8')
      await db.batch(unstable_splitSqlQuery(migration).map(statement => db.prepare(statement)))
    }
    return { harness, admin, db, url, token, sign }
  } catch (error) {
    await harness.close()
    throw error
  }
}

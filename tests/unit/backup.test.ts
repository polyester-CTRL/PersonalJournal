import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, rmdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'
import { unstable_splitSqlQuery } from 'wrangler'

const prepare = promisify(execFile)

it('prepares a large row for D1 without changing text, integers or empty values', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'journal-restore-'))
  const backup = join(directory, 'backup.sql')
  const restore = join(directory, 'restore.sql')
  const db = new DatabaseSync(':memory:')
  try {
    const body = 'x'.repeat(16381) + "🙂'\n" + '日'.repeat(16000)
    await writeFile(backup, `CREATE TABLE posts(id INTEGER PRIMARY KEY, body TEXT, html TEXT, note TEXT, optional TEXT);
      INSERT INTO "posts" ("id","body","html","note","optional") VALUES
      (9007199254740993,'${body.replaceAll("'", "''")}','${body.replaceAll("'", "''")}',char(65,0,66),'');
      INSERT INTO "posts" VALUES(1,'short','short','',NULL);`)

    await prepare(process.execPath, ['scripts/prepare-d1-restore.mjs', backup, restore])
    const sql = await readFile(restore, 'utf8')
    expect(unstable_splitSqlQuery(sql).every(statement => Buffer.byteLength(statement) + 2 <= 100_000)).toBe(true)
    db.exec(sql)
    const rows = db.prepare('SELECT id, body, html, note, optional FROM posts ORDER BY id')
    rows.setReadBigInts(true)
    expect(rows.all()).toEqual([
      { id: 1n, body: 'short', html: 'short', note: '', optional: null },
      { id: 9007199254740993n, body, html: body, note: 'A\u0000B', optional: '' },
    ])
    expect(db.prepare("SELECT name FROM sqlite_schema WHERE name GLOB '__journal_restore_*'").all()).toEqual([])
  } finally {
    db.close()
    await rm(backup, { force: true })
    await rm(restore, { force: true })
    await rmdir(directory)
  }
})

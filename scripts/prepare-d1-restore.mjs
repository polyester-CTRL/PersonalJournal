import { randomUUID } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import { unstable_splitSqlQuery } from 'wrangler'

const [source, output] = process.argv.slice(2)
const maxStatementBytes = 100_000
const partBytes = 16 * 1024
const insertRow = /^(INSERT\s+INTO\s+(?:"[a-z_]\w*"|[a-z_]\w*)(?:\s*\([^()]*\))?)\s+VALUES\s*\(([\s\S]*)\)$/i

async function prepareRestore() {
  if (!source || !output) throw new Error('Usage: node scripts/prepare-d1-restore.mjs <backup.sql> <new-restore.sql>')
  const statements = unstable_splitSqlQuery(await readFile(source, 'utf8'))
  const helper = '"__journal_restore_' + randomUUID().replaceAll('-', '') + '"'
  const converted = []
  const sqlite = new DatabaseSync(':memory:')
  let splitRows = 0
  try {
    for (const statement of statements) {
      if (Buffer.byteLength(statement) + 2 <= maxStatementBytes) {
        converted.push(statement)
        continue
      }
      const match = insertRow.exec(statement.trim())
      if (!match) throw new Error('Oversized statement is not a single-row INSERT from a Wrangler D1 dump')
      let row
      try {
        const values = sqlite.prepare('SELECT ' + match[2])
        values.setReturnArrays(true)
        values.setReadBigInts(true)
        row = values.get()
      } catch {
        throw new Error('Could not read the values of an oversized backup row')
      }
      const expressions = row.map((value, column) => {
        if (value === null) return 'NULL'
        if (typeof value === 'bigint' || Number.isFinite(value)) return String(value)

        const bytes = Buffer.from(value)
        for (let offset = 0; offset < bytes.length; offset += partBytes) {
          const hex = bytes.subarray(offset, offset + partBytes).toString('hex')
          converted.push(`INSERT INTO ${helper} VALUES (${column},${offset},X'${hex}')`)
        }
        if (!bytes.length) return typeof value === 'string' ? "''" : "X''"
        const type = typeof value === 'string' ? 'TEXT' : 'BLOB'
        return `(SELECT CAST(group_concat(payload,'' ORDER BY part) AS ${type}) FROM ${helper} WHERE column_id=${column})`
      })
      converted.push(`${match[1]} SELECT ${expressions.join(',')}`, `DELETE FROM ${helper}`)
      splitRows++
    }
  } finally {
    sqlite.close()
  }
  if (splitRows) {
    converted.unshift(`CREATE TABLE ${helper} (column_id INTEGER, part INTEGER, payload BLOB, PRIMARY KEY(column_id,part))`)
    converted.push(`DROP TABLE ${helper}`)
  }
  if (converted.some(statement => Buffer.byteLength(statement) + 2 > maxStatementBytes)) {
    throw new Error('Converted SQL still exceeds the D1 statement limit')
  }
  await writeFile(output, converted.map(statement => statement + ';\n').join(''), { flag: 'wx', mode: 0o600 })
  console.log(`Prepared restore SQL (${splitRows} oversized rows split)`)
}

prepareRestore().catch(error => {
  console.error(error.message)
  process.exitCode = 1
})

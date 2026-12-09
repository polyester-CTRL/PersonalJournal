import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { defineConfig } from 'vite'

const digest = value => createHash('sha256').update(value).digest('hex')

export default defineConfig({
  plugins: [{
    name: 'journal-offline-shell',
    apply: 'build',
    async writeBundle({ dir }, bundle) {
      const worker = await readFile(new URL('./sw.js', import.meta.url), 'utf8')
      const html = await readFile(resolve(dir, 'index.html'))
      const assets = Object.keys(bundle).filter(name => name.startsWith('assets/')).sort().map(name => '/' + name)
      const htmlHash = digest(html)
      const version = digest(JSON.stringify([htmlHash, assets, worker])).slice(0, 24)
      const shell = { version, htmlHash, assets }
      await writeFile(resolve(dir, 'sw.js'), 'const shell = ' + JSON.stringify(shell) + '\n' + worker)
    },
  }],
})

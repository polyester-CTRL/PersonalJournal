/* global shell */
const prefix = 'journal-shell-'
const cacheName = prefix + shell.version
const shellPaths = ['/', ...shell.assets]
const assetPath = /^\/assets\//

async function cachedShells() {
  return (await caches.keys()).filter(name => name.startsWith(prefix) && name !== cacheName).reverse()
}

async function serveAsset(request) {
  const current = await caches.match(request, { cacheName })
  if (current) return current
  const [previous] = await cachedShells()
  const retained = previous && await caches.match(request, { cacheName: previous })
  return retained || fetch(request)
}

async function fetchShell(path) {
  const response = await fetch(path, { cache: 'no-store', redirect: 'error' })
  const contentType = response.headers.get('Content-Type') ?? ''
  if (response.status !== 200 || response.redirected ||
    (path === '/' ? !contentType.startsWith('text/html') : contentType.startsWith('text/html'))) {
    throw new Error('Unavailable shell resource: ' + path)
  }
  if (path === '/') {
    const bytes = await response.clone().arrayBuffer()
    const hash = await crypto.subtle.digest('SHA-256', bytes)
    const hex = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('')
    if (hex !== shell.htmlHash) throw new Error('Shell HTML does not match this build')
  }
  return response
}

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const responses = await Promise.all(shellPaths.map(fetchShell))
    const cache = await caches.open(cacheName)
    try {
      await Promise.all(shell.assets.map((path, index) => cache.put(path, responses[index + 1])))
      // Write the navigation response last so incomplete builds cannot be used offline.
      await cache.put('/', responses[0])
    } catch (error) {
      await caches.delete(cacheName)
      throw error
    }
  })())
})

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const previous = await cachedShells()
    await Promise.all(previous.slice(1).map(name => caches.delete(name)))
    await self.clients.claim()
  })())
})

self.addEventListener('fetch', event => {
  const request = event.request
  const url = new URL(request.url)
  if (request.method !== 'GET' || url.origin !== self.location.origin || url.search ||
    !(url.pathname === '/' && request.mode === 'navigate') && !assetPath.test(url.pathname)) return

  if (url.pathname !== '/') {
    event.respondWith(serveAsset(request))
    return
  }
  event.respondWith(fetch(request).catch(async () => await caches.match(request, { cacheName }) ?? Response.error()))
})

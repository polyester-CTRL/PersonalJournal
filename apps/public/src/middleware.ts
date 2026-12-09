import { defineMiddleware } from 'astro:middleware'

export const onRequest = defineMiddleware(async ({ url, request }, next) => {
  if (url.pathname.startsWith('/ap/') || url.pathname === '/.well-known/webfinger') {
    const inbox = request.method === 'POST' && url.pathname.endsWith('/inbox')
    return new Response(null, { status: inbox ? 503 : 404,
      headers: { 'Cache-Control': 'no-store', ...(inbox ? { 'Retry-After': '900' } : {}) } })
  }
  const response = await next()
  const headers = new Headers(response.headers)
  headers.set('X-Content-Type-Options', 'nosniff')
  headers.set('Referrer-Policy', 'strict-origin-when-cross-origin')
  headers.set('Content-Security-Policy', "default-src 'none'; style-src 'self' 'unsafe-inline'; img-src 'self'; frame-ancestors 'none'; base-uri 'none'")
  headers.set('Cache-Control', 'no-store')
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
})

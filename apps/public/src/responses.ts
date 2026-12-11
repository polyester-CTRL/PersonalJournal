export function federationUnavailable(path: string, method: string) {
  if (path !== '/.well-known/webfinger' && !path.startsWith('/ap/')) return undefined
  const inbox = method === 'POST' && path.endsWith('/inbox')
  return new Response(null, { status: inbox ? 503 : 404,
    headers: { 'Cache-Control': 'no-store', ...(inbox ? { 'Retry-After': '900' } : {}) } })
}

export function withPublicHeaders(response: Response) {
  const headers = new Headers(response.headers)
  headers.set('X-Content-Type-Options', 'nosniff')
  headers.set('Referrer-Policy', 'strict-origin-when-cross-origin')
  headers.set('Content-Security-Policy', "default-src 'none'; style-src 'self' 'unsafe-inline'; img-src 'self'; frame-ancestors 'none'; base-uri 'none'")
  headers.set('Cache-Control', 'no-store')
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
}

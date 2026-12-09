import { createRemoteJWKSet, jwtVerify } from 'jose'
import type { SiteMetadata } from '../../packages/shared/config'

export interface AdminEnv extends AdminBindings, SiteMetadata {
  ACCESS_TEAM_DOMAIN?: string
  ACCESS_AUD?: string
  ACCESS_ALLOWED_EMAIL?: string
  ACCESS_ALLOWED_SUBJECT?: string
}

type Resolver = ReturnType<typeof createRemoteJWKSet>
const resolvers = new Map<string, Resolver>()

function accessIssuer(env: AdminEnv) {
  const host = env.ACCESS_TEAM_DOMAIN
  if (!host || !/^[a-z0-9-]+\.cloudflareaccess\.com$/.test(host) ||
      !env.ACCESS_AUD || (!env.ACCESS_ALLOWED_EMAIL && !env.ACCESS_ALLOWED_SUBJECT)) return
  return 'https://' + host
}

export async function verifyAccess(request: Request, env: AdminEnv) {
  const issuer = accessIssuer(env)
  if (!issuer) return
  let resolver = resolvers.get(issuer)
  if (!resolver) {
    resolver = createRemoteJWKSet(new URL(issuer + '/cdn-cgi/access/certs'), { timeoutDuration: 2500 })
    if (resolvers.size >= 4) resolvers.clear()
    resolvers.set(issuer, resolver)
  }
  return verifyAccessWithKey(request, env, resolver)
}

export async function verifyAccessWithKey(request: Request, env: AdminEnv, resolver: import('jose').JWTVerifyGetKey) {
  const issuer = accessIssuer(env)
  const token = request.headers.get('Cf-Access-Jwt-Assertion')
  if (!issuer || !token || token.length > 8192) return
  try {
    const { payload } = await jwtVerify(token, resolver, {
      algorithms: ['RS256'],
      requiredClaims: ['exp', 'sub'],
      issuer,
      audience: env.ACCESS_AUD,
    })
    if (env.ACCESS_ALLOWED_SUBJECT && payload.sub !== env.ACCESS_ALLOWED_SUBJECT) return
    if (env.ACCESS_ALLOWED_EMAIL &&
      (typeof payload.email !== 'string' || payload.email.toLowerCase() !== env.ACCESS_ALLOWED_EMAIL.toLowerCase())) return
    return { id: payload.sub }
  } catch {
    return
  }
}

import type { SiteEnv } from '../shared/config'

export function actorUrl(env: SiteEnv) {
  const username = env.ACTOR_USERNAME || 'me'
  if (!/^[a-z0-9_]{1,64}$/.test(username)) throw new Error('Invalid actor username')
  return new URL('/ap/users/' + username, env.BASE_URL).href
}
export const publicAudience = 'https://www.w3.org/ns/activitystreams#Public'

export interface SiteMetadata {
  SITE_NAME?: string
  SITE_DESCRIPTION?: string
  SITE_TIMEZONE?: string
  SITE_LANGUAGE?: string
  ACTOR_USERNAME?: string
}

export type SiteEnv = Pick<PublicBindings, 'DB' | 'BASE_URL'> & SiteMetadata

export function postPath(post: { type: string; slug: string | null; id: string }) {
  return post.type === 'article' ? '/blog/' + encodeURIComponent(post.slug ?? post.id) : '/notes/' + post.id
}

export function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[char]!)
}

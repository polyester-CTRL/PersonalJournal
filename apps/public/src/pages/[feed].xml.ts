import type { APIRoute } from 'astro'
import { siteEnv as env } from '../bindings'
import { listPublicPosts } from '../../../../packages/db/read'
import { escapeHtml, postPath } from '../../../../packages/shared/config'

const xml = (value: string) => escapeHtml(value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/gu, ''))
export const GET: APIRoute = async ({ params }) => {
  const feed = params.feed
  if (feed !== 'rss' && feed !== 'blog' && feed !== 'notes') return new Response(null, { status: 404 })
  const type = feed === 'blog' ? 'article' : feed === 'notes' ? 'note' : undefined
  const { items } = await listPublicPosts(env.DB, { type }, true)
  const content = items.map(post => {
    const url = xml(new URL(postPath(post), env.BASE_URL).href)
    const title = xml(post.title || Array.from(post.body).slice(0, 70).join(''))
    return `<item><title>${title}</title><link>${url}</link><guid>${url}</guid><description>${xml(post.body_html)}</description><pubDate>${new Date(post.published_at!).toUTCString()}</pubDate></item>`
  }).join('')
  return new Response(`<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>${xml(env.SITE_NAME || 'Personal Journal')}</title><link>${xml(env.BASE_URL)}</link><description>${xml(env.SITE_DESCRIPTION || '記事とポストの個人ブログ')}</description><language>${xml(env.SITE_LANGUAGE || 'ja')}</language>${content}</channel></rss>`,
    { headers: { 'Content-Type': 'application/rss+xml; charset=utf-8' } })
}

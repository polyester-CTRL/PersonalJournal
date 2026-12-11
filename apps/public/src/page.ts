import { listPublicPosts, publicPostDetails } from '../../../packages/db/public-read'
import type { SiteEnv } from '../../../packages/shared/config'
import { decodeCursor } from '../../../packages/shared/cursor'

export async function readPage(env: SiteEnv, url: URL, parts: string[]) {
  const [section, value] = parts
  const type = section === 'blog' ? 'article' : section === 'notes' ? 'note' : undefined
  let title = 'タイムライン'
  let post: Awaited<ReturnType<typeof publicPostDetails>>
  let page: Awaited<ReturnType<typeof listPublicPosts>> | undefined
  let status: 200 | 400 | 404 = 200
  const about = section === 'about' && !value
  const isList = !section || (type && !value) || (section === 'tags' && value)
  const cursor = url.searchParams.get('cursor')
  if (parts.length > 2) status = 404
  else if (about) title = 'このサイトについて'
  else if (isList) {
    title = section === 'blog' ? '記事' : section === 'notes' ? 'ポスト' : section === 'tags' ? '#' + value : title
    try { decodeCursor(cursor) } catch { status = 400 }
    if (status === 200) page = await listPublicPosts(env.DB, { type, cursor, tag: section === 'tags' ? value : undefined })
  } else if (type && value) {
    post = await publicPostDetails(env.DB, type, value)
    if (post) title = post.title ?? Array.from(post.body).slice(0, 70).join('')
    else status = 404
  } else status = 404
  if (status === 404) title = 'ページが見つかりません'
  if (status === 400) title = 'ページ指定が無効です'
  const site = env.SITE_NAME || 'Personal Journal'
  const language = env.SITE_LANGUAGE || 'ja'
  const description = post?.summary || (post ? Array.from(post.body).slice(0, 160).join('') : '') || env.SITE_DESCRIPTION || '記事とポストの個人ブログ'
  const canonical = new URL(url.pathname + (page && cursor ? '?cursor=' + encodeURIComponent(cursor) : ''), env.BASE_URL)
  return { title, site, language, description, canonical, about, post, page, status }
}

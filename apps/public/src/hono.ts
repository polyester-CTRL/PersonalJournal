import { Hono } from 'hono'
import { html, raw } from 'hono/html'
import { postPath, type SiteEnv } from '../../../packages/shared/config'
import { serveFeed } from './feed'
import { readPage } from './page'
import { federationUnavailable, withPublicHeaders } from './responses'
import { siteCss } from './site-css'

function renderPage(env: SiteEnv, view: Awaited<ReturnType<typeof readPage>>) {
  const { title, site, language, description, canonical, about, post, page } = view
  let format: Intl.DateTimeFormat | undefined
  const time = (item: { published_at: number | null }) => {
    const date = new Date(item.published_at ?? 0)
    format ??= new Intl.DateTimeFormat(language, { dateStyle: 'long', timeZone: env.SITE_TIMEZONE || 'Asia/Tokyo' })
    return html`<time datetime="${date.toISOString()}">${format.format(date)}</time>`
  }
  return html`<!doctype html>
<html lang="${language}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${title} | ${site}</title>
  <meta name="description" content="${description}">
  <meta property="og:title" content="${title}">
  <meta property="og:description" content="${description}">
  <meta property="og:url" content="${canonical.href}">
  <meta property="og:type" content="${post ? 'article' : 'website'}">
  <link rel="canonical" href="${canonical.href}">
  <link rel="alternate" type="application/rss+xml" title="すべての投稿" href="/rss.xml">
  <link rel="alternate" type="application/rss+xml" title="記事" href="/blog.xml">
  <link rel="alternate" type="application/rss+xml" title="ポスト" href="/notes.xml">
  <style>${raw(siteCss)}</style>
</head>
<body>
  <header class="site-header">
    <a class="brand" href="/">${site}</a>
    <nav aria-label="メイン"><a href="/blog">記事</a><a href="/notes">ポスト</a><a href="/about">概要</a></nav>
  </header>
  <main>
    <h1>${title}</h1>
    ${about ? html`<p>${description}</p>` : ''}
    ${post ? html`<article>
      ${time(post)}
      <div class="content">${raw(post.body_html)}</div>
      ${post.tags.length ? html`<ul class="tags">${post.tags.map(tag => html`<li><a href="${'/tags/' + encodeURIComponent(tag)}">#${tag}</a></li>`)}</ul>` : ''}
    </article>` : ''}
    ${page && !page.items.length ? html`<p>表示できる投稿はありません。</p>` : ''}
    ${page?.items.map(item => html`<article class="entry">
      ${time(item)}
      ${item.type === 'article'
        ? html`<h2><a href="${postPath(item)}">${item.title}</a></h2>${item.summary ? html`<p>${item.summary}</p>` : ''}`
        : html`<div class="content">${raw(item.body_html)}</div><a class="permalink" href="${postPath(item)}">投稿を開く</a>`}
    </article>`)}
    ${page?.cursor ? html`<a class="next" href="${'?cursor=' + encodeURIComponent(page.cursor)}">次のページ</a>` : ''}
  </main>
  <footer><a href="/rss.xml">RSS</a></footer>
</body>
</html>`
}

const app = new Hono<{ Bindings: SiteEnv }>()

app.use('*', async (c, next) => {
  const disabled = federationUnavailable(new URL(c.req.url).pathname, c.req.method)
  if (disabled) return disabled
  await next()
  c.res = withPublicHeaders(c.res)
})

app.get('*', async c => {
  const url = new URL(c.req.url)
  let parts: string[]
  try { parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent) }
  catch { return c.text('無効な URL', 400) }
  if (parts.length === 1 && parts[0].endsWith('.xml')) return serveFeed(c.env, parts[0].slice(0, -4))
  const view = await readPage(c.env, url, parts)
  return c.html(renderPage(c.env, view), view.status)
})

app.all('*', c => c.text('Method Not Allowed', 405, { Allow: 'GET, HEAD' }))

export default app

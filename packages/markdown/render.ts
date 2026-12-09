import { Marked } from 'marked'
import sanitize from 'sanitize-html'
import { escapeHtml } from '../shared/config'

const markdown = new Marked({ renderer: { html: ({ raw }) => escapeHtml(raw) } })

export function renderBody(type: 'note' | 'article', body: string) {
  if (type === 'note') {
    const pieces = body.split(/(https?:\/\/[^\s<>"']+)/gi)
    const linked = pieces.map((piece, index) => {
      const escaped = escapeHtml(piece)
      return index % 2 ? '<a href="' + escaped + '" rel="nofollow noopener">' + escaped + '</a>' : escaped
    })
    return '<p>' + linked.join('').replace(/\r?\n/g, '<br>') + '</p>'
  }
  const html = markdown.parse(body, { async: false })
  return sanitize(html, {
    allowedTags: ['p', 'br', 'a', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'strong', 'em',
      'ul', 'ol', 'li', 'pre', 'code', 'blockquote', 'hr', 'del', 'table', 'thead', 'tbody', 'tr', 'td', 'th'],
    allowedAttributes: { a: ['href', 'title', 'rel'] },
    allowedSchemes: ['https', 'http', 'mailto'],
    allowProtocolRelative: false,
    transformTags: { a: sanitize.simpleTransform('a', { rel: 'nofollow noopener' }) },
  })
}

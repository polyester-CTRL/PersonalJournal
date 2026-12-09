export interface ExportPost {
  id: string
  type: 'note' | 'article'
  status: 'draft' | 'published'
  slug: string | null
  title: string | null
  body: string
  summary: string | null
  federate: boolean
  version: number
  created_at: number
  updated_at: number
  published_at: number | null
  tags: string[]
}

export interface ExportPage {
  version: 1
  posts: ExportPost[]
  cursor: string | null
}

export function exportMarkdown({ id, title, type, body }: ExportPost) {
  const content = type === 'note' ? body.split('\n').map(line => '    ' + line).join('\n') : body
  return '# ' + (title || id) + '\n\n' + content + '\n\n---\n\n'
}

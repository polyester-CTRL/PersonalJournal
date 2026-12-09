/// <reference types="vite/client" />
import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { activeDraft, clearAllDrafts, clearDraft, listRecoveries, loadDraft, saveDraft,
  type Editor, type LocatedDraft, type Pending } from './drafts'
import { bodyTooLarge, codePoints, noteLimit } from '../../../packages/shared/post-limits'
import { exportMarkdown, type ExportPage } from '../../../packages/shared/post-export'
import './style.css'

const empty: Editor = { type: 'note', status: 'draft', body: '', title: '', summary: '', slug: '', tags: '', federate: false }
const api = '/api/v1'
interface Item { id: string; title: string | null; status: string; type: string }
interface SavedPost { id: string; version: number; status: Editor['status'] | 'deleted' }
interface Deliveries {
  items: { id: string; type: string; status: string; attempts: number; last_error: string | null }[]
  summary: { pending: number | null; dead: number | null; oldest: number | null; unexpanded: number }
}
type Details = Omit<Editor, 'title' | 'summary' | 'slug' | 'tags'> & {
  title: string | null; summary: string | null; slug: string | null; tags: string[]
}
const fieldOrder = ['title', 'summary', 'slug', 'body', 'tags'] as const
type Field = typeof fieldOrder[number]
type FieldErrors = Partial<Record<Field, string>>
type RequestError = Error & { status?: number; fields?: FieldErrors }

async function request<T>(path: string, options?: RequestInit) {
  const response = await fetch(api + path, options)
  if (!response.ok) {
    const failure = await response.json().catch(() => null) as { error?: { message?: string; fields?: FieldErrors } } | null
    throw Object.assign(new Error(failure?.error?.message || '操作に失敗しました'),
      { status: response.status, fields: failure?.error?.fields })
  }
  return await response.json() as T
}

function Journal() {
  const [editor, setEditor] = useState(empty)
  const [pending, setPending] = useState<Pending>()
  const [items, setItems] = useState<Item[]>([])
  const [cursor, setCursor] = useState<string | null>(null)
  const [ready, setReady] = useState(false)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [exporting, setExporting] = useState(false)
  const [exportFile, setExportFile] = useState<{ url: string; name: string }>()
  const [preview, setPreview] = useState('')
  const [deliveries, setDeliveries] = useState<Deliveries>()
  const [online, setOnline] = useState(navigator.onLine)
  const [storageError, setStorageError] = useState(false)
  const [allowMemoryOnly, setAllowMemoryOnly] = useState(false)
  const [memoryOnlyPending, setMemoryOnlyPending] = useState(false)
  const [recoveries, setRecoveries] = useState<LocatedDraft[]>([])
  const [draftKey, setDraftKey] = useState(activeDraft.key)
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({})
  const [focusTarget, setFocusTarget] = useState<{ field: Field }>()
  const location = useRef(activeDraft)
  const persistence = useRef<Promise<unknown>>(Promise.resolve())
  const writing = useRef(false)
  const count = editor.type === 'note' ? codePoints(editor.body) : 0
  const bodyLimitError = editor.type === 'note' && count > noteLimit
    ? `ポストは${noteLimit}文字以内で入力してください`
    : bodyTooLarge(editor.body) ? '本文は64 KiB以内で入力してください' : undefined
  const bodyError = bodyLimitError ?? fieldErrors.body

  async function refresh(after?: string) {
    const page = await request<{ items: Item[]; cursor: string | null }>('/posts' + (after ? '?cursor=' + encodeURIComponent(after) : ''))
    setItems(previous => after ? [...previous, ...page.items] : page.items)
    setCursor(page.cursor)
  }
  async function refreshDeliveries() {
    try { setDeliveries(await request<Deliveries>('/deliveries')) }
    catch { setNotice('配送状態を取得できません') }
  }
  async function prepareExport(format: 'json' | 'markdown') {
    setExporting(true)
    setExportFile(undefined)
    setNotice('')
    const markdown = format === 'markdown'
    const parts: BlobPart[] = markdown ? [] : ['{"version":1,"posts":[']
    let cursor: string | null = null
    let hasPosts = false
    try {
      do {
        const path = '/export/page' + (cursor ? '?cursor=' + encodeURIComponent(cursor) : '')
        const page: ExportPage = await request<ExportPage>(path, { cache: 'no-store', redirect: 'error' })
        if (page.posts.length) {
          const contents = markdown ? page.posts.map(exportMarkdown).join('')
            : (hasPosts ? ',' : '') + page.posts.map(post => JSON.stringify(post)).join(',')
          parts.push(new Blob([contents]))
          hasPosts = true
        }
        cursor = page.cursor
      } while (cursor)
      if (!markdown) parts.push(']}')
      const file = new Blob(parts, { type: (markdown ? 'text/markdown' : 'application/json') + '; charset=utf-8' })
      setExportFile({ url: URL.createObjectURL(file), name: markdown ? 'journal.md' : 'journal.json' })
      setNotice('エクスポートの準備ができました')
    } catch (cause) {
      const error = cause as RequestError
      setNotice(error.status ? error.message : 'エクスポートを取得できませんでした。接続を確認してやり直してください')
    } finally {
      setExporting(false)
    }
  }

  useEffect(() => {
    if (exportFile) return () => URL.revokeObjectURL(exportFile.url)
  }, [exportFile])

  useEffect(() => {
    void Promise.all([loadDraft(), listRecoveries()]).then(([saved, recovered]) => {
      if (saved) {
        location.current = saved.location
        setEditor(saved.draft.editor)
        setPending(saved.draft.pending)
      }
      setRecoveries(recovered)
    }).catch(() => setStorageError(true)).finally(() => setReady(true))
    if (navigator.onLine) void refresh().catch(() => setNotice('投稿一覧を取得できません'))
    const sync = () => { setOnline(navigator.onLine); if (navigator.onLine) void refresh().catch(() => {}) }
    const refreshRecoveries = () => { void listRecoveries().then(setRecoveries).catch(() => {}) }
    window.addEventListener('online', sync)
    window.addEventListener('offline', sync)
    window.addEventListener('focus', refreshRecoveries)
    return () => {
      window.removeEventListener('online', sync)
      window.removeEventListener('offline', sync)
      window.removeEventListener('focus', refreshRecoveries)
    }
  }, [])

  useEffect(() => {
    if (focusTarget && !busy && !pending) {
      document.getElementById('post-' + focusTarget.field)?.focus()
      setFocusTarget(undefined)
    }
  }, [focusTarget, busy, pending])

  function showErrors(errors: FieldErrors) {
    setFieldErrors(errors)
    const field = fieldOrder.find(name => errors[name])
    if (field) setFocusTarget({ field })
  }

  function fieldAttributes(field: Field, error = fieldErrors[field], hint?: string) {
    return {
      id: 'post-' + field,
      'aria-invalid': Boolean(error),
      'aria-describedby': [hint, error && 'error-' + field].filter(Boolean).join(' ') || undefined,
    }
  }

  function persist(next: Editor, operation?: Pending) {
    const draft = { editor: next, pending: operation, updatedAt: Date.now() }
    persistence.current = persistence.current.catch(() => {}).then(async () => {
      const previous = location.current
      const saved = await saveDraft(previous, draft)
      location.current = saved
      setStorageError(false)
      setAllowMemoryOnly(false)
      if (previous.key !== saved.key) {
        setDraftKey(saved.key)
        void listRecoveries().then(setRecoveries).catch(() => {})
      }
    }).catch(error => {
      setStorageError(true)
      throw error
    })
    return persistence.current
  }

  function change(next: Editor, field?: Field) {
    setEditor(next)
    setPreview('')
    setFieldErrors(previous => field ? { ...previous, [field]: undefined } : {})
    void persist(next).catch(() => {})
  }

  async function restore(key: string) {
    if (writing.current || pending) return
    writing.current = true
    setBusy(true)
    try {
      await persistence.current
      const saved = await loadDraft(key)
      if (!saved) { setNotice('この下書きは見つかりません'); return }
      location.current = saved.location
      setDraftKey(saved.location.key)
      setEditor(saved.draft.editor)
      setPending(saved.draft.pending)
      setPreview('')
      setFieldErrors({})
      setNotice('端末の下書きを開きました')
    } catch { setNotice('端末の下書きを開けません') }
    finally { writing.current = false; setBusy(false) }
  }

  function resetEditor() {
    location.current = activeDraft
    setDraftKey(activeDraft.key)
    setEditor(empty)
    setPending(undefined)
    setMemoryOnlyPending(false)
    setPreview('')
    setFieldErrors({})
  }

  async function removeAllDrafts(logout = false) {
    if (writing.current) return
    writing.current = true
    setBusy(true)
    try {
      await persistence.current.catch(() => {})
      await clearAllDrafts()
      persistence.current = Promise.resolve()
      resetEditor()
      setRecoveries([])
      setStorageError(false)
      setAllowMemoryOnly(false)
      setNotice('端末の下書きを消去しました')
      if (logout) window.location.assign('/cdn-cgi/access/logout')
    } catch {
      setStorageError(true)
      setNotice('端末の下書きを消去できません')
    } finally { writing.current = false; setBusy(false) }
  }

  async function send(operation: Pending) {
    if (writing.current) return
    writing.current = true
    setBusy(true)
    setNotice('')
    try {
      const stored = await persist(editor, operation).then(() => true, () => false)
      if (!stored && (!allowMemoryOnly || !navigator.onLine)) {
        setNotice('端末に保存できなかったため、送信していません。原文はこの画面で編集またはコピーできます')
        return
      }
      setPending(operation)
      setMemoryOnlyPending(!stored)
      if (!navigator.onLine) { setNotice('端末に保存しました。接続後に再送できます'); return }
      const payload = await request<SavedPost>(operation.path, {
        method: operation.method, body: operation.body,
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': operation.key },
      })
      if (operation.clearOnSuccess) {
        if (stored) {
          const sentDraft = location.current
          await clearDraft(sentDraft).then(cleared => {
            if (cleared) setRecoveries(previous => previous.filter(item => item.location.key !== sentDraft.key))
          }).catch(() => setStorageError(true))
        }
        resetEditor()
      } else {
        if (payload.status === 'deleted') throw new Error('Unexpected post status')
        const saved = { ...editor, id: payload.id, version: payload.version, status: payload.status }
        await persist(saved).catch(() => {})
        setEditor(saved)
        setPending(undefined)
        setMemoryOnlyPending(false)
      }
      setNotice(payload.status === 'deleted' ? '削除しました' : payload.status === 'published' ? '公開しました'
        : '下書きを保存しました')
      void refresh().catch(() => {})
    } catch (error) {
      const { status, message, fields } = error as RequestError
      if (status === 422 || status === 404 || status === 409) {
        setPending(undefined)
        setMemoryOnlyPending(false)
        await persist(editor).catch(() => {})
        if (fields) showErrors(fields)
        setNotice(message)
      } else setNotice('送信結果を確認できません。接続を確認して同じ操作を再送できます')
    } finally {
      writing.current = false
      setBusy(false)
    }
  }

  function submission(status: 'draft' | 'published') {
    if (!ready || pending || writing.current) return
    const { id, type, title, body, summary, slug, federate, tags, version } = editor
    const errors: FieldErrors = {}
    if (status === 'published' && type === 'article' && !title.trim()) errors.title = 'タイトルを入力してください'
    if (bodyLimitError) errors.body = bodyLimitError
    else if (status === 'published' && !body.trim()) errors.body = '本文を入力してください'
    showErrors(errors)
    if (Object.keys(errors).length) { setNotice('入力内容を確認してください'); return }
    const values = { type, title, body, summary, slug: slug || undefined, status,
      federate, tags: tags.split(',').map(tag => tag.trim()).filter(Boolean), expectedVersion: version }
    void send({ key: crypto.randomUUID(), path: id ? '/posts/' + id : '/posts',
      method: id ? 'PATCH' : 'POST', body: JSON.stringify(values), clearOnSuccess: status === 'published' })
  }

  async function select(id: string) {
    if (pending || writing.current) return
    if ((editor.body || editor.title || editor.summary || editor.slug || editor.tags) &&
      !window.confirm('編集中の内容を開く投稿で置き換えますか？')) return
    writing.current = true
    setBusy(true)
    try {
      const item = await request<Details>('/posts/' + id)
      change({ ...item, title: item.title ?? '', summary: item.summary ?? '', slug: item.slug ?? '', tags: item.tags.join(', ') })
    } catch { setNotice('投稿を開けません') }
    finally { writing.current = false; setBusy(false) }
  }

  return <main>
    <header><h1>Personal Journal</h1><span>{online ? '接続中' : 'オフライン'}</span></header>
    <h2>{editor.id ? '投稿を編集' : '新規投稿'}</h2>
    <p className="help">編集中の下書きはこの端末に保存されます。</p>
    <div aria-live="polite">
      {storageError && <p className="invalid">端末に下書きを保存できません。必要な原文はこの画面からコピーしてください。</p>}
      {memoryOnlyPending && <p>再送情報はこの画面を開いている間だけ保持されます。</p>}
      {draftKey !== activeDraft.key && <p>別の下書きと上書きが競合したため、この内容は復元用の下書きに保存されています。</p>}
    </div>
    {storageError && online && <label className="check">
      <input type="checkbox" checked={allowMemoryOnly} disabled={busy}
        onChange={event => setAllowMemoryOnly(event.target.checked)} />
      端末に保存せず送信する（再読み込みすると未保存の原文や再送情報が失われます）
    </label>}
    <form noValidate onSubmit={event => { event.preventDefault(); submission('published') }}>
      <fieldset disabled={!ready || busy}>
        <label>投稿の種類
          <select value={editor.type} disabled={!!pending || editor.status === 'published'} onChange={event => change({ ...editor, type: event.target.value as Editor['type'] })}>
            <option value="note">ポスト</option><option value="article">Markdown記事</option>
          </select>
        </label>
        {editor.type === 'article' && <>
          <label htmlFor="post-title">タイトル（公開時必須）<input {...fieldAttributes('title')} required readOnly={!!pending}
            value={editor.title} onChange={event => change({ ...editor, title: event.target.value }, 'title')} /></label>
          {fieldErrors.title && <p className="invalid" id="error-title">{fieldErrors.title}</p>}
          <label htmlFor="post-summary">概要<input {...fieldAttributes('summary')} value={editor.summary} readOnly={!!pending}
            onChange={event => change({ ...editor, summary: event.target.value }, 'summary')} /></label>
          {fieldErrors.summary && <p className="invalid" id="error-summary">{fieldErrors.summary}</p>}
          <label htmlFor="post-slug">URLスラッグ（省略可）<input {...fieldAttributes('slug')} value={editor.slug}
            readOnly={!!pending || editor.status === 'published'} onChange={event => change({ ...editor, slug: event.target.value }, 'slug')} /></label>
          {fieldErrors.slug && <p className="invalid" id="error-slug">{fieldErrors.slug}</p>}
        </>}
        <label htmlFor="post-body">本文<textarea {...fieldAttributes('body', bodyError, 'body-limit')}
          required readOnly={!!pending} rows={editor.type === 'article' ? 10 : 5} value={editor.body}
          onChange={event => change({ ...editor, body: event.target.value }, 'body')} /></label>
        <p className="help" id="body-limit">{editor.type === 'note' ? `${count} / ${noteLimit}文字` : '本文は64 KiB以内'}</p>
        <div aria-live="polite">{bodyError && <p className="invalid" id="error-body">{bodyError}</p>}</div>
        <label htmlFor="post-tags">タグ（カンマ区切り）<input {...fieldAttributes('tags')} value={editor.tags} readOnly={!!pending}
          onChange={event => change({ ...editor, tags: event.target.value }, 'tags')} /></label>
        {fieldErrors.tags && <p className="invalid" id="error-tags">{fieldErrors.tags}</p>}
        <label className="check"><input type="checkbox" checked={editor.federate} disabled={!!pending || editor.status === 'published'}
          onChange={event => change({ ...editor, federate: event.target.checked })} />連合対象にする（外部配送は現在停止中）</label>
        <div className="actions">
          <button className="primary" type="submit" disabled={!!pending}>{editor.status === 'published' ? '変更を公開' : '公開'}</button>
          {editor.status === 'draft' && <button type="button" disabled={!!pending} onClick={() => submission('draft')}>下書きを保存</button>}
          {editor.type === 'article' && <button type="button" disabled={!!pending} onClick={() => {
            void request<{ html: string }>('/preview', { method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ type: 'article', body: editor.body }) })
              .then(result => setPreview(result.html)).catch((error: RequestError) => {
                if (error.fields) showErrors(error.fields)
                setNotice(error.fields ? error.message : 'プレビューを取得できません')
              })
          }}>プレビュー</button>}
          {editor.id && <button type="button" disabled={!!pending} onClick={() => {
            if (window.confirm('この投稿を削除しますか？')) void send({ key: crypto.randomUUID(), path: '/posts/' + editor.id,
              method: 'DELETE', body: JSON.stringify({ expectedVersion: editor.version }), clearOnSuccess: true })
          }}>投稿を削除</button>}
        </div>
      </fieldset>
    </form>
    {pending && <button type="button" disabled={busy || !online} onClick={() => void send(pending)}>同じ操作を再送</button>}
    <p role="status">{notice}</p>
    {(draftKey !== activeDraft.key || recoveries.some(item => item.location.key !== draftKey)) && <section>
      <h2>端末の下書きを復元</h2>
      <ul>
        {draftKey !== activeDraft.key && <li><button disabled={busy || !!pending}
          onClick={() => void restore(activeDraft.key)}>通常の端末下書きを開く</button></li>}
        {recoveries.filter(item => item.location.key !== draftKey).map(({ location, draft }) => <li key={location.key}>
          <button disabled={busy || !!pending} onClick={() => void restore(location.key)}>
            {Array.from(draft.editor.title || draft.editor.body || '無題の下書き').slice(0, 40).join('')}
          </button>
        </li>)}
      </ul>
    </section>}
    {preview && <section className="preview"><h2>プレビュー</h2><div dangerouslySetInnerHTML={{ __html: preview }} /></section>}
    <section>
      <h2>下書きと公開済み投稿</h2>
      <ul>{items.map(item => <li key={item.id}><button disabled={!!pending || busy} onClick={() => void select(item.id)}>
        {item.title || (item.type === 'note' ? 'ポスト' : '記事')} · {item.status === 'draft' ? '下書き' : '公開済み'}
      </button></li>)}</ul>
      {cursor && <button onClick={() => void refresh(cursor).catch(() => setNotice('投稿一覧を取得できません'))}>さらに表示</button>}
    </section>
    <section><h2>エクスポート</h2><div className="actions">
      <button type="button" disabled={!online || exporting} onClick={() => void prepareExport('json')}>JSON を準備</button>
      <button type="button" disabled={!online || exporting} onClick={() => void prepareExport('markdown')}>Markdown を準備</button>
      {exporting && <progress aria-label="エクスポートを準備中" />}
      {exportFile && <a href={exportFile.url} download={exportFile.name}>{exportFile.name} を保存</a>}
    </div></section>
    <section>
      <h2>配送状況</h2>
      <p>外部配送は停止中です。</p>
      <button onClick={() => void refreshDeliveries()}>配送状況を取得</button>
      {deliveries && <>
        <p>展開待ち {deliveries.summary.unexpanded} 件 ／ 配送待ち {deliveries.summary.pending ?? 0} 件 ／ 失敗 {deliveries.summary.dead ?? 0} 件</p>
        {deliveries.summary.oldest !== null && <p>最古の配送待ち {new Date(deliveries.summary.oldest).toLocaleString('ja-JP')}</p>}
        <ul>{deliveries.items.map(job => <li key={job.id}>
          {job.type} · {job.status} · {job.attempts} 回 {job.last_error}
          {['dead', 'retry'].includes(job.status) && <button onClick={event => {
            const button = event.currentTarget
            button.disabled = true
            void request('/deliveries/' + job.id + '/retry', {
              method: 'POST', body: '{}', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() },
            }).then(refreshDeliveries).catch(() => setNotice('配送を再登録できません')).finally(() => { button.disabled = false })
          }}>再送待ちに戻す</button>}
        </li>)}</ul>
      </>}
    </section>
    <details><summary>ホーム画面に追加する</summary><p>iOSのSafariでは共有メニューから「ホーム画面に追加」。AndroidのChromeではメニューから「ホーム画面に追加」を選択します。</p></details>
    <div className="actions">
      <button disabled={busy || !ready} onClick={() => {
        if (window.confirm('端末にある下書きと再送情報をすべて消去しますか？')) void removeAllDrafts()
      }}>端末の下書きを消去</button>
      <button disabled={busy || !ready} onClick={() => {
        void removeAllDrafts(true)
      }}>ログアウト</button>
    </div>
  </main>
}

createRoot(document.getElementById('root')!).render(<Journal />)
if ('serviceWorker' in navigator) {
  if (import.meta.env.PROD) void navigator.serviceWorker.register('/sw.js').catch(() => {})
}

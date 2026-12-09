export interface Editor {
  id?: string
  version?: number
  status: 'draft' | 'published'
  type: 'note' | 'article'
  body: string
  title: string
  summary: string
  slug: string
  tags: string
  federate: boolean
}

export interface Pending {
  key: string
  path: string
  method: string
  body: string
  clearOnSuccess: boolean
}

export interface LocalDraft { editor: Editor; pending?: Pending; updatedAt: number }

const activeKey = 'active'
type Location = { key: string; revision?: string | number }
type StoredDraft = LocalDraft & { revision?: string; recoveryKey?: string }
export interface LocatedDraft { location: Location; draft: LocalDraft }
export const activeDraft: Location = { key: activeKey }
const revisionOf = (draft?: StoredDraft) => draft?.revision ?? draft?.updatedAt

function open() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('journal-editor', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('draft')
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

async function withStore<T>(mode: IDBTransactionMode, operation: (store: IDBObjectStore) => IDBRequest<T>) {
  const db = await open()
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = db.transaction('draft', mode)
      const request = operation(transaction.objectStore('draft'))
      transaction.oncomplete = () => resolve(request.result)
      transaction.onabort = () => reject(transaction.error)
      transaction.onerror = () => reject(transaction.error)
    })
  } finally { db.close() }
}
function locate(key: string, draft: StoredDraft): LocatedDraft {
  return { location: { key, revision: revisionOf(draft) }, draft }
}

export async function loadDraft(key = activeKey) {
  const draft: StoredDraft | undefined = await withStore('readonly', store => store.get(key))
  return draft && locate(key, draft)
}

export async function listRecoveries() {
  const drafts: StoredDraft[] = await withStore('readonly', store => store.getAll())
  return drafts.flatMap(draft => draft.recoveryKey ? [locate(draft.recoveryKey, draft)] : [])
    .sort((left, right) => right.draft.updatedAt - left.draft.updatedAt)
}

export async function saveDraft(location: Location, draft: LocalDraft) {
  let saved = location
  // The comparison and write run in one transaction, including across tabs.
  await withStore('readwrite', store => {
    const read = store.get(location.key)
    read.onsuccess = () => {
      const revision = crypto.randomUUID()
      const key = revisionOf(read.result) === location.revision ? location.key : 'recovery-' + revision
      saved = { key, revision }
      store.put({ ...draft, revision, recoveryKey: key === activeKey ? undefined : key }, key)
    }
    return read
  })
  return saved
}

export async function clearDraft(location: Location) {
  let cleared = false
  await withStore('readwrite', store => {
    const read = store.get(location.key)
    read.onsuccess = () => {
      if (revisionOf(read.result) === location.revision) {
        store.delete(location.key)
        cleared = true
      }
    }
    return read
  })
  return cleared
}
export const clearAllDrafts = () => withStore('readwrite', store => store.clear())

export function decodeCursor(cursor: string | null) {
  if (!cursor) return null
  const match = /^(\d{1,16})\.([a-f0-9-]{36})$/.exec(cursor)
  if (!match || !Number.isSafeInteger(Number(match[1]))) throw new Error('Invalid cursor')
  return { time: Number(match[1]), id: match[2] }
}

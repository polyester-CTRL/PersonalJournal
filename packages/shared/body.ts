export async function readBody(request: Request, maxBytes: number): Promise<ArrayBuffer | null> {
  if (Number(request.headers.get('content-length')) > maxBytes) return null
  const reader = request.body?.getReader()
  const buffer = new Uint8Array(maxBytes)
  let size = 0
  if (reader) {
    try {
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        if (value.byteLength > maxBytes - size) {
          await reader.cancel()
          return null
        }
        buffer.set(value, size)
        size += value.byteLength
      }
    } finally {
      reader.releaseLock()
    }
  }
  return buffer.buffer.slice(0, size)
}

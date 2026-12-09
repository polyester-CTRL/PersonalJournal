export const noteLimit = 500
export const bodyByteLimit = 65536
export const codePoints = (value: string) => Array.from(value).length
export const bodyTooLarge = (value: string) => new TextEncoder().encode(value).length > bodyByteLimit

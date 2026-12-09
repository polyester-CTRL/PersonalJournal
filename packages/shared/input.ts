import { z } from 'zod'
import { bodyTooLarge, codePoints, noteLimit } from './post-limits'

const text = (max: number, message: string) => z.string().trim().refine(value => codePoints(value) <= max, message)
export const postInput = z.object({
  type: z.enum(['note', 'article']),
  status: z.enum(['draft', 'published']).default('draft'),
  title: text(120, 'タイトルは120文字以内で入力してください').optional(),
  body: z.string().refine(value => !bodyTooLarge(value), '本文は64 KiB以内で入力してください'),
  summary: text(250, '概要は250文字以内で入力してください').optional(),
  slug: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'URLスラッグには半角小文字、数字、区切りのハイフンを使用してください')
    .max(100, 'URLスラッグは100文字以内で入力してください').optional(),
  federate: z.boolean().default(false),
  tags: z.array(text(50, '各タグは50文字以内で入力してください').refine(Boolean, '空のタグは使用できません'))
    .max(10, 'タグは10個以内で入力してください').default([]),
  expectedVersion: z.number().int().positive().optional(),
}).strict().superRefine((value, ctx) => {
  if (value.type === 'note' && codePoints(value.body) > noteLimit) {
    ctx.addIssue({ code: 'custom', path: ['body'], message: `ポストは${noteLimit}文字以内で入力してください` })
  }
  if (value.status === 'published' && !value.body.trim()) {
    ctx.addIssue({ code: 'custom', path: ['body'], message: '本文を入力してください' })
  }
  if (value.status === 'published' && value.type === 'article' && !value.title) {
    ctx.addIssue({ code: 'custom', path: ['title'], message: 'タイトルを入力してください' })
  }
})
export const versionInput = z.object({ expectedVersion: z.number().int().positive() }).strict()
export type PostInput = z.infer<typeof postInput>

export function decodeCursor(cursor: string | null) {
  if (!cursor) return null
  const match = /^(\d{1,16})\.([a-f0-9-]{36})$/.exec(cursor)
  if (!match || !Number.isSafeInteger(Number(match[1]))) throw new Error('Invalid cursor')
  return { time: Number(match[1]), id: match[2] }
}

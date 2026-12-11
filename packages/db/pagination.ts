export const pageSize = 20

export function listPage<T extends { id: string }>(rows: T[], time: (row: T) => number | null) {
  const last = rows[pageSize - 1]
  return { items: rows.slice(0, pageSize), cursor: rows.length > pageSize && last ? time(last) + '.' + last.id : null }
}

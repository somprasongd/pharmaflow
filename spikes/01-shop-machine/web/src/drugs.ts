import { db, getKV } from './db'

export type Drug = [code: string, name: string, generic: string, strength: string, unit: string]
type List = { ver: string; rows: Drug[] }
let rows: Drug[] = [], hay: string[] = [], have = ''
const norm = (s: string) => s.normalize('NFC').toLowerCase()
function use({ ver, rows: r }: List) { have = ver; rows = r; hay = r.map((d) => norm(d.join('\n'))) }

/** The whole list is one record: 17,000 separate records take seconds to write, one takes a moment. */
export async function loadDrugs() {
  const t = performance.now()
  const d = await getKV<List>('drugs')
  if (d) use(d)
  return { n: rows.length, ms: Math.round(performance.now() - t) }
}
let asking = false
/** ver comes with every sync, so a counter that was away gets the new list as soon as it is back. */
export async function updateDrugs(ver: string) {
  if (asking || !ver || ver === have) return rows.length
  asking = true
  try { await download() } finally { asking = false }
  return rows.length
}
async function download() {
  const r = await fetch('/api/drugs?have=' + have, { signal: AbortSignal.timeout(60_000) })
  if (r.status === 204) return
  if (!r.ok) throw new Error('HTTP ' + r.status)
  const d = await r.json()
  await db.kv.put({ k: 'drugs', v: d })
  use(d)
}
/** Every word must appear somewhere; names that start with the first word come first. */
export function search(q: string, max = 30): Drug[] {
  const w = norm(q).split(/\s+/).filter(Boolean)
  if (!w.length) return []
  const first: Drug[] = [], rest: Drug[] = []
  for (let i = 0; i < hay.length && first.length < max; i++) {
    const h = hay[i]
    if (!w.every((x) => h.includes(x))) continue
    const n = norm(rows[i][1])
    if (n.startsWith(w[0])) first.push(rows[i])
    else if (rest.length < max) rest.push(rows[i])
  }
  return [...first, ...rest].slice(0, max)
}

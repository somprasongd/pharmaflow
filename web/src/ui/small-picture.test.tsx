// @vitest-environment happy-dom
import { useQueryClient, type QueryClient } from '@tanstack/react-query'
import { act, useEffect, useState, type ReactNode } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Round } from './round'
import { SmallPicture } from './small-picture'
import { mount, pass } from './testing'

// No picture is real. The clock stands still until a test lets it go on.
type Asked = { id: number; signal: AbortSignal; answer: (picture?: string) => void; refuse: (code?: string) => void }
let asked: Asked[]
let watched: Map<Element, (isSeen: boolean) => void>
let client: QueryClient

beforeEach(() => {
  asked = []
  watched = new Map()
  vi.stubGlobal('IntersectionObserver', class {
    seen: (entries: { isIntersecting: boolean }[]) => void
    place?: Element
    constructor(seen: (entries: { isIntersecting: boolean }[]) => void) { this.seen = seen }
    observe(place: Element) { this.place = place; watched.set(place, (isIntersecting) => this.seen([{ isIntersecting }])) }
    disconnect() { if (this.place) watched.delete(this.place) }
  })
  vi.stubGlobal('createImageBitmap', async (blob: Blob) => {
    if (blob.size === 0) throw new Error('not a picture')
    return { width: 40, height: 30, close: () => {} }
  })
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => ({ fillRect: () => {}, drawImage: () => {} }) as unknown as GPUCanvasContext)
})
afterEach(() => { vi.useRealTimers() })

const source = (id: number) => ({
  queryKey: ['picture', id],
  queryFn: ({ signal }: { signal: AbortSignal }) => new Promise<Blob>((done, fail) => {
    signal.addEventListener('abort', () => fail(signal.reason as Error))
    asked.push({ id, signal, answer: (picture = 'made up') => done(new Blob([picture])), refuse: (code) => fail(new Error('made up', { cause: { code } })) })
  }),
})
function Keep() {
  const mine = useQueryClient()
  useEffect(() => { client = mine }, [mine])
  return null
}
const list = (ids: (number | undefined)[], person = 1) => <Round key={person}><Keep />{ids.map((id, index) => <SmallPicture key={index} source={id ? source(id) : undefined} />)}</Round>
const ids = () => asked.map(({ id }) => id)
const places = () => [...document.querySelectorAll('.size-9')]
const drawn = () => places().map((each) => !!each.querySelector('canvas'))
const see = async (isSeen: boolean, ...rows: number[]) => { await act(async () => { for (const row of rows) watched.get(places()[row] ?? document.body)?.(isSeen) }); await pass(0) }
const last = () => { const found = asked.at(-1); if (!found) throw new Error('nothing was asked'); return found }
let put: (page: ReactNode) => void
function Host() {
  const [page, setPage] = useState<ReactNode>()
  useEffect(() => { put = setPage }, [])
  return page
}
/** Returns how to show something else in the same place. */
async function show(...first: Parameters<typeof list>) {
  await mount(<Host />)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const next = (...parts: Parameters<typeof list>) => does(() => put(list(...parts)))
  await next(...first)
  return next
}
const does = async (what: () => void) => { await act(async () => what()); await pass(0) }

test('PRD-01/S70 only what is seen is loaded, two at a time, and every row has the same room', async () => {
  await show([1, undefined, 2, 3, 4, 5])
  expect([ids(), places().length, watched.size]).toEqual([[], 6, 5])
  await see(true, 0, 2, 3, 4)
  expect(ids()).toEqual([1, 2])
  // Out of sight before its turn.
  await see(false, 3)
  await does(() => asked[0]?.answer())
  expect([ids(), drawn()]).toEqual([[1, 2, 4], [true, false, false, false, false, false]])
  expect(places().every((each) => each.getAttribute('aria-hidden') === 'true' && !each.querySelector('[role]'))).toBe(true)
})

test('PRD-01/S70 what was loaded is not asked again, in the list and for who opens the picture', async () => {
  const next = await show([1])
  await see(true, 0)
  await does(() => last().answer())
  expect(client.getQueryData(['picture', 1])).toBeInstanceOf(Blob)
  await see(false, 0)
  expect(drawn()).toEqual([false])
  await see(true, 0)
  expect(drawn()).toEqual([true])
  await next([])
  await pass(3_600_000)
  await next([1])
  await see(true, 0)
  expect([drawn(), ids()]).toEqual([[true], [1]])
})

test('PRD-01/S71 busy: all wait, then one goes ahead, longer each time, until it works', async () => {
  await show([1, 2, 3])
  await see(true, 0, 1, 2)
  await does(() => { asked[0]?.refuse('files_busy'); asked[1]?.refuse('files_busy') })
  await pass(999)
  expect(ids()).toEqual([1, 2])
  await pass(1)
  expect(ids()).toEqual([1, 2, 3])
  // No answer at all is the same.
  await does(() => last().refuse())
  await pass(1_999)
  expect(ids()).toEqual([1, 2, 3])
  await pass(1)
  expect(ids()).toEqual([1, 2, 3, 1])
  await does(() => last().answer())
  expect(ids()).toEqual([1, 2, 3, 1, 2, 3])
  await does(() => { asked[4]?.answer(); asked[5]?.answer() })
  expect([drawn(), document.body.textContent]).toEqual([[true, true, true], ''])
})

test('PRD-01/S71 the database is away for a moment: the picture comes by itself', async () => {
  await show([1, 2])
  await see(true, 0)
  await does(() => last().refuse('database_unavailable'))
  await see(true, 1)
  await pass(999)
  expect(ids()).toEqual([1])
  await pass(1)
  await does(() => last().answer())
  await does(() => last().answer())
  expect([ids().toSorted(), drawn()]).toEqual([[1, 1, 2], [true, true]])
})

test('POS-01/S54 asked for while the server knows of nobody here: the pictures come by themselves after the PIN', async () => {
  await show([1, 2, 3])
  await see(true, 0, 1, 2)
  await does(() => { asked[0]?.refuse('locked'); asked[1]?.refuse('locked') })
  await pass(1_000)
  await does(() => last().refuse('locked'))
  await pass(2_000)
  await does(() => last().answer())
  await does(() => { asked.at(-1)?.answer(); asked.at(-2)?.answer() })
  expect(drawn()).toEqual([true, true, true])
})

test('PRD-01/S71 one that the storage cannot open waits alone, longer each time, and holds nobody up', async () => {
  await show([1, 2, 3])
  await see(true, 0)
  for (const ms of [1_000, 2_000, 5_000, 10_000]) {
    await does(() => last().refuse('files_unavailable'))
    await pass(ms - 1)
    const before = asked.length
    await pass(1)
    expect(asked.length).toBe(before + 1)
  }
  await does(() => last().refuse('files_unavailable'))
  await see(true, 1, 2)
  expect(ids().slice(5)).toEqual([2, 3])
  await does(() => { asked[5]?.answer(); asked[6]?.answer() })
  expect(drawn()).toEqual([false, true, true])
  await pass(30_000)
  await does(() => last().answer())
  expect(drawn()).toEqual([true, true, true])
  // Whoever does not look any more does not wait either.
  await see(false, 0, 1, 2)
  await pass(60_000)
  expect(asked.length).toBe(8)
})

test('PRD-01/S71 what is not there or is broken stays empty, holds nobody up and is not asked again', async () => {
  await show([1, 2, 3])
  await see(true, 0, 1, 2)
  await does(() => { asked[0]?.refuse('not_found'); asked[1]?.answer('') })
  await does(() => asked[2]?.answer())
  await pass(60_000)
  expect([ids(), drawn(), document.body.textContent]).toEqual([[1, 2, 3], [false, false, true], ''])
})

test('PRD-01/S72 the next person begins without the pictures of the one before, and nothing that waited is asked for', async () => {
  const next = await show([1, 2, 3, 4])
  await see(true, 0, 1, 2, 3)
  await does(() => asked[0]?.answer())
  const before = client
  expect([ids(), before.getQueryCache().getAll().length > 0]).toEqual([[1, 2, 3], true])
  await next([1], 2)
  await pass(60_000)
  expect([before.getQueryCache().getAll(), asked.slice(1).map(({ signal }) => signal.aborted), ids()]).toEqual([[], [true, true], [1, 2, 3]])
  await see(true, 0)
  expect([ids(), drawn()]).toEqual([[1, 2, 3, 1], [false]])
})

test('OFF-01/S413 of what nobody looks at only so much is held, the first ones go, and who scrolls back gets them again', async () => {
  const next = await show([1, 2, 3, 4])
  // 24 MB is the end.
  const large = async (row: number) => { await see(true, row); await does(() => last().answer('x'.repeat(10 * 1024 * 1024))) }
  for (const row of [0, 1, 2]) await large(row)
  expect([ids(), drawn()]).toEqual([[1, 2, 3], [true, true, true, false]]) // somebody looks at all of them
  await see(false, 0, 1, 2)
  await large(3)
  expect([1, 2, 3, 4].map((id) => !!client.getQueryData(['picture', id]))).toEqual([false, true, true, true])
  await see(true, 1, 2)
  expect([ids(), drawn()]).toEqual([[1, 2, 3, 4], [false, true, true, true]])
  await see(true, 0)
  expect(ids()).toEqual([1, 2, 3, 4, 1])
  await next([])
})

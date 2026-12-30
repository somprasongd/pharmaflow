import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useRef, useState } from 'react'
import { problemOf } from './answers'
import { Picture } from './stored-file'

/** The server opens 8 pictures of products at once for all devices together (internal/platform/files). */
const atOnce = 2
/** How long to wait after each time in a row that it did not work. The last one again and again. */
const pauses = [1_000, 2_000, 5_000, 10_000, 30_000]
const pauseAfter = (failed: number) => pauses[Math.min(failed, pauses.length) - 1]
/** Of the server and not of one picture, as no answer at all: every other one would get the same. locked: this device let somebody in by itself, and
 *  the server knows of nobody until the next PIN (gate.tsx). Then they come. */
const forAll = ['files_busy', 'database_unavailable', 'locked']

const sleep = (ms: number | undefined, signal: AbortSignal) => new Promise<void>((go, stop) => {
  signal.throwIfAborted()
  const leave = () => { clearTimeout(timer); stop(signal.reason) }
  const timer = setTimeout(() => { signal.removeEventListener('abort', leave); go() }, ms)
  signal.addEventListener('abort', leave)
})

type Load = (signal: AbortSignal) => Promise<Blob>

/** Pictures come one after the other, and all of them wait when the server is busy. Whoever does not look any more leaves the line. */
function newLine() {
  const waiting: (() => void)[] = []
  let loading = 0
  let failed = 0
  let isPaused = false

  function next() {
    if (isPaused) return
    // After a failure one goes ahead to see.
    while (loading < (failed ? 1 : atOnce) && waiting.length) {
      loading++
      waiting.shift()?.()
    }
  }
  const turn = (signal: AbortSignal) => new Promise<void>((go, stop) => {
    signal.throwIfAborted()
    const leave = () => { waiting.splice(waiting.indexOf(start), 1); stop(signal.reason) }
    const start = () => { signal.removeEventListener('abort', leave); go() }
    signal.addEventListener('abort', leave)
    waiting.push(start)
    next()
  })
  function pause() {
    if (isPaused) return
    isPaused = true
    failed++
    setTimeout(() => { isPaused = false; next() }, pauseAfter(failed))
  }

  return async (load: Load, signal: AbortSignal) => {
    for (let unread = 0; ;) {
      // Outside of the line, so the others go on.
      if (unread) await sleep(pauseAfter(unread), signal)
      await turn(signal)
      try {
        signal.throwIfAborted() // since its turn came
        const picture = await load(signal)
        failed = 0
        return picture
      } catch (error) {
        const { code } = problemOf(error as Error)
        if (signal.aborted) throw error
        if (!code || forAll.includes(code)) pause()
        // The storage could not open it. That can be this file alone, and the server was not busy.
        else if (code === 'files_unavailable') { unread++; failed = 0 }
        // It would come again, such as that there is no such picture.
        else throw error
      } finally {
        loading--
        next()
      }
    }
  }
}

/** One for each person who unlocks the screen, as what was loaded: Round. */
const lines = new WeakMap<QueryClient, ReturnType<typeof newLine>>()
function lineOf(client: QueryClient) {
  const line = lines.get(client) ?? newLine()
  lines.set(client, line)
  return line
}

/** For what is held of the pictures that nobody looks at now, so that whoever scrolls back sees them at once. That is some 1,000 of the usual size. */
const mostHeld = 24 * 1024 * 1024
/** Lets go of those that came first, until the others are not too much. */
function letGo(client: QueryClient) {
  let held = 0
  const idle = client.getQueryCache().findAll({ queryKey: ['small'], type: 'inactive' }).toSorted((a, b) => b.state.dataUpdatedAt - a.state.dataUpdatedAt)
  for (const { queryKey, state } of idle) {
    held += (state.data as Blob | undefined)?.size ?? 0
    if (held <= mostHeld) continue
    client.removeQueries({ queryKey, exact: true })
    client.removeQueries({ queryKey: queryKey.slice(1), exact: true, type: 'inactive' })
  }
}

/** Where a picture is, as storedFile says it. kept: what this device has of it, asked first and without a turn, as the others may wait for a server that is away. Null: nothing. */
export type Source = { queryKey: readonly unknown[]; queryFn: (asked: { signal: AbortSignal }) => Promise<Blob>; kept?: () => Promise<Blob | null> }
/** With what a press shows it larger. Only once it is there. */
type Open = { label: string; onOpen: (picture: Blob) => void }

/**
 * For a row that has the name next to it, so it only decorates. Always takes the same room, also without a picture or before it came.
 * Loads only what somebody can see, and tries again by itself without a word.
 */
export function SmallPicture({ source, open, className = '' }: { source?: Source | undefined; open?: Open; className?: string }) {
  const place = useRef<HTMLSpanElement>(null)
  const [isNear, setIsNear] = useState(false)
  const hasSource = !!source
  useEffect(() => {
    if (!place.current || !hasSource) return undefined
    // A little before it is seen. The page scrolls inside of main, which rootMargin does not count.
    const watcher = new IntersectionObserver((seen) => setIsNear(!!seen.at(-1)?.isIntersecting), { scrollMargin: '200px' } as IntersectionObserverInit)
    watcher.observe(place.current)
    return () => watcher.disconnect()
  }, [hasSource])
  return <span ref={place} aria-hidden={!open} className={`relative block size-9 shrink-0 ${className}`}>{source && isNear && <Loaded key={source.queryKey.join(' ')} source={source} open={open} />}</span>
}

/** Those that this device had. The server may have a good one in place of one that does not open. */
const fromDevice = new WeakSet<Blob>()
async function ofDevice(kept: Source['kept']) {
  const picture = await kept?.()
  if (picture) fromDevice.add(picture)
  return picture
}

function Loaded({ source: { queryKey: its, queryFn, kept }, open }: { source: Source; open?: Open | undefined }) {
  const client = useQueryClient()
  // The same one each time, or the picture is drawn again. Another one has another Loaded.
  const [queryKey] = useState(its)
  const [isShown, setShown] = useState(false)
  /** What this device has of it cannot be opened. */
  const isBad = useRef(false)
  const { data, refetch } = useQuery({
    // Not the key of the file itself: whoever opens it waits for one answer, and not for as long as it takes.
    queryKey: ['small', ...queryKey],
    queryFn: async ({ signal }) => {
      const picture = client.getQueryData<Blob>(queryKey) ?? (isBad.current ? null : await ofDevice(kept)) ?? await lineOf(client)((stop) => queryFn({ signal: stop }), signal)
      client.setQueryData(queryKey, picture)
      letGo(client)
      return picture
    },
    retry: false,
    networkMode: 'always',
    staleTime: Infinity, // another picture has another number
    gcTime: Infinity, // until Round is over, or letGo
  })
  const tell = useCallback((is: boolean) => {
    setShown(is)
    if (is || !data || !fromDevice.has(data) || isBad.current) return
    isBad.current = true
    client.removeQueries({ queryKey, exact: true })
    void refetch()
  }, [client, data, queryKey, refetch])
  return data && (
    <>
      {/* One that did not open stays so. Not by the time: the one of the server can come in the same millisecond. */}
      <Picture key={fromDevice.has(data) ? 'device' : 'server'} blob={data} height={108} onShown={tell} className="size-full object-contain" />
      {/* Larger than the picture, for a finger, and never over what is under it. */}
      {isShown && open && <button type="button" aria-label={open.label} className="absolute -inset-1 rounded-sm" onClick={() => open.onOpen(data)} />}
    </>
  )
}

import { useQuery } from '@tanstack/react-query'
import { useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react'
import { inTime } from '@/ui/answers'
import { Button } from '@/ui/button'
import { TextField } from '@/ui/form-fields'
import { Notice } from '@/ui/notice'
import { usePaused } from '@/ui/use-paused'

type SearchPickProps<Item> = {
  label: string
  /** What the answers are kept under. */
  name: unknown
  ask: (q: string, signal: AbortSignal) => Promise<Item[]>
  keyOf: (item: Item) => number
  textOf: (item: Item) => string
  onPick: (item: Item) => void
  /** True when it took what was typed, such as a barcode. */
  onEnter?: (typed: string) => boolean
  /** Under the list. */
  renderAfter?: (typed: string, isNone: boolean) => ReactNode
  place?: RefObject<HTMLDivElement | null>
  /** Somebody just asked for it. */
  isFirst?: boolean
}

/** A field to search in, and what was found as buttons below it. Enter picks nothing: the list may be of another word. */
export function SearchPick<Item>({ label, name, ask, keyOf, textOf, onPick, onEnter, renderAfter, place, isFirst }: SearchPickProps<Item>) {
  const [typed, setTyped] = useState('')
  const q = usePaused(typed)
  const { data, error, isFetching, refetch } = useQuery({
    queryKey: ['search', name, q],
    queryFn: ({ signal }) => ask(q, AbortSignal.any([signal, inTime()])),
    enabled: q !== '',
    retry: false,
    networkMode: 'always',
    refetchOnWindowFocus: false,
    gcTime: 0,
  })
  const isCurrent = q !== '' && q === typed.trim()
  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key !== 'Enter') return
    event.preventDefault()
    // Empty at once, so that the next scan does not follow this one.
    if (onEnter?.(typed.trim())) setTyped('')
  }
  return (
    <div ref={place} className="flex flex-col gap-2">
      <TextField label={label} type="search" autoFocus={isFirst} autoComplete="off" maxLength={100} value={typed} onChange={setTyped} onKeyDown={onKeyDown} />
      <p role="status" className="text-sm text-muted-foreground empty:absolute">{typed.trim() && (!isCurrent || isFetching) ? 'กำลังค้นหา…' : isCurrent && data && (data.length > 0 ? `พบ ${data.length} รายการ` : 'ไม่พบ')}</p>
      {isCurrent && error && <Notice kind="unknown" title={error.message} actions={<Button variant="outline" size="sm" busy={isFetching} onClick={() => void refetch()}>ลองใหม่</Button>}>จึงไม่ทราบว่ามีหรือไม่</Notice>}
      {isCurrent && !!data?.length && (
        <ul aria-label={`ผลของ ${label}`} className="flex max-h-80 flex-col overflow-y-auto rounded-md border border-border bg-card">
          {data.map((item) => <li key={keyOf(item)}><Button variant="ghost" className="h-auto min-h-control w-full justify-start py-2 text-left whitespace-normal wrap-anywhere" onClick={() => { setTyped(''); onPick(item) }}>{textOf(item)}</Button></li>)}
        </ul>
      )}
      {isCurrent && data && renderAfter?.(q, data.length === 0)}
    </div>
  )
}

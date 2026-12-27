import { useQuery } from '@tanstack/react-query'
import { useRef, type ReactNode, type RefObject } from 'react'
import { inTime } from '@/ui/answers'
import { Button } from '@/ui/button'
import { TextField } from '@/ui/form-fields'
import { Notice } from '@/ui/notice'
import { useScanField } from '@/ui/scan'
import { useFocusKept } from '@/ui/use-focus-kept'

/** lacks: which part could not be searched. The other part is there all the same. */
export type Found<Item> = { items: Item[]; lacks?: string }
type SearchPickProps<Item> = {
  label: string
  /** What the answers are kept under. */
  name: unknown
  ask: (q: string, signal: AbortSignal) => Promise<Found<Item>>
  keyOf: (item: Item) => number
  textOf: (item: Item) => string
  onPick: (item: Item) => void
  /** For a field to scan in. True when it took what was typed, such as a barcode. */
  onEnter?: (typed: string) => boolean
  /** Under the list, when all of it was searched. isCut: there are more than it shows. isCode: scanned or a number, so no name. */
  renderAfter?: (typed: string, is: { isNone: boolean; isCut: boolean; isCode: boolean }) => ReactNode
  place?: RefObject<HTMLDivElement | null>
  /** Somebody just asked for it. */
  isFirst?: boolean
}

/** No list is longer: a few more letters find it sooner. */
export const most = 20

/** A field to search in, and what was found as buttons below it. Enter picks nothing: the list may be of another word. */
export function SearchPick<Item>({ label, name, ask, keyOf, textOf, onPick, onEnter, renderAfter, place, isFirst }: SearchPickProps<Item>) {
  const { q, typed, setTyped, onKeyDown, isCode } = useScanField({ onEnter, isWords: !onEnter })
  const { data, error, isFetching, refetch } = useQuery({
    queryKey: ['search', name, q],
    queryFn: ({ signal }) => ask(q, AbortSignal.any([signal, inTime()])),
    enabled: q !== '',
    retry: false,
    networkMode: 'always',
    refetchOnWindowFocus: false,
    gcTime: 0,
  })
  const own = useRef<HTMLDivElement>(null)
  const box = place ?? own
  const keepFocus = useFocusKept({ get current() { return box.current?.querySelector('input') ?? null } })
  const isCurrent = q !== '' && q === typed.trim()
  const { items = [], lacks } = data ?? {}
  const count = items.length > most ? `แสดง ${most} รายการแรก ยังมีอีก พิมพ์เพิ่มเพื่อค้นให้แคบลง` : items.length > 0 ? `พบ ${items.length} รายการ` : !lacks && 'ไม่พบ'
  return (
    <div ref={box} className="flex flex-col gap-2">
      <TextField label={label} type="search" autoFocus={isFirst} autoComplete="off" maxLength={100} value={typed} onChange={setTyped} onKeyDown={onKeyDown} />
      <p role="status" className="text-sm text-muted-foreground empty:absolute">{typed.trim() && (!isCurrent || isFetching) ? 'กำลังค้นหา…' : isCurrent && data && count}</p>
      {isCurrent && (error ?? lacks) && <Notice kind="unknown" title={error?.message ?? lacks ?? ''} actions={<Button variant="outline" size="sm" busy={isFetching} onClick={() => { keepFocus(); void refetch() }}>ลองใหม่</Button>}>{error ? 'จึงไม่ทราบว่ามีหรือไม่' : 'ที่เห็นยังไม่ครบ อย่าเพิ่งเพิ่มเป็นสินค้าใหม่'}</Notice>}
      {isCurrent && items.length > 0 && (
        <ul aria-label={`ผลของ ${label}`} className="flex max-h-80 flex-col overflow-y-auto rounded-md border border-border bg-card">
          {items.slice(0, most).map((item) => <li key={keyOf(item)}><Button variant="ghost" className="h-auto! min-h-control w-full justify-start py-2 text-left whitespace-normal! wrap-anywhere" onClick={() => { setTyped(''); onPick(item) }}>{textOf(item)}</Button></li>)}
        </ul>
      )}
      {/* It goes when the same is searched again and a part does not come. The focus may have come back to it since. */}
      <div className="contents" onFocus={keepFocus}>{isCurrent && data && !lacks && renderAfter?.(q, { isNone: items.length === 0, isCut: items.length > most, isCode })}</div>
    </div>
  )
}

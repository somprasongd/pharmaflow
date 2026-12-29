import { useQueries, useQuery } from '@tanstack/react-query'
import { useRef, useState } from 'react'
import type { ProductBalance, ProductToSell } from '@/api/api.gen.schemas'
import { getListProductBalancesQueryKey, listProductBalances } from '@/api/stock'
import { inTime, loaded } from '@/ui/answers'
import { Button } from '@/ui/button'
import { Notice, StatusBadge } from '@/ui/notice'
import { Part } from '@/ui/part'
import { useFocusKept } from '@/ui/use-focus-kept'

/** ids: a page of the list of products, so that all of them are asked for at once. The server takes no more. gcTime: shown again, there is nothing of before. */
const asked = (ids: number[]) => ({
  queryKey: getListProductBalancesQueryKey({ ids: ids.join(',') }),
  queryFn: ({ signal }: { signal: AbortSignal }) => loaded(listProductBalances({ ids: ids.join(',') }, { signal: AbortSignal.any([signal, inTime()]) })),
  retry: false, networkMode: 'always', refetchOnWindowFocus: false, gcTime: 0,
} as const)

/** What can be sold first, and then every other part that there is. Never as one number. */
export function balanceWords({ wasReceived, canTake, expired, quarantined, toDestroy, backordered }: ProductBalance, unit: string) {
  const much = (qty: number) => `${qty.toLocaleString('en-US')} ${unit}`
  return [
    !wasReceived ? 'ยังไม่เคยรับเข้า' : canTake > 0 ? `มี ${much(canTake)}` : 'ไม่เหลือที่ขายได้',
    ...([['กัก', quarantined], ['รอทำลาย', toDestroy], ['หมดอายุแล้ว ยังไม่ได้กัก', expired], ['ขายไปแล้ว ค้างรับเข้า', backordered]] as const).filter(([, qty]) => qty > 0).map(([name, qty]) => `${name} ${much(qty)}`),
  ]
}

type OfProduct = { product: Pick<ProductToSell, 'id' | 'baseUnit'>; /** The page of the list that it is on. */ among: number[] }

function useBalance({ product: { id, baseUnit }, among }: OfProduct) {
  const { data, error, isFetching, refetch } = useQuery(asked(among))
  const its = data?.balances.find(({ productId }) => productId === id)
  // After an error what was loaded before may be old.
  return { words: its && balanceWords(its, baseUnit), isUnknown: !!error || (!!data && !its), isFetching, refetch }
}

/** In a row of the list of products (test/scenarios/STK-05.md, from S39 on). */
export function BalanceInRow(of: OfProduct) {
  const { words, isUnknown } = useBalance(of)
  if (isUnknown) return <StatusBadge kind="unknown">ยอดยังไม่ทราบ</StatusBadge>
  return words ? words.map((each) => <span key={each} className="block tabular-nums">{each}</span>) : <span className="text-muted-foreground">กำลังโหลด…</span>
}

/** It is always there, so that the focus can go to it. */
const saidLook = 'self-start rounded-sm tabular-nums empty:absolute'

/** Once for the whole list, however many of its pages have no answer. */
export function BalancesProblem({ pages }: { pages: number[][] }) {
  const all = useQueries({ queries: pages.map(asked) })
  const failed = all.filter(({ error }) => error)
  const [hasPressed, setHasPressed] = useState(false)
  const said = useRef<HTMLParagraphElement>(null)
  const keepFocus = useFocusKept(said) // the button goes while they load
  const again = () => { keepFocus(); setHasPressed(true); for (const { refetch } of failed) void refetch() }
  return (
    <>
      <p ref={said} role="status" tabIndex={-1} className={saidLook}>{hasPressed && (all.some(({ isFetching }) => isFetching) ? 'กำลังโหลดยอด…' : failed.length === 0 && 'โหลดยอดแล้ว')}</p>
      {failed.length > 0 && <Notice kind="unknown" title="ยอดคงเหลือยังไม่ทราบ" actions={<Button variant="outline" busy={failed.some(({ isFetching }) => isFetching)} onClick={again}>โหลดยอดใหม่</Button>}>โหลดยอดไม่ได้ รายการสินค้ายังใช้ได้</Notice>}
    </>
  )
}

/** In the details of a product. onLots: to every lot of it, for who may open that page. */
export function BalanceInDetails({ onLots, ...of }: OfProduct & { onLots?: () => void }) {
  const { words, isUnknown, isFetching, refetch } = useBalance(of)
  const said = useRef<HTMLParagraphElement>(null)
  const keepFocus = useFocusKept(said)
  return (
    <Part title="คงเหลือในสาขานี้">
      <p ref={said} role="status" tabIndex={-1} className={saidLook}>{!isUnknown && (words ? words.join(' · ') : 'กำลังโหลดยอด…')}</p>
      {isUnknown && <Notice kind="unknown" title="ยอดยังไม่ทราบ" actions={<Button variant="outline" size="sm" busy={isFetching} onClick={() => { keepFocus(); void refetch() }}>โหลดยอดใหม่</Button>}>โหลดยอดไม่ได้</Notice>}
      {onLots && <div><Button variant="outline" size="sm" onClick={onLots}>ดูทุก Lot ของสินค้านี้</Button></div>}
    </Part>
  )
}

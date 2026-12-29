import { useQueries, useQuery } from '@tanstack/react-query'
import type { ProductBalance, ProductToSell } from '@/api/api.gen.schemas'
import { getListProductBalancesQueryKey, listProductBalances } from '@/api/stock'
import { inTime, loaded } from '@/ui/answers'
import { Button } from '@/ui/button'
import { Notice, StatusBadge } from '@/ui/notice'
import { Part } from '@/ui/part'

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

/** Once for the whole list, however many of its pages have no answer. */
export function BalancesProblem({ pages }: { pages: number[][] }) {
  const failed = useQueries({ queries: pages.map(asked) }).filter(({ error }) => error)
  if (failed.length === 0) return null
  return <Notice kind="unknown" title="ยอดคงเหลือยังไม่ทราบ" actions={<Button variant="outline" busy={failed.some(({ isFetching }) => isFetching)} onClick={() => failed.forEach(({ refetch }) => void refetch())}>โหลดยอดใหม่</Button>}>โหลดยอดไม่ได้ รายการสินค้ายังใช้ได้</Notice>
}

/** In the details of a product. onLots: to every lot of it, for who may open that page. */
export function BalanceInDetails({ onLots, ...of }: OfProduct & { onLots?: () => void }) {
  const { words, isUnknown, isFetching, refetch } = useBalance(of)
  return (
    <Part title="คงเหลือในสาขานี้">
      {isUnknown ? <Notice kind="unknown" title="ยอดยังไม่ทราบ" actions={<Button variant="outline" size="sm" busy={isFetching} onClick={() => void refetch()}>โหลดยอดใหม่</Button>}>โหลดยอดไม่ได้</Notice>
        : <p role="status" className="tabular-nums">{words ? words.join(' · ') : 'กำลังโหลดยอด…'}</p>}
      {onLots && <div><Button variant="outline" size="sm" onClick={onLots}>ดูทุก Lot ของสินค้านี้</Button></div>}
    </Part>
  )
}

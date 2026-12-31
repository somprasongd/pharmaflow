import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query'
import { useRef, useState } from 'react'
import type { ProductLot, ProductToSell } from '@/api/api.gen.schemas'
import { listProductsToReceive } from '@/api/catalog'
import { getListEmptyLotsQueryKey, getListLotsQueryKey, listEmptyLots, listLots } from '@/api/stock'
import { inTime, loaded } from '@/ui/answers'
import { Button } from '@/ui/button'
import { formatDate, formatDateTime } from '@/ui/dates'
import { Empty } from '@/ui/empty'
import { Notice, StatusBadge } from '@/ui/notice'
import { productName, UNKNOWN } from '@/ui/unknown'
import { useFocusKept } from '@/ui/use-focus-kept'
import { Moves } from './lot-moves'
import { quantities } from './lot-words'
import { MoveLot } from './move-lot'

type Named = Pick<ProductToSell, 'tradeName' | 'strengthText' | 'baseUnit'>
/** Whoever picks a product puts it here, as not everybody may ask for its name by its number. */
export const nameKey = (id: number) => ['product of lots', id]
const asked = { retry: false, networkMode: 'always', refetchOnWindowFocus: false } as const

async function nameOf(id: number, signal: AbortSignal): Promise<Named | null> {
  const { products: [one] } = await loaded(listProductsToReceive({ ids: `${id}` }, { signal }))
  return one ? { ...one, baseUnit: one.units[0]?.baseUnit ?? 'หน่วยฐาน' } : null
}

type ProductLotsProps = { id: number; /** Receives goods, so may ask for the name. */ mayAsk: boolean; /** Who is here, when they may adjust the stock. */ holder?: number; onBill?: (id: number) => void; onBack: () => void; /** Back to the product, for who came from there. */ onProduct?: () => void }

/** Every lot of a product with something left in this shop, however long it may still be used (test/scenarios/STK-05.md, from S29 on). */
export function ProductLots({ id, mayAsk, holder, onBill, onBack, onProduct }: ProductLotsProps) {
  const said = useRef<HTMLParagraphElement>(null)
  const keepFocus = useFocusKept(said)
  const [open, setOpen] = useState<ProductLot>()
  const [saved, setSaved] = useState<string>()
  const [withEmpty, setWithEmpty] = useState(false)
  const client = useQueryClient()
  const named = useQuery({ queryKey: nameKey(id), queryFn: ({ signal }) => nameOf(id, AbortSignal.any([signal, inTime()])), enabled: mayAsk, staleTime: Infinity, gcTime: Infinity, ...asked })
  const { data, error, isFetching, refetch } = useQuery({ queryKey: getListLotsQueryKey(id), queryFn: ({ signal }) => loaded(listLots(id, { signal: AbortSignal.any([signal, inTime()]) })), ...asked })
  const product: Named = named.data ?? { tradeName: `สินค้าเลข ${id}`, strengthText: null, baseUnit: 'หน่วยฐาน' }
  const lots = data?.lots
  const now = open && lots?.find((lot) => lot.id === open.id)
  // What was known last stays when it leaves the list, and not what there was when the dialog opened.
  if (now && now !== open) setOpen(now)
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="min-w-0 text-xl font-semibold wrap-anywhere">{named.data ? productName(product) : product.tradeName}</h2>
        <div className="flex flex-wrap gap-2">
          {onProduct && <Button onClick={onProduct}>กลับไปที่สินค้า</Button>}
          <Button variant="outline" onClick={onBack}>ดูตามวันหมดอายุ</Button>
        </div>
      </div>
      <p className="text-md text-muted-foreground">{!withEmpty && 'แสดงเฉพาะ '}Lot ที่ยังมีของในสาขานี้ รวมที่กักและรอทำลาย{withEmpty && ' อยู่ก่อน Lot ที่หมดแล้ว'} · โปรแกรมไม่จ่าย Lot ที่หมดอายุแล้ว</p>
      {!named.data && !named.isFetching && <Notice kind="unknown" title="โหลดชื่อสินค้านี้ไม่ได้">ค้นสินค้าอีกครั้งที่ช่องด้านบน จึงจะเห็นชื่อและหน่วย</Notice>}
      <p role="status" className="font-semibold wrap-anywhere empty:absolute">{saved}</p>
      <p ref={said} role="status" tabIndex={-1} className="self-start rounded-sm text-sm text-muted-foreground empty:absolute">{lots ? `${lots.length} Lot` : !error && 'กำลังโหลด…'}</p>
      {lots?.length === 0 && !error && <Empty>ไม่มี Lot ที่ยังมีของในสาขานี้</Empty>}
      {!!lots?.length && <ul className="flex flex-col gap-3">{lots.map((lot) => <LotCard key={lot.id} lot={lot} product={product} mayMove={holder !== undefined} onBill={onBill} onHold={() => { keepFocus(); setSaved(undefined); setOpen(lot) }} />)}</ul>}
      {error && <Notice kind="warn" title={error.message} actions={<Button variant="outline" busy={isFetching} onClick={() => { keepFocus(); void refetch(); void client.invalidateQueries({ queryKey: getListEmptyLotsQueryKey(id) }); if (mayAsk && !named.data) void named.refetch() }}>ลองใหม่</Button>}>{lots ? 'ที่เห็นอาจไม่ใช่ล่าสุด' : 'โหลดรายการไม่ได้ จึงยังไม่รู้ว่ามี Lot ใดบ้าง'}</Notice>}
      {holder !== undefined && <div><Button variant="outline" aria-expanded={withEmpty} onClick={() => setWithEmpty(!withEmpty)}>{withEmpty ? 'ซ่อน Lot ที่หมดแล้ว' : 'รวม Lot ที่หมดแล้ว'}</Button></div>}
      {holder !== undefined && withEmpty && <EmptyLots id={id} product={product} onBill={onBill} />}
      {open && holder !== undefined && <MoveLot lot={{ ...product, ...open }} way="hold" available={open.sellable} staffId={holder} onClose={(what) => { setOpen(undefined); setSaved(what) }} />}
    </>
  )
}

/** The lots with nothing left, for who wants to know what became of one. */
function EmptyLots({ id, product, onBill }: { id: number; product: Named; onBill?: (id: number) => void }) {
  const said = useRef<HTMLParagraphElement>(null)
  const keepFocus = useFocusKept(said)
  const { data, error, isFetching, isFetchNextPageError, hasNextPage, fetchNextPage, refetch } = useInfiniteQuery({
    queryKey: [...getListEmptyLotsQueryKey(id), 'pages'],
    queryFn: ({ pageParam, signal }) => loaded(listEmptyLots(id, pageParam ? { before: pageParam } : undefined, { signal: AbortSignal.any([signal, inTime()]) })),
    initialPageParam: 0,
    getNextPageParam: (last) => last.next,
    ...asked,
  })
  const lots = data?.pages.flatMap((page) => page.lots)
  // One that was sold out after the first page came is in none of the pages.
  const isAll = data?.pages.length === 1
  return (
    <section aria-label="Lot ที่หมดแล้ว" className="flex flex-col gap-3">
      <h3 className="text-lg font-semibold">Lot ที่หมดแล้ว</h3>
      <p ref={said} role="status" tabIndex={-1} className="self-start rounded-sm text-sm text-muted-foreground empty:absolute">{lots ? `แสดง ${lots.length} Lot ${hasNextPage ? 'ยังมีอีก' : error ? 'อาจไม่ครบ' : isAll ? 'ครบแล้ว' : 'อาจขาด Lot ที่เพิ่งหมดระหว่างโหลด'}` : !error && 'กำลังโหลด…'}</p>
      {lots?.length === 0 && !error && <Empty>ไม่มี Lot ที่หมดแล้วในสาขานี้</Empty>}
      {!!lots?.length && <ul className="flex flex-col gap-3">{lots.map((lot) => <LotCard key={lot.id} lot={lot} product={product} mayMove onBill={onBill} />)}</ul>}
      {error && <Notice kind="warn" title={error.message} actions={<Button variant="outline" busy={isFetching} onClick={() => { keepFocus(); void (isFetchNextPageError ? fetchNextPage() : refetch()) }}>ลองใหม่</Button>}>{lots ? 'ที่เห็นอาจไม่ครบหรือไม่ใช่ล่าสุด' : 'โหลดรายการไม่ได้ จึงยังไม่รู้ว่ามี Lot ที่หมดแล้วหรือไม่'}</Notice>}
      {hasNextPage && !error && <div><Button variant="outline" busy={isFetching} onClick={() => { keepFocus(); void fetchNextPage() }}>ดูเพิ่ม</Button></div>}
      {lots && !hasNextPage && !error && <div><Button variant="outline" busy={isFetching} onClick={() => { keepFocus(); void refetch() }}>โหลดใหม่</Button></div>}
    </section>
  )
}

/** onHold: not there for a lot with nothing left. */
function LotCard({ lot, product, mayMove, onBill, onHold }: { lot: ProductLot; product: Named; mayMove: boolean; onBill?: (id: number) => void; onHold?: () => void }) {
  const [isOpen, setIsOpen] = useState(false)
  const { baseUnit } = product
  const its = `${product.tradeName} ${lot.lotNo ?? UNKNOWN}`
  return (
    <li className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4">
      <div className="flex flex-col gap-1 wrap-anywhere">
        <h3 className="flex flex-wrap items-center gap-2 font-semibold">Lot {lot.lotNo ?? UNKNOWN} · หมดอายุ {formatDate(lot.expiresOn)}{lot.isExpired && <StatusBadge kind="block">หมดอายุแล้ว</StatusBadge>}</h3>
        <p className="tabular-nums">{onHold ? quantities({ ...lot, baseUnit }).join(' · ') : `ไม่เหลือของแล้ว · รับเข้าเมื่อ ${formatDateTime(lot.receivedAt)}`}</p>
      </div>
      {mayMove && (
        <div className="flex flex-wrap items-center gap-2">
          {onHold && (lot.sellable > 0 ? <Button variant="outline" aria-label={`กัก ${its}`} onClick={onHold}>กัก</Button> : <span className="text-muted-foreground">ไม่เหลือให้กัก</span>)}
          <Button variant="outline" aria-expanded={isOpen} aria-label={`ประวัติการย้าย ${its}`} onClick={() => setIsOpen(!isOpen)}>ประวัติการย้าย</Button>
        </div>
      )}
      {mayMove && isOpen && <Moves lot={{ ...lot, baseUnit }} onBill={onBill} />}
    </li>
  )
}

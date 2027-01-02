import { useInfiniteQuery } from '@tanstack/react-query'
import { Lock } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { BillQueueClosed, BillQueueParty } from '@/api/api.gen.schemas'
import { getListClosedBillQueueQueryKey, listClosedBillQueue } from '@/api/sale'
import { inTime, loaded, problemOf } from '@/ui/answers'
import { Button } from '@/ui/button'
import { columnsOf, DataTable } from '@/ui/data-table'
import { formatDateTime } from '@/ui/dates'
import { Empty } from '@/ui/empty'
import { SelectField } from '@/ui/form-fields'
import { Notice, StatusBadge } from '@/ui/notice'
import { called, count } from '@/ui/said'
import { UNKNOWN } from '@/ui/unknown'
import { useFocusKept } from '@/ui/use-focus-kept'
import { entryName, isOnlyReturns, whysOf, wordsIn } from './queue-entry'
import { partyWords } from './queue-words'

const parties: [BillQueueParty | '', string][] = [['', 'ทุกแบบ'], ['yes', 'มีส่วนในบิล'], ['unknown', `${UNKNOWN}ว่ามีส่วนหรือไม่`], ['no', 'ไม่มีส่วนในบิล']]
/** Anybody can type something else in the address. */
export const partyIn = (typed: string | null) => parties.find(([party]) => party === typed)?.[0] ?? ''

type Props = { party: BillQueueParty | ''; onParty: (party: string) => void; /** Not there for who may not open the page of bills. */ onBill?: ((id: number) => void) | undefined }

/** What people closed in the queue and why. Nothing of it stays once this is not shown: somebody typed the reasons, and they may tell of costs. */
export function ClosedList(props: Props) {
  const [isRefused, setIsRefused] = useState(false)
  if (isRefused) return <Empty icon={Lock}><p className="font-semibold">คุณไม่มีสิทธิ์ดูรายการที่ปิดแล้ว</p><p>ต้องดูรายงานยอดขายและเห็นทุนได้ทั้งสองอย่าง และดูได้ทุกบิลของร้าน ให้เจ้าของปรับที่หน้าพนักงาน หรือสลับคน</p></Empty>
  return <Closings {...props} onRefused={() => setIsRefused(true)} />
}

function Closings({ party, onParty, onBill, onRefused }: Props & { onRefused: () => void }) {
  const said = useRef<HTMLParagraphElement>(null)
  const keepFocus = useFocusKept(said)
  const { data, error, isFetching, isFetchNextPageError, hasNextPage, fetchNextPage, refetch } = useInfiniteQuery({
    queryKey: [...getListClosedBillQueueQueryKey(), 'pages', party],
    queryFn: ({ pageParam, signal }) => loaded(listClosedBillQueue({ ...(party && { party }), ...(pageParam && { page: pageParam }) }, { signal: AbortSignal.any([signal, inTime()]) })),
    initialPageParam: '',
    getNextPageParam: ({ next }) => next,
    gcTime: 0, retry: false, networkMode: 'always', refetchOnWindowFocus: false,
  })
  const isRefused = ['forbidden', 'own_bills_only'].includes(problemOf(error).code ?? '')
  useEffect(() => { if (isRefused) onRefused() }, [isRefused, onRefused])
  if (isRefused) return null

  const rows = data && [...new Map(data.pages.flatMap(({ closings }) => closings).map((each) => [each.id, each])).values()]
  return (
    <>
      <p className="text-md text-muted-foreground">ทุกครั้งที่มีคนปิดรายการในคิว ครั้งล่าสุดก่อน บิลเดียวปิดได้หลายครั้ง · ดูได้อย่างเดียว ถ้ามีของเพิ่มหลังปิด รายการจะขึ้นในคิวอีกครั้งเอง</p>
      <SelectField label="คนปิดมีส่วนในบิลหรือไม่" hint={`"${UNKNOWN}" คือของที่เครื่องส่งมาไม่บอกว่าใครทำ ไม่ได้แปลว่าไม่มีส่วน`} options={parties} value={party} onChange={onParty} />
      <p ref={said} role="status" tabIndex={-1} className="self-start rounded-sm text-sm text-muted-foreground empty:absolute">{!rows ? !error && 'กำลังโหลด…' : `โหลดแล้ว ${count(rows.length)} ครั้ง ${error ? '' : hasNextPage ? 'ยังมีอีก' : 'ครบแล้ว'}`}</p>
      {rows?.length === 0 && !error && <Empty>{party ? 'ไม่มีรายการที่ปิดแบบที่เลือก' : 'ยังไม่มีใครปิดรายการในคิว'}</Empty>}
      {!!rows?.length && <DataTable label="รายการที่ปิดแล้ว" columns={onBill ? withBill : columns} rows={rows.map((each) => ({ ...each, onBill }))} rowKey={({ id }) => `${id}`} />}
      {error && <Notice kind={rows ? 'warn' : 'unknown'} title={error.message} actions={<Button variant="outline" busy={isFetching} onClick={() => { keepFocus(); void (isFetchNextPageError ? fetchNextPage() : refetch()) }}>ลองใหม่</Button>}>{rows ? 'ที่เห็นอาจไม่ครบหรือไม่ใช่ล่าสุด' : 'โหลดรายการที่ปิดแล้วไม่ได้ จึงไม่ทราบว่ามีรายการหรือไม่'}</Notice>}
      {hasNextPage && !error && <div><Button variant="outline" busy={isFetching} onClick={() => { keepFocus(); void fetchNextPage() }}>ดูเพิ่ม</Button></div>}
    </>
  )
}

/** As an entry of the queue, which has the words. */
const entryOf = ({ billId, no, whys }: BillQueueClosed) => { const all = whys.map((why) => ({ why })); return { billId, no, kept: all, reasonCounts: all } }

const column = columnsOf<BillQueueClosed & Pick<Props, 'onBill'>>()
const columns = column.columns([
  column.display({ id: 'no', header: 'เลขบิล', cell: ({ row: { original } }) => <span className="wrap-anywhere">{entryName(entryOf(original))} {original.billId === null && <StatusBadge kind="unknown">{isOnlyReturns(entryOf(original)) ? 'เก็บไว้ดู ไม่ใช่บิล' : 'ยังไม่เป็นบิล'}</StatusBadge>}</span> }),
  column.accessor('at', { header: 'ปิดเมื่อ', cell: ({ getValue }) => formatDateTime(getValue()) }),
  column.display({ id: 'by', header: () => <span className="whitespace-nowrap">คนปิด</span>, cell: ({ row: { original: { by, isByParty } } }) => <span className="wrap-anywhere whitespace-normal">{called(by) || UNKNOWN}<span className="block text-sm text-muted-foreground">{partyWords(isByParty)}</span></span> }),
  column.accessor('reason', { header: 'เหตุผล', cell: ({ getValue }) => <span className="wrap-anywhere whitespace-normal">{called(getValue())}</span> }),
  column.display({ id: 'whys', header: 'เรื่องที่ปิดไป', cell: ({ row: { original } }) => <ul className="list-disc pl-5 text-left wrap-anywhere whitespace-normal">{whysOf(entryOf(original)).map((why) => <li key={why}>{wordsIn(entryOf(original), why)[0]}</li>)}</ul> }),
])
const withBill = column.columns([...columns, column.display({ id: 'open', header: 'ดูบิล', cell: ({ row: { original } }) => (original.billId === null ? 'ไม่มีบิลให้เปิด' : <Button variant="outline" size="sm" aria-label={`เปิด${entryName(entryOf(original))}`} onClick={() => original.onBill?.(original.billId!)}>เปิดบิล</Button>) })])

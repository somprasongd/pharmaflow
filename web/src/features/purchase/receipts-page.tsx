import { useQuery } from '@tanstack/react-query'
import { getGetGoodsReceiptQueryKey, getGoodsReceipt } from '@/api/purchase'
import { inTime, loaded } from '@/ui/answers'
import { Button } from '@/ui/button'
import { Empty } from '@/ui/empty'
import { CheckboxField } from '@/ui/form-fields'
import { Notice } from '@/ui/notice'
import { Page } from '@/ui/page'
import { ReceiptList } from './receipt-list'
import { ReceiptView, type LotEditor } from './receipt-view'

/** The number of a receipt in the address. Anybody can type one there. */
export const idIn = (search: string, name: string) => { const typed = new URLSearchParams(search).get(name) ?? ''; return /^[1-9]\d{0,14}$/.test(typed) ? Number(typed) : undefined }

/** use: what it is loaded for. A draft that was just confirmed must not be shown as the draft that it was. */
export const useReceipt = (id: number, use: 'edit' | 'read') => useQuery({
  queryKey: [...getGetGoodsReceiptQueryKey(id), use],
  queryFn: ({ signal }) => loaded(getGoodsReceipt(id, { signal: AbortSignal.any([signal, inTime()]) })),
  retry: false,
  networkMode: 'always',
  refetchOnWindowFocus: false,
  staleTime: Infinity,
  gcTime: 0, // opened again, it is as it is then
})

type ReceiptsPageProps = { title: string; /** Receives goods. Who only pays suppliers gets to see this page when there is something to pay. */ mayReceive: boolean; search: string; onSearch: (search: string) => void; /** Opens the new prices that wait for a decision. Not there: this person may not decide. */ onDecide?: () => void; lotEditor?: LotEditor }

export function ReceiptsPage({ title, mayReceive, search, onSearch, ...rest }: ReceiptsPageProps) {
  const id = idIn(search, 'receipt')
  const lotIncomplete = new URLSearchParams(search).get('lotIncomplete') === 'true'
  if (!mayReceive) return <Page title={title}><Empty><p className="font-semibold">ยังดูใบรับจากหน้านี้ไม่ได้</p><p>ใบรับดูได้เฉพาะคนที่มีสิทธิ์รับเข้า ส่วนยอดค้างจ่ายและการจ่ายผู้ขายยังไม่ได้สร้าง</p></Empty></Page>
  if (id) return <Page title={title}><One key={id} id={id} onBack={() => onSearch(lotIncomplete ? '?lotIncomplete=true' : '')} {...rest} /></Page>
  return (
    <Page title={title}>
      <p className="text-md text-muted-foreground">ใบที่รับเข้าแล้ว แก้ได้เฉพาะเลข Lot และวัน · ยังไม่มียอดค้างจ่ายในโปรแกรมรุ่นนี้</p>
      <CheckboxField label="เฉพาะใบที่ขาดเลข Lot หรือวันหมดอายุ" hint="เปิดใบแล้วเติมที่บรรทัดนั้น" checked={lotIncomplete} onChange={(next) => onSearch(next ? '?lotIncomplete=true' : '')} />
      <ReceiptList label="ใบรับที่รับเข้าแล้ว" status="confirmed" lotIncomplete={lotIncomplete} empty={lotIncomplete ? 'ไม่มีใบที่ขาดเลข Lot หรือวันหมดอายุ' : 'ยังไม่มีใบรับ เริ่มที่หน้ารับเข้า'} onOpen={(receipt) => onSearch(`?${lotIncomplete ? 'lotIncomplete=true&' : ''}receipt=${receipt}`)} />
    </Page>
  )
}

const says = { draft: 'ใบนี้ยังเป็นร่าง ยังไม่มีอะไรเข้าสต็อก ทำต่อที่หน้ารับเข้า', confirmed: 'รับเข้าแล้ว ดูได้อย่างเดียว', voided: 'ใบนี้ถูกยกเลิกแล้ว ของออกจากสต็อกแล้ว ดูได้อย่างเดียว' }

function One({ id, onBack, onDecide, lotEditor }: { id: number; onBack: () => void } & Pick<ReceiptsPageProps, 'onDecide' | 'lotEditor'>) {
  const { data, error, isFetching, refetch } = useReceipt(id, 'read')
  return (
    <>
      <div><Button variant="outline" onClick={onBack}>ดูทุกใบ</Button></div>
      {error && <Notice kind="warn" title={error.message} actions={<Button variant="outline" busy={isFetching} onClick={() => void refetch()}>ลองใหม่</Button>}>โหลดใบรับไม่ได้</Notice>}
      {!data && !error && <p role="status">กำลังโหลด…</p>}
      {data && <p role="status" className="font-semibold">{data.status === 'confirmed' && lotEditor ? 'รับเข้าแล้ว แก้ได้เฉพาะเลข Lot และวัน' : says[data.status]}</p>}
      {onDecide && data?.priceOutcomes?.some(({ outcome }) => outcome === 'proposed') && <div><Button variant="secondary" onClick={onDecide}>ดูข้อเสนอราคาที่รอตัดสิน</Button></div>}
      {data && <ReceiptView receipt={data} lotEditor={data.status === 'confirmed' ? lotEditor : undefined} />}
    </>
  )
}

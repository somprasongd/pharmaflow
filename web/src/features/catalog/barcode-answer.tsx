import { useQuery } from '@tanstack/react-query'
import type { ProductToSell } from '@/api/api.gen.schemas'
import { findBarcode, getListProductsQueryKey } from '@/api/catalog'
import { Button } from '@/ui/button'
import { Empty } from '@/ui/empty'
import { Notice } from '@/ui/notice'
import { inTime, loaded, problemOf, whyNot } from './words'

/** As long as a barcode is. The server knows whether it is one. */
export const isLikeBarcode = (typed: string) => /^(\d{8}|\d{12,14})$/.test(typed.replace(/\s/g, ''))

/** The list has nothing with this number. That alone does not say that it is free: the list leaves out what is not confirmed, what this shop does not sell and what the filters hide. */
export function BarcodeAnswer({ code, mayEdit, onOpen }: { code: string; mayEdit: boolean; onOpen: (row: ProductToSell) => void }) {
  const { data, error, isFetching, refetch } = useQuery({
    queryKey: [...getListProductsQueryKey(), 'barcode', code], // loaded again with the list
    queryFn: ({ signal }) => loaded(findBarcode({ code }, { signal: AbortSignal.any([signal, inTime()]) })),
    retry: false,
    networkMode: 'always',
    refetchOnWindowFocus: false,
    gcTime: 0,
  })
  const { code: why, fields } = problemOf(error)
  if (why === 'barcode_not_found') {
    return (
      <Empty>
        <p className="font-semibold">เลขนี้ยังไม่ได้ผูกกับสินค้าใด</p>
        <p>{mayEdit ? 'ค้นชื่อสินค้า เปิดดู แล้วกด “ยิงบาร์โค้ด” ที่หน่วยที่ตรงกับกล่อง' : 'ให้คนที่แก้ทะเบียนสินค้าได้เป็นคนผูก'}</p>
      </Empty>
    )
  }
  if (error) return <Notice kind="unknown" title="ไม่ทราบว่าเลขนี้ผูกกับสินค้าใด" actions={!fields && <Button variant="outline" busy={isFetching} onClick={() => void refetch()}>ลองใหม่</Button>}>{fields?.[0]?.message ?? error.message}</Notice>
  if (!data) return <p role="status">กำลังค้นหา…</p>
  const { product, unit, isConfirmed } = data
  const reasons = [...(isConfirmed ? [] : ['ยังไม่ยิงยืนยันเลขนี้กับกล่อง จึงขายด้วยเลขนี้ไม่ได้']), ...whyNot(product).map(({ text }) => text)]
  return (
    <Notice kind="warn" title="เลขนี้ผูกอยู่แล้ว แต่ไม่อยู่ในรายการที่กำลังดู" actions={<Button variant="outline" onClick={() => onOpen(product)}>เปิดดู {product.tradeName}</Button>}>
      <p className="wrap-anywhere">อยู่ที่ {product.tradeName} หน่วย {unit}</p>
      <p>{reasons.join(' · ') || 'อาจถูกตัวกรองด้านบนบังอยู่'}</p>
    </Notice>
  )
}

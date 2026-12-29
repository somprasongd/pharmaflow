import { Ban } from 'lucide-react'
import type { ProductToSell } from '@/api/api.gen.schemas'
import { formatDateTime } from '@/ui/dates'
import type { PriceKnown } from './price-words'
import { whyNot, type Reason } from './words'

type SellStatusProps = { product: Pick<ProductToSell, 'canSell' | 'cannotSellBecause'>; /** A pharmacist confirmed it as it is now. */ isChecked: boolean; /** Not there: this place does not ask, and says nothing of it. */ price?: PriceKnown; /** When there is none: when the first begins that was set for later. */ priceFrom?: string | null; className?: string }

/** Whether this shop can sell it now, and every reason why not. Apart from that: whether a pharmacist checked it, which alone stops nothing. A broken line is for what nobody knows. */
export function SellStatus({ product, isChecked, price, priceFrom, className = '' }: SellStatusProps) {
  const why: Reason[] = [...whyNot(product), ...(price === 'none' ? [{ text: 'ยังไม่มีราคา' }] : [])]
  return (
    <span className="flex flex-col gap-1.5">
      {why.length === 0 ? (price === 'unknown' ? <span className={`inline-flex ${className}`}><Tag isUnknown>ไม่ทราบว่ามีราคาแล้วหรือยัง</Tag></span> : <span>ขายได้</span>) : (
        <span className={`inline-flex flex-wrap items-center gap-1.5 ${className}`}>
          <span className="inline-flex items-center gap-1 font-semibold whitespace-nowrap"><Ban className="size-4 shrink-0" />ขายไม่ได้</span>
          {why.map(({ text, isUnknown }) => <Tag key={text} isUnknown={isUnknown}>{text}</Tag>)}
        </span>
      )}
      {price === 'none' && priceFrom && <span className="text-sm">ราคาที่ตั้งไว้เริ่ม {formatDateTime(priceFrom)}</span>}
      {!isChecked && <span className={`inline-flex ${className}`}><Tag isUnknown>ยังไม่ตรวจ</Tag></span>}
    </span>
  )
}

const Tag = ({ isUnknown, children }: { isUnknown?: boolean; children: string }) => (
  <span className={`rounded-sm border px-2 py-0.5 font-display text-sm font-semibold ${isUnknown ? 'border-dashed border-unknown-border bg-unknown-surface text-unknown-foreground' : 'border-input bg-card text-foreground'}`}>{children}</span>
)

import { Ban } from 'lucide-react'
import type { ProductToSell } from '@/api/api.gen.schemas'
import { whyNot } from './words'

/** Whether this shop can sell it now, and every reason why not. A broken line is for what nobody knows. */
export function SellStatus({ product, className = '' }: { product: Pick<ProductToSell, 'canSell' | 'cannotSellBecause'>; className?: string }) {
  const why = whyNot(product)
  if (why.length === 0) return 'ขายได้'
  return (
    <span className={`inline-flex flex-wrap items-center gap-1.5 ${className}`}>
      <span className="inline-flex items-center gap-1 font-semibold whitespace-nowrap"><Ban className="size-4 shrink-0" />ขายไม่ได้</span>
      {why.map(({ text, isUnknown }) => (
        <span key={text} className={`rounded-sm border px-2 py-0.5 font-display text-sm font-semibold ${isUnknown ? 'border-dashed border-unknown-border bg-unknown-surface text-unknown-foreground' : 'border-input bg-card text-foreground'}`}>{text}</span>
      ))}
    </span>
  )
}

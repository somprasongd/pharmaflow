import { useRef, useState } from 'react'
import type { ProductToSell } from '@/api/api.gen.schemas'
import { justTyped, nameOf, notBound, typedWords, type AddedProduct } from './central-copy'
import { CentralItems, type CentralItemsProps } from './central-items'
import { ProductDialog, type Done } from './product-dialog'
import type { ProductSeen } from './queries'
import { searchFor } from './words'

type AddProductsProps = Pick<CentralItemsProps, 'mayEdit' | 'mayClassify' | 'mayPrice' | 'stock' | 'renderLabels'> & {
  /** What somebody searched for before. */
  q?: string
  /** What somebody scanned, and no product has. Nothing binds it but a scan in the page of the product. */
  code?: string
  /** One that is there and that this shop does not sell yet. Then only that is opened, and it counts as added once it is sold here. */
  product?: ProductToSell
  /** At once, and each only once. */
  onAdded: (ids: number[]) => void
  /**
   * isUnsure: nobody knows whether this shop sells the product by now, or whether somebody bound the number to one that was
   * there. maybe: those that were sent and may be there, because no answer came. q: a search for this finds it.
   * isLeftOut: somebody chose one that was not added.
   */
  onClose: (added: AddedProduct[], isUnsure: boolean, maybe: { name: string; q: string }[], isLeftOut: boolean) => void
  focusAfter: () => HTMLElement | true | null
}

/** Adds products from another page, which gets to know which ones. */
export function AddProducts({ q, code, product, onAdded, onClose, focusAfter, stock, ...rights }: AddProductsProps) {
  const [open, setOpen] = useState<{ row: ProductToSell; done?: Done } | undefined>(product && { row: product })
  const added = useRef(new Map<number, AddedProduct>())
  const isUnsure = useRef(false)
  const maybe = useRef(new Map<string, { name: string; q: string }>())
  const leftOut = useRef(new Set<number>())

  function add(some: AddedProduct[]) {
    const ids = some.map(({ id }) => id).filter((id) => !added.current.has(id))
    for (const each of some) added.current.set(each.id, each)
    if (ids.length > 0) onAdded(ids)
  }
  /** Somebody looked at it and may have changed it. Without now nobody knows what it is. */
  function seen(id: number, now?: ProductSeen) {
    const before = added.current.get(id)
    if (before) add([{ id, name: now ? nameOf(now.details) : before.name, isSoldHere: now && !!now.shop, isChecked: now && !!now.checkedAt }])
    else if (id === product?.id) { // and no other one that was opened from there
      isUnsure.current = !now
      if (now?.shop) add([{ id, name: nameOf(now.details), isSoldHere: true, isChecked: !!now.checkedAt }])
    } else if (!product) isUnsure.current = true
  }
  const close = () => onClose([...added.current.values()], isUnsure.current, [...maybe.current.values()], leftOut.current.size > 0)

  if (open) return <ProductDialog key={open.row.id} row={open.row} stock={stock?.(open.row)} isNew={!!open.done} begunWith={open.done} isCurrent={false} {...rights} onReceive={null} focusAfter={focusAfter} onOpen={(row, now) => { seen(open.row.id, now); setOpen({ row }) }} onClose={(now) => { seen(open.row.id, now); close() }} />
  return (
    <CentralItems {...rights} stock={stock} onReceive={null} start={q} code={code} focusAfter={focusAfter} onProducts={add} onSeen={seen} onMaybe={(key, sent) => { if (sent) maybe.current.set(key, { name: nameOf(sent), q: searchFor(sent.tradeName) }); else maybe.current.delete(key) }} onLeftOut={(ids, isLeftOut) => { for (const id of ids) if (isLeftOut) leftOut.current.add(id); else leftOut.current.delete(id) }} onClose={close} onAdded={(id, details, asConfirmed) => {
      add([{ id, name: nameOf(details), isSoldHere: false, isChecked: asConfirmed ? undefined : false }])
      setOpen({ row: justTyped(id, details), done: { text: [typedWords, code && notBound(code)].filter(Boolean).join(' · '), asConfirmed } })
    }} />
  )
}

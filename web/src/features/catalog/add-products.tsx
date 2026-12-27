import { useRef, useState } from 'react'
import type { ProductToSell } from '@/api/api.gen.schemas'
import { justTyped, notBound, typedWords, type AddedProduct } from './central-copy'
import { CentralItems } from './central-items'
import { ProductDialog, type Done } from './product-dialog'
import type { ProductSeen } from './queries'

type AddProductsProps = {
  mayEdit: boolean
  mayClassify: boolean
  mayPrice: boolean
  /** What somebody searched for before. */
  q?: string
  /** What somebody scanned, and no product has. Nothing binds it but a scan in the page of the product. */
  code?: string
  /** One that is there and that this shop does not sell yet. Then only that is opened, and it counts as added once it is sold here. */
  product?: ProductToSell
  /** At once, and each only once. */
  onAdded: (ids: number[]) => void
  onClose: (added: AddedProduct[]) => void
  focusAfter: () => HTMLElement | true | null
}

/** Adds products from another page, which gets to know which ones. */
export function AddProducts({ q, code, product, onAdded, onClose, focusAfter, ...rights }: AddProductsProps) {
  const [open, setOpen] = useState<{ row: ProductToSell; done?: Done } | undefined>(product && { row: product })
  const added = useRef(new Map<number, AddedProduct>())

  function add(some: AddedProduct[]) {
    const ids = some.map(({ id }) => id).filter((id) => !added.current.has(id))
    for (const each of some) added.current.set(each.id, each)
    if (ids.length > 0) onAdded(ids)
  }
  /** Somebody looked at it and may have changed it. Without now nobody knows what it is. */
  function seen(id: number, now?: ProductSeen) {
    const before = added.current.get(id)
    if (before) add([{ id, name: now?.details.tradeName ?? before.name, isSoldHere: now && !!now.shop, isChecked: now && !!now.checkedAt }])
    else if (product && now?.shop) add([{ id, name: now.details.tradeName, isSoldHere: true, isChecked: !!now.checkedAt }])
  }
  const close = () => onClose([...added.current.values()])

  if (open) return <ProductDialog key={open.row.id} row={open.row} begunWith={open.done} isCurrent={false} {...rights} focusAfter={focusAfter} onOpen={(row) => setOpen({ row })} onClose={(now) => { seen(open.row.id, now); close() }} />
  return (
    <CentralItems {...rights} start={q} code={code} focusAfter={focusAfter} onProducts={add} onSeen={seen} onClose={close} onAdded={(id, details, asConfirmed) => {
      add([{ id, name: details.tradeName, isSoldHere: false, isChecked: asConfirmed ? undefined : false }])
      setOpen({ row: justTyped(id, details), done: { text: [typedWords, code && notBound(code)].filter(Boolean).join(' · '), asConfirmed } })
    }} />
  )
}

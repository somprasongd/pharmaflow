import type { ReactNode } from 'react'
import type { Product, ProductDetails } from '@/api/api.gen.schemas'
import { Notice } from '@/ui/notice'
import { UNKNOWN } from '@/ui/unknown'
import { known } from './product-draft'
import { bothClasses, strengthOf } from './words'

export const Part = ({ title, children }: { title: string; children: ReactNode }) => <section className="flex flex-col gap-3 border-t border-border pt-4"><h3 className="font-semibold">{title}</h3>{children}</section>
export const List = ({ rows }: { rows: [string, string][] }) => (
  <dl className="grid gap-x-4 gap-y-3 sm:grid-cols-2">
    {rows.map(([name, value]) => <div key={name}><dt className="font-display text-sm font-semibold text-muted-foreground">{name}</dt><dd className="wrap-anywhere">{value}</dd></div>)}
  </dl>
)
export const CannotCheck = ({ children }: { children: ReactNode }) => <Notice kind="unknown" quiet title="ตรวจยาตีกันจากข้อมูลนี้ไม่ได้">{children}</Notice>

/** Where the registration says that it may be sold or used. Without one it says nothing: that is not the same as sold everywhere. */
export const Condition = ({ text }: { text?: string | null }) => text && <Notice kind="warn" title="เงื่อนไขของทะเบียน ดูให้แน่ว่าร้านนี้ขายได้"><p className="wrap-anywhere">{text}</p></Notice>

/** The two sources of the legal class do not agree. children: which one is taken. */
export const ClassConflict = ({ registration, label, children }: { registration: string | null; label: string | null; children: ReactNode }) => (
  <Notice kind="warn" title="ทะเบียนยากับฉลากร่างบอกประเภทยาไม่ตรงกัน"><p>{bothClasses(registration, label)}</p><p>{children}</p></Notice>
)
export const ProductConflict = ({ of }: { of?: Product['classConflict'] }) => of && <ClassConflict {...of}>ตอนคัดลอกลงค่าที่เข้มกว่าไว้ ให้เภสัชกรดูว่าควรเป็นประเภทใด</ClassConflict>

/** Only a full list of ingredients that are all in the register can be checked. Anything else says that it cannot. */
export function Ingredients({ of: { ingredientsKnown, ingredients, baseUnit } }: { of: ProductDetails }) {
  if (ingredientsKnown === 'none') return <p>ไม่มีตัวยา</p>
  const isFull = ingredientsKnown === 'complete' && ingredients.length > 0
  const why = ingredients.length === 0 ? 'ไม่ทราบตัวยา' : !isFull ? 'รู้ตัวยาไม่ครบ' : ingredients.some(({ code }) => !code) && 'มีตัวยาที่ไม่อยู่ในทะเบียนตัวยา'
  return (
    <>
      {/* Also when it is complete: that is what somebody said, and a pharmacist confirms it too. */}
      <p>รู้ตัวยาแค่ไหน: {known[ingredientsKnown]}</p>
      {ingredients.length > 0 && (
        <ul className="flex list-disc flex-col gap-1 pl-5">
          {ingredients.map((each, at) => <li key={at} className="wrap-anywhere">{each.name || UNKNOWN} · {strengthOf(each, baseUnit)}{!each.code && ' · ไม่อยู่ในทะเบียนตัวยา'}</li>)}
        </ul>
      )}
      {why && <CannotCheck>{why}</CannotCheck>}
    </>
  )
}

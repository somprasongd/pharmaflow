import type { GoodsReceiptCheck, GoodsReceiptChecked, GoodsReceiptUnusualPrice, GoodsReceiptWarnings, LicenseStatus } from '@/api/api.gen.schemas'
import { Button } from '@/ui/button'
import { formatDate, formatDateTime } from '@/ui/dates'
import { bahtOf } from '@/ui/money'
import { Notice } from '@/ui/notice'
import { UNKNOWN } from '@/ui/unknown'
import { priceUnit } from './receipt-draft'
import { pendingBecause } from './supplier-words'

/** What is compared, and what is said when it is unusual. Never which way, or by how much: everybody who receives goods reads it. */
const words: Record<GoodsReceiptCheck, [compared: string, unusual: string]> = {
  cost: ['ทุนเทียบครั้งก่อน', 'ทุนต่างจากครั้งก่อนมาก'],
  price: ['ราคาขายเทียบทุน', 'ราคาขายกับทุนห่างกันผิดปกติ ตรวจหน่วยและราคา'],
  quantity: ['จำนวนเทียบที่เคยรับ', 'จำนวนมากกว่าที่เคยรับมาก'],
  unit: ['หน่วยที่เคยรับ', 'สาขานี้ไม่เคยรับในหน่วยนี้'],
  amount: ['จำนวน × ราคา เทียบยอดบรรทัด', 'จำนวน × ราคา ไม่ตรงกับยอดบรรทัด'],
  total: ['ผลรวมเทียบยอดท้ายบิล', 'ผลรวมทุกบรรทัดไม่ตรงกับยอดท้ายบิล'],
  changed: ['ตัวเลขเทียบที่ตรวจไปแล้ว', 'ตัวเลขต่างจากที่ตรวจไปแล้ว ดูบิลอีกครั้งว่าคีย์ถูก'],
}
// A newer server may check something that this page has no words for.
const strange = ['ข้อที่หน้านี้ไม่รู้จัก', 'ผิดปกติในข้อที่หน้านี้ไม่รู้จัก โหลดโปรแกรมใหม่'] as const
const namesOf = (checks: GoodsReceiptCheck[]) => checks.map((check) => (words[check] ?? strange)[0]).join(' · ')

/** Who accepts the line accepts every one of them. */
const pricesIn = (prices: GoodsReceiptUnusualPrice[] = []) => prices.map(({ unit, priceSatang, isNew }) => `${isNew ? 'ราคาใหม่' : 'ราคาตอนนี้'} ${priceUnit(unit)} ${bahtOf(priceSatang)}`).join(' · ')

/** Unusual, and nobody accepted it. */
export const isOpen = (checked?: GoodsReceiptChecked) => !!checked?.unusual.some(({ acceptedAt }) => !acceptedAt)

type ChecksProps = {
  checked?: GoodsReceiptChecked
  baseUnit?: string
  /** Without it nothing can be accepted here. */
  onAccept?: () => void
  /** What is on the screen is not what was checked, or something else is going on. */
  isWaiting?: boolean
  /** What was checked is what was there before somebody typed. */
  isOld?: boolean
  /** What the button says is right. */
  what?: string
  /** The receipt of somebody who sees no money in it. */
  isHidden?: boolean
}

export function Checks({ checked, baseUnit = '', onAccept, isWaiting = false, isOld = false, what = '', isHidden }: ChecksProps) {
  if (!checked) return null
  const { unusual, unchecked, atConfirm, compared: c } = checked
  const [open, accepted] = [unusual.filter(({ acceptedAt }) => !acceptedAt), unusual.filter(({ acceptedAt }) => acceptedAt)]
  const per = (satang: number | null, count: number | null) => (satang === null || count === null ? 'ไม่มีให้เทียบ' : `${bahtOf(satang)} ต่อ ${count.toLocaleString('en-US')} ${baseUnit}`)
  return (
    <div className="flex flex-col gap-2 text-sm">
      {open.length > 0 && (
        <Notice kind="block" title={`ผิดปกติ ${open.length} ข้อ ${onAccept ? 'ต้องแก้ หรือกดยืนยันว่าถูกต้อง' : 'ยังไม่มีใครยืนยันว่าถูกต้อง'}`} actions={onAccept && <Button variant="outline" busy={isWaiting} onClick={onAccept}>{what}ถูกต้องแล้ว</Button>}>
          <ul className="list-disc pl-5">{open.map(({ check, prices }) => <li key={check}>{(words[check] ?? strange)[1]}{prices && `: ${pricesIn(prices)}`}</li>)}</ul>
          {isWaiting && onAccept && <p>รอบันทึกร่างก่อน จึงจะกดยืนยันได้</p>}
        </Notice>
      )}
      {isOld && accepted.length > 0 && <p>แก้ค่าแล้ว ที่เคยยืนยันไว้เป็นของค่าก่อนแก้ จะตรวจใหม่เมื่อบันทึกร่าง</p>}
      {!isOld && accepted.map(({ check, acceptedBy, acceptedAt, prices }) => <p key={check}>{(words[check] ?? strange)[1]}{prices && `: ${pricesIn(prices)}`} · {acceptedBy ?? UNKNOWN} ยืนยันว่าถูกต้องเมื่อ {formatDateTime(acceptedAt)}</p>)}
      {unchecked.length > 0 && <p className="text-muted-foreground">ตรวจไม่ได้ เพราะไม่มีข้อมูลพอ: {namesOf(unchecked)}</p>}
      {atConfirm.length > 0 && <p className="text-muted-foreground">{isHidden ? 'ไม่บอกผลกับคุณ เพราะไม่มีสิทธิ์เห็นทุน' : 'ยังไม่ได้ตรวจ จะตรวจตอนกดยืนยันรับเข้า'}: {namesOf(atConfirm)}</p>}
      {c && <p className="text-muted-foreground">ใช้เทียบ: ทุนครั้งก่อน {per(c.lastCost, c.lastQty)} · เคยรับมากสุด {c.mostQty === null ? 'ไม่มีให้เทียบ' : `${c.mostQty.toLocaleString('en-US')} ${baseUnit}`} · ราคาขาย {per(c.priceSatang, c.priceFactor)}</p>}
    </div>
  )
}

const licenceOf = (status: LicenseStatus) => (status === 'valid' ? undefined : pendingBecause({ licenseStatus: status })?.[0] ?? 'ไม่ทราบสถานะใบอนุญาตของผู้ขายนี้')

/** What to look at about the supplier and the number of the bill. None of it stops anything. */
export function Warnings({ of: { license, isSupplierRetired, sameBills } }: { of: GoodsReceiptWarnings }) {
  const licence = license && licenceOf(license)
  return (
    <>
      {sameBills.length > 0 && (
        <Notice kind="warn" title={`เลขบิลนี้ของผู้ขายรายนี้เคยรับแล้ว ${sameBills.length} ใบ`}>
          <ul className="list-disc pl-5">{sameBills.map((each) => <li key={each.id} className="wrap-anywhere">{each.receiptNo ?? UNKNOWN} · บิล {each.billNo ?? UNKNOWN} · รับ {formatDate(each.receivedOn)}</li>)}</ul>
          <p>ถ้าเป็นบิลเดียวกัน อย่ารับซ้ำ</p>
        </Notice>
      )}
      {licence && <Notice kind="warn" title={licence}>รับเข้าได้ แต่ผู้ขายขึ้นงานค้างจนกว่าจะแก้ที่หน้าผู้ขาย</Notice>}
      {isSupplierRetired && <Notice kind="warn" title="ผู้ขายนี้เลิกใช้แล้ว">รับเข้าได้ ตรวจว่าเลือกถูกราย</Notice>}
    </>
  )
}

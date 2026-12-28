import { useId } from 'react'
import { changeShopLogo } from '@/api/files'
import { removeShopLogo } from '@/api/org'
import { inTime } from '@/ui/attempt'
import { PictureSlot } from '@/ui/picture-slot'
import { pictureTypes, type Unusable } from '@/ui/shrink'
import { maxSize, storedFile } from '@/ui/stored-file'
import { card } from './card'
import { useShop } from './shop-page'

/** Goes whole: it may be printed large. */
async function whole(file: File): Promise<Blob | Unusable> {
  const next = 'ยังไม่ได้ส่งอะไร เลือกรูปอื่น'
  if (!pictureTypes.includes(file.type)) return { title: 'ไฟล์นี้ไม่ใช่รูป JPEG, PNG หรือ WebP', next }
  if (file.size > maxSize) return { title: 'รูปนี้ใหญ่เกิน 10 MB', next }
  const isPicture = await createImageBitmap(file).then((bitmap) => { bitmap.close(); return true }, () => false)
  return isPicture ? file : { title: 'เปิดรูปนี้ไม่ได้ ไฟล์อาจเสียหรือไม่ใช่รูป', next }
}

/** What is wrong with the shop itself, and that somebody has no right any more, stands above: ShopForms. */
export function ShopLogo() {
  const { data: shop, refetch } = useShop()
  const id = useId()
  return shop && (
    <section aria-labelledby={id} className={card}>
      <h2 id={id} className="text-lg font-semibold">โลโก้ของร้าน</h2>
      <p className="text-md text-muted-foreground">ตอนนี้แสดงที่หน้านี้เท่านั้น ยังไม่พิมพ์บนใบเสร็จ</p>
      <PictureSlot
        what="โลโก้"
        id={shop.printed.logoId ?? 0}
        words={`โลโก้ของ ${shop.printed.name} ตอนนี้`}
        stored={(logo) => storedFile('logo', logo)}
        mayChange={!!shop.forms}
        hint="รูป JPEG, PNG หรือ WebP ไม่เกิน 10 MB"
        prepare={whole}
        change={(picture, replaces, signal) => changeShopLogo(picture, { replaces }, { headers: { 'Content-Type': picture.type }, signal })}
        remove={(logoId) => removeShopLogo({ logoId }, inTime())}
        removal="ทุกเครื่องของสาขานี้จะไม่เห็นโลโก้นี้อีก ถ้าจะใช้ใหม่ต้องส่งรูปขึ้นอีกครั้ง"
        onReload={async () => { const { isSuccess, data } = await refetch(); return isSuccess ? data.printed.logoId ?? 0 : undefined }}
      />
    </section>
  )
}

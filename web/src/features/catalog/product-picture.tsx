import { removeProductPicture } from '@/api/catalog'
import { changeProductPicture } from '@/api/files'
import { Button } from '@/ui/button'
import { Notice } from '@/ui/notice'
import { PictureSlot } from '@/ui/picture-slot'
import { shrink } from '@/ui/shrink'
import { storedFile } from '@/ui/stored-file'
import { Part } from './product-facts'
import { inTime } from './words'

type ProductPictureProps = {
  productId: number
  /** With the strength. */
  name: string
  /** 0 for none. Undefined: not known. */
  pictureId?: number
  /** Of the product as the page shows it. Without it nobody may change the picture. */
  version?: number
  /** Before something is sent. */
  onStart: () => void
  /** The server says that the right went. */
  onNoRight: () => void
  /** The picture that the product has now. Undefined when that did not work. */
  onReload: () => Promise<number | undefined>
  /** Only when the name or the strength changed after the picture was put there, or the product after it was picked: somebody says that it still shows the product. */
  onKeep?: () => void
  isKeeping: boolean
  /** For who cannot answer the question about the picture: what is known of it. */
  note?: string
}

/** It goes by itself and not with the form of the product: it changes neither the version of the product nor who confirmed it. */
export function ProductPicture({ productId, name, pictureId, version, onStart, onNoRight, onReload, onKeep, isKeeping, note }: ProductPictureProps) {
  async function send<Answer extends { status: number }>(request: () => Promise<Answer>) {
    onStart()
    const answer = await request()
    if (answer.status === 403) onNoRight()
    return answer
  }
  if (pictureId === undefined) return <Part title="รูปสินค้า"><p>ไม่ทราบว่ามีรูปสินค้าหรือไม่</p></Part>
  return (
    <Part title="รูปสินค้า">
      <PictureSlot
        what="รูปสินค้า"
        id={pictureId}
        words={name}
        stored={(id) => storedFile('product_picture', id)}
        mayChange={version !== undefined}
        hint="รูป JPEG, PNG หรือ WebP ย่อให้ก่อนส่ง ทุกสาขาในเครือเห็นรูปเดียวกัน"
        hasCamera
        height={400}
        className="max-h-50 max-w-full self-start"
        prepare={shrink}
        change={(picture, replaces, signal) => send(() => changeProductPicture(productId, picture, { replaces, version: version ?? 0 }, { headers: { 'Content-Type': picture.type }, signal }))}
        remove={(id) => send(() => removeProductPicture(productId, { pictureId: id }, { signal: inTime() }))}
        removal="ทุกสาขาในเครือจะไม่เห็นรูปนี้อีก ถ้าจะใช้ใหม่ต้องส่งรูปขึ้นอีกครั้ง"
        onReload={onReload}
      >
        {onKeep && ((isShown) => (
          <Notice kind="warn" title="สินค้านี้ถูกแก้หลังเลือกรูปนี้ ดูว่ารูปยังตรงกับชื่อและความแรง" actions={<Button variant="outline" busy={isKeeping} disabledReason={isShown ? undefined : 'ต้องเห็นรูปก่อน'} onClick={onKeep}>รูปยังตรง</Button>}>
            <p className="wrap-anywhere">ตอนนี้คือ <strong>{name}</strong></p>
            <p>ถ้าไม่ตรง ถ่ายหรือเลือกรูปใหม่ด้านล่าง หรือเอารูปออก</p>
          </Notice>
        ))}
      </PictureSlot>
      {note && pictureId > 0 && <p>{note}</p>}
    </Part>
  )
}

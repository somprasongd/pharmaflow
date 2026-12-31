import { entityForm, shopForm } from './shop-form'

/** As in design-system/tokens.mjs. A test compares them. */
export const themes = [
  { id: 'mangosteen', name: 'มังคุด', use: 'ค่าเริ่มต้น ร้านที่ยังไม่มีสีประจำ' },
  { id: 'pandan', name: 'ใบเตย', use: 'ร้านป้ายเขียว ร้านสมุนไพร' },
  { id: 'sea', name: 'น้ำทะเล', use: 'ร้านสีเขียวน้ำทะเล คลินิก' },
  { id: 'sky', name: 'ฟ้าใส', use: 'ร้านป้ายฟ้า' },
  { id: 'navy', name: 'กรมท่า', use: 'ร้านป้ายน้ำเงิน ร้านหลายสาขา' },
  { id: 'butterfly', name: 'อัญชัน', use: 'ร้านสีม่วง' },
  { id: 'lotus', name: 'กลีบบัว', use: 'ร้านสีชมพู ร้านที่ขายความงามด้วย' },
  { id: 'ruby', name: 'ทับทิม', use: 'ร้านป้ายแดง' },
  { id: 'cinnamon', name: 'อบเชย', use: 'ร้านป้ายส้ม ทอง เหลือง น้ำตาล' },
  { id: 'graphite', name: 'กราไฟต์', use: 'ร้านที่โลโก้หลายสี' },
  { id: 'contrast', name: 'คมชัดสูง', use: 'คนสายตาไม่ดี จอเก่า ร้านแสงจ้า' },
]

type Options = [value: string, text: string][]
export const textIn = (options: Options, value: string) => options.find(([each]) => each === value)?.[1] ?? value

const minutes = (most: number, usual: number): Options => Array.from({ length: most }, (_, i) => [`${i + 1}`, `${i + 1} นาที${i + 1 === usual ? ' (ค่าเริ่มต้น)' : ''}`])
/** The limits and defaults of the server, in db/migrations/00019_org_settings.sql. */
export const lockTimes = [
  { key: 'pharmacist_lock_minutes', label: 'เภสัชกร และคนที่ได้สิทธิ์ของเภสัชกร', options: minutes(5, 2) },
  { key: 'other_lock_minutes', label: 'คนอื่น', options: minutes(15, 10) },
]
export const pictureChoices: Options = [['on', 'แสดง'], ['off', 'ไม่แสดง']]
export const onOrOff: Options = [['off', 'ปิด (ค่าเริ่มต้น)'], ['on', 'เปิด']]
/** What a shop may want stricter than the program is (docs/adr/0040-block-warn-or-review-later.md rows 1 and 10). */
export const strictSettings = [
  { key: 'block_over_ceiling', label: 'กั้นเมื่อลดราคาเกินเพดาน', hint: 'เปิด: รับเงินไม่ได้จนเจ้าของหรือเภสัชกรใส่ PIN · ปิด: ขายต่อได้ และขึ้นรายการให้เจ้าของดู' },
  { key: 'ask_pin_again', label: 'ให้เภสัชกรที่ขายเองใส่ PIN ใหม่ทุก 30 นาที', hint: 'เปิด: ถามเมื่อขายยาอันตรายหรือยาควบคุมพิเศษ ครั้งแรกหลังปลดล็อกจอ แล้วถามใหม่เมื่อเกิน 30 นาที สินค้าอื่นไม่ถาม · ปิด: อาศัยจอที่ล็อกเองเมื่อว่าง ถ้าเภสัชกรเดินออกไปแล้วมีคนใช้จอต่อเนื่อง จอไม่ล็อก คนนั้นขายยาเหล่านี้ในชื่อเภสัชกรได้' },
]
export const modes: Options = [['light', 'สว่าง'], ['dark', 'มืด'], ['auto', 'ตามเครื่อง']]

export type SettingId = 'shop' | 'logo' | 'entity' | 'theme' | 'rounding' | 'channels' | 'cutoffs' | 'pictures' | 'strict' | 'lock' | 'devices' | 'password' | 'mode' | 'storage' | 'topics' | 'trace'
const labels = ({ fields }: { fields: { label: string }[] }) => fields.map(({ label }) => label).join(' ')
/** What finds each of them: its name, and other words that people use. */
const words: Record<SettingId, string> = {
  shop: `ข้อมูลร้าน ${labels(shopForm)} โทรศัพท์ มือถือ สาขา address phone license`,
  logo: 'โลโก้ของร้าน รูป ตรา สัญลักษณ์ ไฟล์ picture image logo',
  entity: `นิติบุคคลและภาษี ผู้เสียภาษีและ VAT ${labels(entityForm)} บริษัท บัตรประชาชน แวต ภาษีมูลค่าเพิ่ม tax`,
  theme: `สีของร้าน ธีม theme color เขียว ฟ้า น้ำเงิน ม่วง ชมพู แดง ส้ม ทอง เหลือง น้ำตาล ดำ ${themes.map(({ name }) => name).join(' ')}`,
  rounding: 'ปัดเศษเงินสด ปัดลง สตางค์ เศษ ไม่ปัด 0.25 0.50 เงินทอน cash rounding',
  channels: 'ช่องทางรับเงิน วิธีจ่าย พร้อมเพย์ โอนเงิน บัตรเครดิต ธนาคาร เลขอ้างอิง QR promptpay transfer card payment',
  cutoffs: 'เวลาปิดยอด ตัดยอด ปิดรอบ รอบขาย นับเงิน ลิ้นชัก สิ้นวัน เตือน cutoff shift',
  pictures: 'แสดงรูปบนหน้าขาย รูปสินค้า รูปภาพ ซ่อนรูป ปิดรูป picture image photo',
  strict: `ความเข้มของการขาย ${strictSettings.map(({ label }) => label).join(' ')} ส่วนลด อนุมัติ ยืนยัน เข้มงวด discount approve`,
  lock: 'ล็อกจอเมื่อไม่มีคนใช้ เวลา นาที เภสัชกร คนอื่น พักหน้าจอ หมดเวลา PIN Lock จอ timeout screen',
  devices: 'เครื่องขาย ทะเบียนเครื่อง ชื่อเครื่อง แก้ชื่อ เพิกถอน เครื่องหาย ถูกขโมย เลิกใช้ เพิ่มเครื่อง คอมพิวเตอร์ แท็บเล็ต device tablet revoke',
  password: 'รหัสผ่านของเจ้าของ เปลี่ยนรหัสผ่าน บัญชีร้าน ชื่อเข้าใช้ password account login',
  mode: 'โหมดสี สว่าง มืด ตามเครื่อง กลางคืน ถนอมสายตา หน้าจอ dark light mode',
  storage: 'ที่เก็บข้อมูลของเครื่องนี้ เบราว์เซอร์ เก็บถาวร ข้อมูลหาย พื้นที่ใกล้เต็ม ดิสก์ browser storage disk',
  topics: 'เรื่องที่ยังไม่มีคนยืนยัน ยังไม่ยืนยัน ตัวเลือก ลดราคายาทีละรายการ ราคาซื้อมากใช้กับยา ส่วนลดท้ายบิลรวมค่ายา ร้านนี้ขายทรามาดอล คำตอบ หนังสือ หลักฐาน แนบ สสจ. อย. tramadol discount unconfirmed',
  trace: 'ร่องรอยการใช้งาน ประวัติการแก้ ใครแก้ ใครทำ เมื่อไร ค่าเดิม ก่อนแก้ หลังแก้ ย้อนหลัง audit log history',
}

const plain = (text: string) => text.normalize('NFC').toLowerCase()
/** A match does not begin inside a syllable, after the vowel that is written first: สี is not in เสีย. */
const holds = (text: string, word: string) => text.split(word).slice(0, -1).some((before) => !/[เแโใไ]$/.test(before))
export const isFound = (id: SettingId, typed: string) => plain(typed).split(/\s+/).filter(Boolean).every((word) => holds(plain(words[id]), word))

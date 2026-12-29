import type { DrugLabel, LabelDoseSource, LabelLineField, NoLabel } from '@/api/api.gen.schemas'

const toFill = 'เติมได้ที่ “แก้ข้อมูลสินค้า”'
const [notLooked, notSure, none] = ['ยังหาฉลากให้สินค้านี้ไม่ได้', 'ยืนยันไม่ได้ว่าฉลากใดตรงกับสินค้านี้', 'ไม่มีฉลากที่ตรงกับสินค้านี้']
/** Why no label is exactly for the product, and what somebody can do about it. Only none says that there is no label. */
export const noLabelWords: Record<NoLabel, [title: string, text: string]> = {
  not_drug: ['สินค้านี้ไม่ใช่ยา จึงไม่มีฉลากยา', 'ถ้าเป็นยา แก้ชนิดสินค้าได้ที่ “แก้ข้อมูลสินค้า”'],
  kit: [notLooked, 'เป็นยาชุดที่มีหลายส่วนในกล่องเดียว ฉลากของฐานกลางเป็นของยาทีละตัว'],
  no_ingredient: [notLooked, 'ข้อมูลสินค้าบอกว่าไม่มีตัวยา ถ้าเป็นยา ใส่ชนิดสินค้าและตัวยาได้ที่ “แก้ข้อมูลสินค้า”'],
  ingredients_unknown: [notLooked, `ยังไม่รู้ตัวยาครบทุกตัว หรือมีตัวยาที่ไม่อยู่ในทะเบียน ${toFill}`],
  form_unknown: [notLooked, `ยังไม่รู้รูปแบบยาหรือทางที่ใช้ ${toFill}`],
  strength_unknown: [notSure, `ยังไม่รู้ความแรงของตัวยาครบทุกตัว ดูจากกล่องแล้ว${toFill}`],
  strength_not_compared: [notSure, `ฐานกลางมีฉลากของตัวยา รูปแบบ และทางที่ใช้นี้ แต่เทียบความแรงไม่ได้ เพราะฉลากไม่บอกความแรง หรือใช้หน่วยคนละแบบกับสินค้า · ถ้ากล่องบอกว่าต่อกี่ mL หรือกี่ g แต่ข้อมูลสินค้ายังไม่มี ${toFill}`],
  other_strength: [none, 'ฐานกลางมีแต่ฉลากของความแรงอื่น จึงไม่แสดง · ถ้าความแรงในข้อมูลสินค้าไม่ตรงกับกล่อง แก้ได้ที่ “แก้ข้อมูลสินค้า”'],
  no_label: [none, 'ฐานกลางไม่มีฉลากของตัวยา รูปแบบ และทางที่ใช้นี้ ไม่ว่าความแรงใด'],
}

const audiences = { any: 'ไม่ได้แยกผู้ใหญ่กับเด็ก', adult: 'สำหรับผู้ใหญ่', child: 'สำหรับเด็ก' }
const age = (months: number) => [months >= 12 && `${Math.floor(months / 12)} ปี`, months % 12 && `${months % 12} เดือน`].filter(Boolean).join(' ')

/** Whom the label is for. The source may name no age, and that is not the same as for every age. */
export function whoFor({ audience, minAgeMonths: from, maxAgeMonths: below }: Pick<DrugLabel, 'audience' | 'minAgeMonths' | 'maxAgeMonths'>) {
  const ages = [from !== null && `ตั้งแต่ ${age(from)}`, below !== null && `ต่ำกว่า ${age(below)}`].filter(Boolean)
  return `${audiences[audience]} · ${ages.length ? `อายุ${ages.join(' และ')}` : 'ต้นฉบับไม่บอกอายุ'}`
}

/** What to say where no line has the dose. A document gives one, but not always in the lines that are printed. */
export const noDoseWords: Record<LabelDoseSource, [title: string, text: string]> = {
  document: ['บรรทัดที่พิมพ์ไม่มีขนาดยา คนจ่ายต้องใส่เอง', 'อ่านขนาดได้จากข้อความเต็มและเอกสารอ้างอิงด้านล่าง'],
  prescriber: ['ไม่มีขนาดยา คนจ่ายต้องใส่เอง', 'ขนาดเป็นไปตามที่ผู้สั่งใช้ยากำหนด'],
  registered_label: ['ไม่มีขนาดยา คนจ่ายต้องใส่เอง', 'ยังไม่มีเอกสารบอกขนาด ให้ดูจากฉลากที่ขึ้นทะเบียนของยานี้'],
}

export const fieldWords: Record<LabelLineField, string> = { used_for: 'ใช้สำหรับ', dose: 'ขนาด', frequency: 'ความถี่', meal: 'มื้ออาหาร', warning: 'คำเตือน' }

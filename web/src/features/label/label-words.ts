import type { DrugLabel, LabelDoseSource, LabelLineField, NoLabel } from '@/api/api.gen.schemas'

const toFill = 'เติมได้ที่ “แก้ข้อมูลสินค้า”'
export const noLabelWords: Record<NoLabel, string> = {
  not_drug: 'สินค้านี้ไม่ใช่ยา จึงไม่มีฉลากยา',
  kit: 'เป็นยาชุดที่มีหลายส่วนในกล่องเดียว จึงหาฉลากให้ไม่ได้',
  ingredients_unknown: `หาฉลากไม่ได้ เพราะยังไม่รู้ตัวยาครบทุกตัว หรือมีตัวยาที่ไม่อยู่ในทะเบียน ${toFill}`,
  form_unknown: `หาฉลากไม่ได้ เพราะยังไม่รู้รูปแบบยาหรือทางที่ใช้ ${toFill}`,
  strength_unknown: `ยืนยันไม่ได้ว่าฉลากใดตรง เพราะยังไม่รู้ความแรงของตัวยาครบทุกตัว ${toFill}`,
  no_label: 'ฐานกลางไม่มีฉลากที่ตรงทั้งตัวยา รูปแบบ ทางที่ใช้ และความแรงของสินค้านี้',
}

const audiences = { any: 'ไม่ได้แยกผู้ใหญ่กับเด็ก', adult: 'สำหรับผู้ใหญ่', child: 'สำหรับเด็ก' }
const age = (months: number) => [months >= 12 && `${Math.floor(months / 12)} ปี`, months % 12 && `${months % 12} เดือน`].filter(Boolean).join(' ')

/** Whom the label is for. The source may name no age, and that is not the same as for every age. */
export function whoFor({ audience, minAgeMonths: from, maxAgeMonths: below }: Pick<DrugLabel, 'audience' | 'minAgeMonths' | 'maxAgeMonths'>) {
  const ages = [from !== null && `ตั้งแต่ ${age(from)}`, below !== null && `ต่ำกว่า ${age(below)}`].filter(Boolean)
  return `${audiences[audience]} · ${ages.length ? `อายุ${ages.join(' และ')}` : 'ต้นฉบับไม่บอกอายุ'}`
}

/** Why the label has no dose. A document gives one, but not always in the lines that are printed. */
export const noDoseWords: Record<LabelDoseSource, [title: string, text: string]> = {
  document: ['บรรทัดที่พิมพ์ไม่มีขนาดยา', 'ดูขนาดยาในข้อความเต็ม แล้วคนจ่ายใส่เอง'],
  prescriber: ['ไม่มีขนาดยา คนจ่ายต้องใส่เอง', 'ขนาดเป็นไปตามที่ผู้สั่งใช้ยากำหนด'],
  registered_label: ['ไม่มีขนาดยา คนจ่ายต้องใส่เอง', 'ยังไม่มีเอกสารบอกขนาด ให้ดูจากฉลากที่ขึ้นทะเบียนของยานี้'],
}

export const fieldWords: Record<LabelLineField, string> = { used_for: 'ใช้สำหรับ', dose: 'ขนาด', frequency: 'ความถี่', meal: 'มื้ออาหาร', warning: 'คำเตือน' }

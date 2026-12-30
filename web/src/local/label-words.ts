import type { DrugLabel, LabelDoseSource, LabelLineField, NoLabel } from '@/api/api.gen.schemas'

export type { DrugLabel, LabelLineField }

const toFill = 'เติมได้ที่ “แก้ข้อมูลสินค้า”'
const [notLooked, notSure, none] = ['ยังหาฉลากให้สินค้านี้ไม่ได้', 'ยืนยันไม่ได้ว่าฉลากใดตรงกับสินค้านี้', 'ไม่มีฉลากที่ตรงกับสินค้านี้']
/** Why no label is exactly for the product, and what somebody can do about it. Only none says that there is no label. */
export const noLabelWords: Record<NoLabel, [title: string, text: string]> = {
  not_drug: ['สินค้านี้ไม่ใช่ยา จึงไม่มีฉลากยา', 'ถ้าเป็นยา แก้ชนิดสินค้าได้ที่ “แก้ข้อมูลสินค้า”'],
  kit: [notLooked, 'เป็นยาชุดที่มีหลายส่วนในกล่องเดียว ฉลากของฐานกลางเป็นของยาทีละตัว'],
  no_ingredient: [notLooked, 'ข้อมูลสินค้าบอกว่าไม่มีตัวยา ถ้าเป็นยา ใส่ชนิดสินค้าและตัวยาได้ที่ “แก้ข้อมูลสินค้า”'],
  ingredients_unknown: [notLooked, `ยังไม่รู้ตัวยาครบทุกตัว หรือมีตัวยาที่ไม่อยู่ในทะเบียน ${toFill}`],
  form_unknown: [notLooked, `ยังไม่รู้รูปแบบยาหรือทางที่ใช้ หรือทางที่ใช้เป็นแบบอื่นซึ่งฐานกลางไม่มีให้เทียบ · ถ้ายังไม่ได้ใส่ ${toFill}`],
  strength_unknown: [notSure, `ยังไม่รู้ความแรงของตัวยาครบทุกตัว ดูจากกล่องแล้ว${toFill}`],
  strength_not_compared: [notSure, `ฐานกลางมีฉลากของตัวยา รูปแบบ และทางที่ใช้นี้ แต่เทียบความแรงไม่ได้ เพราะฉลากไม่บอกความแรง หรือใช้หน่วยคนละแบบกับสินค้าซึ่งไม่ได้แสดงไว้ · ถ้ากล่องบอกว่าต่อกี่ mL หรือกี่ g แต่ข้อมูลสินค้ายังไม่มี ${toFill}`],
  other_strength: [none, 'ฐานกลางมีแต่ฉลากของความแรงอื่น จึงไม่แสดง · ถ้าความแรงในข้อมูลสินค้าไม่ตรงกับกล่อง แก้ได้ที่ “แก้ข้อมูลสินค้า”'],
  no_label: [none, 'ฐานกลางไม่มีฉลากของตัวยา รูปแบบ และทางที่ใช้นี้ ไม่ว่าความแรงใด'],
}

/** Whether the shop wrote it itself, and a pharmacist accepted it. The others are of the central data. */
export const isOfShop = ({ code }: Pick<DrugLabel, 'code'>) => code.startsWith('OWN-')

/** Whether it does not say for which children it is, so how much and how often may be that of an adult: the till leaves it to a person below 12 years. What the shop wrote does not say why, also when it is for children. */
export const mayBeForAdults = (label: Pick<DrugLabel, 'code' | 'audience' | 'minAgeMonths' | 'maxAgeMonths' | 'lines'>) => label.minAgeMonths === null && label.maxAgeMonths === null
  && (isOfShop(label) || (label.audience === 'any' && label.lines.some(({ field, text }) => (field === 'dose' || field === 'frequency') && text.trim() !== '')))

const audiences = { any: 'ไม่ได้แยกผู้ใหญ่กับเด็ก', adult: 'สำหรับผู้ใหญ่', child: 'สำหรับเด็ก' }
const age = (months: number) => [months >= 12 && `${Math.floor(months / 12)} ปี`, months % 12 && `${months % 12} เดือน`].filter(Boolean).join(' ')

/** Whom the label is for. The source may name no age, and that is not the same as for every age. */
export function whoFor({ code, audience, minAgeMonths: from, maxAgeMonths: below }: Pick<DrugLabel, 'code' | 'audience' | 'minAgeMonths' | 'maxAgeMonths'>) {
  const ages = [from !== null && `ตั้งแต่ ${age(from)}`, below !== null && `ต่ำกว่า ${age(below)}`].filter(Boolean)
  return `${audiences[audience]} · ${ages.length ? `อายุ${ages.join(' และ')}` : isOfShop({ code }) ? 'ร้านไม่ได้ระบุอายุ' : 'ต้นฉบับไม่บอกอายุ'}`
}

/** Where the dose comes from, for who has to fill it in. The whole text of any of them may say one, so nothing here says that there is none. */
export const doseFrom: Record<LabelDoseSource, string> = {
  document: 'ที่มาของขนาดคือเอกสารอ้างอิง',
  prescriber: 'ขนาดเป็นไปตามที่ผู้สั่งใช้ยากำหนด',
  registered_label: 'ขนาดให้ดูจากฉลากที่ขึ้นทะเบียนของยานี้',
}

export const fieldWords: Record<LabelLineField, string> = { used_for: 'ใช้สำหรับ', dose: 'ขนาด', frequency: 'ความถี่', meal: 'มื้ออาหาร', warning: 'คำเตือน' }

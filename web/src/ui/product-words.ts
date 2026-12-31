import type { ProductIngredient } from '@/api/api.gen.schemas'
import { UNKNOWN } from './unknown'

export type Options<Value extends string = string> = [value: Value, text: string][]

/** docs/design/13-central-catalogue.md section 7. */
export const kinds: Options = [
  ['drug', 'ยา'], ['herbal', 'สมุนไพร'], ['medical_supply', 'เวชภัณฑ์และเครื่องมือแพทย์'], ['supplement', 'อาหารเสริม'],
  ['food', 'อาหารและเครื่องดื่ม'], ['cosmetic', 'เครื่องสำอาง'], ['household', 'ของใช้ในบ้าน'], ['other', 'อื่น ๆ'],
]
/** The names in drugref.legal_class. A test compares them. */
export const legalClasses: Options = [
  ['general', 'ไม่เข้าข่ายยาอันตรายหรือยาควบคุมพิเศษ'], ['unknown', 'ต้องดูทะเบียนยา'], ['dangerous', 'ยาอันตราย'], ['special', 'ยาควบคุมพิเศษ'],
  ['psychotropic4', 'วัตถุออกฤทธิ์ประเภท 4'], ['psychotropic3', 'วัตถุออกฤทธิ์ประเภท 3'], ['narcotic3', 'ยาเสพติดให้โทษประเภท 3'],
  ['narcotic5', 'ยาเสพติดให้โทษประเภท 5'], ['psychotropic2', 'วัตถุออกฤทธิ์ประเภท 2'], ['narcotic2', 'ยาเสพติดให้โทษประเภท 2'],
]
/** The names in drugref.dosage_form, for a device without the server. The same test compares them. */
export const dosageForms: Options = [
  ['tablet', 'ยาเม็ด'], ['tablet_mr', 'ยาเม็ดออกฤทธิ์นาน'], ['tablet_ec', 'ยาเม็ดเคลือบลำไส้'], ['tablet_chew', 'ยาเม็ดเคี้ยว'],
  ['tablet_odt', 'ยาเม็ดแตกตัวในปาก'], ['tablet_eff', 'ยาเม็ดฟู่'], ['tablet_disp', 'ยาเม็ดกระจายตัวในน้ำ'], ['capsule', 'ยาแคปซูล'],
  ['capsule_mr', 'ยาแคปซูลออกฤทธิ์นาน'], ['capsule_ec', 'ยาแคปซูลเคลือบลำไส้'], ['oral_liquid', 'ยาน้ำกิน'], ['oral_drops', 'ยาหยดกิน'],
  ['oral_powder', 'ยาผงหรือแกรนูลกิน'], ['gum', 'หมากฝรั่ง'], ['sublingual', 'ยาอมใต้ลิ้น'], ['lozenge', 'ยาอม'], ['gargle', 'ยากลั้วคอหรือบ้วนปาก'],
  ['mouth_paste', 'ยาป้ายปาก'], ['mouth_spray', 'ยาพ่นปากหรือคอ'], ['eye_drops', 'ยาหยอดตา'], ['eye_ointment', 'ยาป้ายตา'], ['ear', 'ยาหยอดหู'],
  ['nasal', 'ยาพ่นหรือหยอดจมูก'], ['inhaler', 'ยาสูด'], ['nebuliser', 'ยาพ่นละออง'], ['vapour', 'ยาสูดดม'], ['cream', 'ครีม'],
  ['ointment', 'ขี้ผึ้ง'], ['gel', 'เจล'], ['lotion', 'โลชั่น'], ['skin_solution', 'ยาน้ำใช้ภายนอก'], ['skin_spray', 'สเปรย์พ่นผิวหนัง'],
  ['skin_powder', 'ผงใช้ภายนอก'], ['skin_paste', 'เพสต์ทาผิวหนัง'], ['shampoo', 'แชมพูยา'], ['plaster', 'พลาสเตอร์ยา'],
  ['patch', 'แผ่นแปะที่ยาเข้าสู่ร่างกาย'], ['vaginal_tablet', 'ยาเม็ดสอดช่องคลอด'], ['vaginal_cream', 'ครีมสอดช่องคลอด'],
  ['suppository', 'ยาเหน็บทวารหนัก'], ['enema', 'ยาสวนทวาร'], ['injection', 'ยาฉีด'],
]

/** 125 mg ต่อ 5 mL, or per one of the base unit. A percentage is no amount in one tube, so it stands alone. */
export function strengthOf({ strength, strengthUnit, perAmount, perUnit }: ProductIngredient, baseUnit: string) {
  if (strength && !perAmount && strengthUnit?.includes('%')) return `${strength} ${strengthUnit}`
  return strength ? `${strength} ${strengthUnit ?? ''} ต่อ ${perAmount ? `${perAmount} ${perUnit ?? ''}` : `1 ${baseUnit}`}` : `ความแรง${UNKNOWN}`
}

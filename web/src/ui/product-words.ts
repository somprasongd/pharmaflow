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

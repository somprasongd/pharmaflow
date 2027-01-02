import { isToSee, type Ask, type Finding, type FoundForPatient, type FoundInteraction, type Gap, type NoDiscount, type OfWarfarin, type OverLimit, type PrescriptionField, type Topic } from '@pharmaflow/rules'
import { askWords } from './sale-words'

// What the gates before payment say, in the words of docs/design/02-flows-rules.md section 1. gate-panel.test.tsx fails when
// the rules give a reason that is not here.

type Words = [title: string, next: string, isNotOfTheCart?: true]
const readBox = 'ดูวันหมดอายุบนกล่องที่หยิบ แล้วใส่ในตะกร้า ส่วนที่ขาดเป็นค้างรับเข้า'
const lookAtBox = 'ดูวันหมดอายุบนกล่องที่หยิบ แล้วกดยืนยันในแผงนี้ ส่วนที่ขาดเป็นค้างรับเข้า'
const compareBox = 'เทียบเลข Lot บนกล่องที่หยิบกับ Lot ที่ห้ามขาย แล้วกดยืนยันในแผงนี้ ส่วนที่ขาดเป็นค้างรับเข้า'
/** Nobody knows the number that is on the box of what is held, so nobody can tell the boxes apart. */
export const nextOfHeld = 'ยืนยันไม่ได้ เพราะกล่องในมืออาจเป็น Lot ที่กักไว้ และระบบไม่ทราบเลข Lot นั้นให้เทียบ ให้คนที่มีสิทธิ์รับเข้าดูเลขบนกล่องที่กัก แล้วใส่ที่ปุ่ม “แก้ Lot” ในหน้า “Lot และวันหมดอายุ” ถ้ารอไม่ได้ ลดจำนวนให้ไม่เกินที่ขายได้ในระบบ หรือเอาสินค้านี้ออกจากบิล'
/** Only whoever sells the bill has a button for it. */
export const nextOfOther = 'ให้คนขายของบิลนี้ดูกล่องที่หยิบ หรือรับช่วงบิลก่อนแล้วดูเอง'
const otherLot = 'หยิบ Lot อื่น แล้วเลือกในตะกร้าใหม่'
const onDuty = 'เภสัชกรใส่ PIN เพื่อลงเวรที่เครื่องนี้ หรือเอายานี้ออกจากบิล'
const ask = 'ถามคนใช้ยาหรือคนที่มาซื้อแทน'
/** The program never says to stop a drug, nor to go on with it (docs/design/02-flows-rules.md section 11). */
const beforeNext = 'และให้เภสัชกรบอกคนใช้ยาว่าต้องถามแพทย์หรือโรงพยาบาลก่อนกินมื้อถัดไป'
const takeOut = 'เอาสินค้านี้ออกจากบิล'
const less = 'ให้ยืนยันส่วนลดนี้ หรือลดให้น้อยลง'
const byPharmacist = 'เอายานี้ออกจากบิล หรือให้เภสัชกรยืนยันพร้อมเหตุผล'
const askPharmacist = 'ถามเภสัชกรก่อนส่งยา'
const seen = 'ดูว่าตั้งใจให้ใช้ด้วยกันหรือไม่'
const manage = 'ทำตามวิธีจัดการที่บอกไว้ ไม่แน่ใจให้ถามเภสัชกร'
const advised = 'ทำตามคำแนะนำของข้อมูล ไม่แน่ใจให้ถามเภสัชกร'
const fillIn = 'ดูตัวยาบนกล่อง และให้เภสัชกรตรวจหรือเติมในรายการสินค้า'
const [normal, getNew] = ['ใช้ราคาปกติ', 'ให้ต่อเน็ตเพื่อรับข้อมูลของสาขาใหม่']

const ofAsk: Record<Ask['why'], Words> = {
  normal_unknown: ['แก้ราคาไว้ แต่ไม่ทราบราคาปกติ', less],
  over_ceiling: ['ส่วนลดเกินเพดานของคนขาย', less],
}
export const reasons: Record<string, Words> = {
  ...ofAsk,
  bill_over_ceiling: ['ส่วนลดรวมทั้งบิลเกินเพดานของคนขาย', less],
  no_total: ['คิดยอดของบิลไม่ได้', 'แก้ราคา จำนวน หรือส่วนลดในตะกร้า'],
  wrong_input: ['อ่านข้อมูลของบิลหรือ Lot ไม่ได้', 'ดูว่าในตะกร้ามีสินค้าและจำนวนครบ'],
  not_for_sale: ['ร้านระงับขาย หรือไม่มีสินค้านี้ในเครื่องแล้ว', takeOut],
  shift_closed: ['ยังไม่เปิดรอบขาย', ''],
  shift_unknown: ['ไม่ทราบว่าเปิดรอบขายแล้วหรือยัง', ''],
  kind_not_known_here: ['โปรแกรมรุ่นนี้ไม่รู้จักชนิดของสินค้านี้', takeOut],
  kind_unknown: ['สินค้ายังไม่ระบุประเภท', 'ระบุประเภท ถ้าเลือก "ไม่ใช่ยา" จะเป็นงานค้างให้ตรวจ'],
  named_like_drug: ['อาจเป็นยา เพราะชื่อ เลขทะเบียน หรือ Barcode ตรงกับฐานยา หรือยังไม่ได้เทียบ', 'ให้เภสัชกรเลือกประเภท'],
  waits_for_pharmacist: ['ยังรอเภสัชกรตรวจสินค้านี้', 'ให้เภสัชกรตรวจ หรือเอาออกจากบิล'],
  class_unknown: ['ยานี้ยังไม่ทราบประเภทตามกฎหมาย', 'ให้เภสัชกรระบุประเภท หรือเอาออกจากบิล'],
  class_without_rule: ['โปรแกรมยังไม่มีกติกาขายของประเภทนี้', takeOut],
  duty_unknown: ['ไม่ทราบว่ามีเภสัชกรลงเวรที่เครื่องนี้หรือไม่', onDuty],
  nobody_on_duty: ['ไม่มีเภสัชกรลงเวรที่เครื่องนี้', onDuty],
  posts_unknown: ['ไม่ทราบว่าเภสัชกรที่ลงเวรมีหน้าที่ที่สาขานี้หรือไม่', onDuty],
  nobody_in_charge_on_duty: ['เภสัชกรที่ลงเวรไม่ใช่ผู้มีหน้าที่ปฏิบัติการของสาขานี้', onDuty],
  needs_pharmacist: ['ยาอันตราย ยาควบคุมพิเศษ หรือยาที่ยังไม่ทราบประเภท ต้องให้เภสัชกรยืนยัน', 'เภสัชกรใส่ PIN'],
  pin_too_old: ['ยังไม่ได้ใส่ PIN หรือเกิน 30 นาทีจาก PIN ครั้งล่าสุด', 'เภสัชกรใส่ PIN'],
  quantity_wrong: ['จำนวนใช้ไม่ได้', 'แก้จำนวนในตะกร้า'],
  picked_wrong: ['Lot ที่บอกว่าหยิบไม่ตรงกับจำนวนที่ขาย', 'เลือก Lot ในตะกร้าใหม่'],
  picked_lot_held: ['Lot ที่บอกว่าหยิบถูกกักไว้', otherLot],
  picked_lot_expired: ['Lot ที่บอกว่าหยิบหมดอายุแล้ว', otherLot],
  picked_lot_of_another_product: ['Lot ที่บอกว่าหยิบเป็นของสินค้าอื่น', otherLot],
  picked_lot_not_here: ['ไม่พบ Lot ที่บอกว่าหยิบในเครื่องนี้', readBox],
  picked_lot_wrong: ['ข้อมูลของ Lot ที่บอกว่าหยิบผิด', readBox],
  picked_lot_empty: ['ในระบบ Lot ที่บอกว่าหยิบไม่เหลือแล้ว', readBox],
  new_lot_expired: ['วันบนกล่องหมดอายุแล้ว หรือไม่ใช่วันที่ที่มีจริง', 'หยิบกล่องที่ยังไม่หมดอายุ แล้วใส่วันบนกล่องใหม่'],
  short: ['ของไม่พอ', 'ส่วนที่ขาดเป็นค้างรับเข้า'],
  short_some_held: ['ของไม่พอ และมี Lot ที่กักไว้', compareBox],
  short_some_expired: ['ของไม่พอ และในระบบมี Lot หมดอายุ', lookAtBox],
  short_some_lot_wrong: ['ของไม่พอ และมี Lot ที่ข้อมูลผิด', lookAtBox],
  lot_day_unknown: ['ไม่ทราบวันหมดอายุของ Lot ที่จะตัด', 'ดูวันบนกล่องก่อนส่งให้ลูกค้า'],
  below_cost: ['ขายต่ำกว่าทุน', 'ดูราคาอีกครั้งก่อนรับเงิน'],
  cost_unknown: ['ไม่ทราบต้นทุน จึงไม่ทราบว่าขายต่ำกว่าทุนหรือไม่', ''],
  price_unknown: ['ไม่ทราบราคาขาย จึงไม่ทราบว่าขายต่ำกว่าทุนหรือไม่', ''],
  history_incomplete: ['ซักประวัติยังไม่ครบ จึงตรวจยาในบิลกับเรื่องเหล่านี้ไม่ได้', `${ask} ไม่ได้คำตอบก็ขายต่อได้`],
  file_unknown: ['ตรวจกับแฟ้มไม่ได้หรือได้ไม่ครบ', `${ask} ไม่ได้คำตอบก็ขายต่อได้`],
  no_drug_data: ['เครื่องนี้ไม่มีข้อมูลตัวยา จึงตรวจแพ้ยา ยาซ้ำ ยาตีกัน และคำเตือนตามคนใช้ยาไม่ได้', getNew],
  not_in_drug_data: ['สินค้านี้ไม่อยู่ในข้อมูลตัวยาของเครื่องนี้ จึงตรวจแพ้ยา ยาซ้ำ ยาตีกัน และคำเตือนตามคนใช้ยาไม่ได้', getNew],
  ingredients_unknown: ['ไม่ทราบตัวยาของสินค้านี้ จึงตรวจแพ้ยา ยาซ้ำ ยาตีกัน และคำเตือนตามคนใช้ยาไม่ได้', fillIn],
  ingredients_partial: ['ทราบตัวยาของสินค้านี้ไม่ครบ จึงตรวจแพ้ยา ยาซ้ำ ยาตีกัน และคำเตือนตามคนใช้ยาได้ไม่ครบ', fillIn],
  ingredients_unchecked: ['ตัวยาของสินค้านี้ยังไม่ตรวจ จึงไม่แน่ว่าไม่มีตัวยาที่คนใช้ยาบอกว่าแพ้', fillIn],
  allergy: ['มีตัวยาที่คนใช้ยาบอกว่าแพ้', byPharmacist],
  allergy_topic: ['มีตัวยาที่ข้อมูลยาให้เลี่ยง เพราะเรื่องที่คนใช้ยาบอกว่าแพ้', byPharmacist],
  allergy_topic_unchecked: ['ยังไม่ตรวจ: มีตัวยาที่ข้อมูลยาให้เลี่ยง เพราะเรื่องที่คนใช้ยาบอกว่าแพ้', askPharmacist],
  allergy_unmatched: ['คนใช้ยาบอกว่าแพ้ยา แต่จับคู่กับตัวยาไม่ได้ จึงอาจแพ้ยาในบิลนี้', `ถามชื่อยาที่แพ้ให้ชัด ${byPharmacist}`],
  cross_allergy_unknown: ['ไม่มีข้อมูลว่าคนใช้ยาอาจแพ้ข้ามมาถึงตัวยาอื่นหรือไม่', askPharmacist],
  allergy_no_warnings: ['ยังไม่มีข้อมูลยาที่ต้องเลี่ยงของเรื่องที่คนใช้ยาบอกว่าแพ้', askPharmacist],
  allergy_no_sources: ['ยังไม่มีเอกสารเรื่องแพ้ยาของตัวยานี้', askPharmacist],
  allergy_area_unknown: ['ไม่ทราบว่ายานี้ไปถึงส่วนใดของร่างกาย จึงตรวจแพ้ยาได้ไม่ครบ', askPharmacist],
  allergy_other_area: ['มีคำเตือนแพ้ยาของตัวยานี้ แต่เป็นของยารูปแบบอื่น จึงตรวจแพ้ยาได้ไม่ครบ', askPharmacist],
  allergy_not_covered: ['มีเอกสารเรื่องแพ้ยาของตัวยานี้ แต่ข้อมูลในโปรแกรมยังไม่ครบ', askPharmacist],
  duplicate_in_bill: ['สินค้าคนละตัวในบิลมีตัวยาเดียวกัน', seen],
  duplicate_with_medicine: ['มีตัวยาเดียวกับยาที่คนใช้ยากินอยู่', seen],
  same_group: ['มีตัวยาที่บอกได้แค่ชื่อกลุ่ม จึงไม่ทราบว่าซ้ำกันหรือซ้ำกับยาที่กินอยู่หรือไม่', askPharmacist],
  interaction_stop: ['คู่ยาที่ข้อมูลยาห้ามใช้ร่วมกัน', byPharmacist],
  interaction_stop_unchecked: ['ยังไม่ตรวจ: คู่ยาที่ข้อมูลยาห้ามใช้ร่วมกัน', askPharmacist],
  interaction_avoid: ['คู่ยาที่ข้อมูลยาให้เลี่ยงใช้ร่วมกัน', askPharmacist],
  interaction_level_unknown: ['คู่ยาที่ข้อมูลยาบอกว่าตีกัน แต่โปรแกรมรุ่นนี้ไม่รู้จักระดับ ให้ถือว่าต้องเลี่ยง', askPharmacist],
  interaction_caution: ['คู่ยาที่ข้อมูลยาให้ระวังเมื่อใช้ร่วมกัน', manage],
  interaction_separate: ['คู่ยาที่ข้อมูลยาให้ใช้ห่างกัน', manage],
  interaction_inform: ['คู่ยาที่ข้อมูลยามีเรื่องให้รู้เมื่อใช้ร่วมกัน', manage],
  interaction_no_data: ['เครื่องนี้ไม่มีข้อมูลยาตีกัน จึงตรวจยาตีกันไม่ได้', askPharmacist],
  interaction_no_sources: ['ยังไม่มีเอกสารเรื่องยาตีกันของตัวยาบางตัวที่ใช้ร่วมกัน จึงตรวจยาตีกันได้ไม่ครบ', askPharmacist],
  interaction_not_covered: ['เอกสารบอกว่าตัวยาบางตัวตีกับยาอื่นได้ แต่ข้อมูลในโปรแกรมยังไม่ครบทุกคู่', askPharmacist],
  interaction_other_area: ['มีข้อมูลยาตีกันของคู่นี้ แต่เป็นของยารูปแบบอื่น จึงตรวจยาตีกันได้ไม่ครบ', askPharmacist],
  interaction_area_unknown: ['ไม่ทราบว่ายานี้ไปถึงส่วนใดของร่างกาย จึงไม่แน่ว่ายาตีกันที่พบใช้กับยานี้', askPharmacist],
  interaction_medicine_unmatched: ['จับคู่ยาที่กินอยู่กับตัวยาไม่ได้ จึงตรวจยาตีกันกับยานั้นไม่ได้', `ถามชื่อยาที่กินอยู่ให้ชัด และ${askPharmacist}`],
  interaction_medicine_unknown: ['ยังไม่ได้ถาม หรือไม่ทราบยาที่กินอยู่ จึงตรวจยาตีกันกับยานั้นไม่ได้', `${ask} ไม่ได้คำตอบก็ขายต่อได้`],
  interaction_unreadable: ['อ่านข้อมูลยาตีกันบางส่วนในเครื่องนี้ไม่ได้ จึงตรวจยาตีกันได้ไม่ครบ', askPharmacist],
  patient_stop: ['ยาที่ข้อมูลยาห้ามใช้ ตามคำตอบของคนใช้ยา', byPharmacist],
  patient_stop_unchecked: ['ยังไม่ตรวจ: ยาที่ข้อมูลยาห้ามใช้ ตามคำตอบของคนใช้ยา', askPharmacist],
  patient_avoid: ['ยาที่ข้อมูลยาให้เลี่ยง ตามคำตอบของคนใช้ยา', askPharmacist],
  patient_level_unknown: ['ยาที่ข้อมูลยาเตือน ตามคำตอบของคนใช้ยา แต่โปรแกรมรุ่นนี้ไม่รู้จักระดับ ให้ถือว่าต้องเลี่ยง', askPharmacist],
  patient_caution: ['ยาที่ข้อมูลยาให้ระวัง ตามคำตอบของคนใช้ยา', advised],
  patient_inform: ['ยาที่ข้อมูลยามีเรื่องให้รู้ ตามคำตอบของคนใช้ยา', advised],
  patient_fertile: ['ยาที่มีคำเตือนของผู้ที่อาจตั้งครรภ์', 'ถ้าคนใช้ยาอาจตั้งครรภ์ ให้ถามเภสัชกรก่อนส่งยา'],
  patient_ask: ['ยาในบิลมีคำเตือนเรื่องที่ยังไม่ทราบคำตอบ', `${ask} ไม่ได้คำตอบก็ขายต่อได้`],
  patient_no_data: ['เครื่องนี้ไม่มีข้อมูลคำเตือนตามคนใช้ยา', askPharmacist],
  patient_no_warnings: ['ข้อมูลยายังไม่มีคำเตือนของเรื่องที่คนใช้ยาตอบ', askPharmacist],
  patient_no_sources: ['ตัวยาบางตัวยังไม่มีเอกสาร', askPharmacist],
  patient_area_unknown: ['ไม่ทราบว่ายาไปถึงส่วนใดของร่างกาย', askPharmacist],
  patient_other_area: ['มีคำเตือนที่เป็นของยารูปแบบอื่น', askPharmacist],
  patient_not_covered: ['เอกสารพูดถึงตัวยา แต่ข้อมูลในโปรแกรมยังไม่ครบ', askPharmacist],
  patient_no_question: ['มีคำเตือนในเรื่องที่หน้าขายยังไม่มีช่องถาม เช่น ผลตรวจยีน', askPharmacist],
  patient_unknown: ['มีเรื่องของคนใช้ยาที่ยังไม่ได้ถาม ไม่ทราบ หรือเทียบกับข้อมูลยาไม่ได้', askPharmacist],
  no_receiver: ['ยังไม่มีชื่อผู้รับยา', 'ถามชื่อคนใช้ยาแล้วใส่ในบิล หรือใส่ตอนพิมพ์ฉลาก ไม่ใส่ก็ได้'],
  no_buyer: ['ซื้อแทน แต่ยังไม่มีชื่อผู้ซื้อ', 'ถามชื่อคนที่มาซื้อแล้วใส่ในบิล เพื่อลงบัญชี ขย. ไม่ใส่ก็ได้ และเป็นงานค้างให้เติม'],
  no_prescription: ['ยาควบคุมพิเศษต้องมีใบสั่งยา', 'ใส่ใบสั่งยาตามใบสั่งตัวจริง หรือเอายานี้ออกจากบิล', true],
  not_on_prescription: ['ยาควบคุมพิเศษนี้ไม่อยู่ในใบสั่งยาของบิล', 'ดูใบสั่งตัวจริง ถ้ามียานี้ให้เลือกในใบสั่งของบิล ถ้าไม่มีให้เอายานี้ออกจากบิล', true],
  no_prescriber: ['ใบสั่งยาขาดเรื่องผู้สั่ง จึงยังขายยาควบคุมพิเศษไม่ได้', 'ดูใบสั่งตัวจริงแล้วเติมในใบสั่งของบิล หรือเอายานี้ออกจากบิล', true],
  prescriber_not_allowed: ['ยาควบคุมพิเศษต้องมีใบสั่งของแพทย์ ทันตแพทย์ หรือสัตวแพทย์ชั้นหนึ่ง', 'ดูวิชาชีพในใบสั่งตัวจริง ถ้าไม่ใช่สามวิชาชีพนี้ให้เอายานี้ออกจากบิล', true],
  prescription_incomplete: ['ใบสั่งยายังขาดช่อง', 'ดูใบสั่งตัวจริงหรือถามลูกค้า แล้วเติมในใบสั่งของบิล ไม่รู้ก็ขายต่อได้'],
  tramadol_not_sold: ['ร้านนี้ตั้งไว้ว่าไม่ขายทรามาดอล', 'เอายานี้ออกจากบิล'],
  tramadol_not_ready: ['เครื่องนี้ยังขายยาที่มีทรามาดอลไม่ได้', 'เอายานี้ออกจากบิล'],
  tramadol_unknown: ['ตรวจไม่ได้ว่ายานี้มีทรามาดอล วาร์ฟาริน หรือตัวยาที่จำกัดจำนวนหรือไม่', 'ให้เภสัชกรดูตัวยาบนกล่อง ถ้ามีทรามาดอลหรือวาร์ฟาริน ให้เอายานี้ออกจากบิล ถ้ามีเดกซ์โตรเมธอร์แฟนหรือเป็นยาน้ำแก้แพ้ ให้เภสัชกรนับจำนวนเอง เพราะเครื่องอาจนับไม่ครบ'],
  regulated_no_data: ['เครื่องนี้ไม่มีข้อมูลตัวยา จึงตรวจไม่ได้ว่ายานี้มีทรามาดอล วาร์ฟาริน หรือตัวยาที่จำกัดจำนวนหรือไม่', 'ให้ต่อเน็ตเพื่อรับข้อมูลยา ระหว่างนี้ให้เภสัชกรดูตัวยาบนกล่อง'],
  over_limit: ['เกินจำนวนที่กฎหมายให้ขายต่อคนต่อครั้ง', 'ลดจำนวนในตะกร้าตามที่บอก'],
  limit_form_unknown: ['ยานี้มีตัวยาที่กฎหมายจำกัดจำนวน แต่ไม่ทราบรูปแบบยา จึงนับไม่ได้', 'ให้เภสัชกรเติมรูปแบบยาในรายการสินค้า หรือเอายานี้ออกจากบิล', true],
  limit_unit_unknown: ['กฎหมายจำกัดจำนวนเม็ดของยานี้ แต่หน่วยฐานไม่ใช่เม็ดหรือแคปซูล จึงนับไม่ได้', 'ให้เภสัชกรแก้หน่วยฐานในรายการสินค้าเป็นเม็ดหรือแคปซูล ถ้าแก้ไม่ได้ให้เพิ่มเป็นสินค้าใหม่ หรือเอายานี้ออกจากบิล', true],
  limit_form_uncountable: ['ยานี้มีตัวยาที่กฎหมายจำกัดจำนวน แต่เครื่องนี้ยังนับยารูปแบบนี้ไม่ได้', 'เอายานี้ออกจากบิล'],
  limit_liquid_uncountable: ['กฎหมายจำกัดจำนวนขวดและมิลลิลิตรของยาน้ำนี้ แต่ไม่ทราบมิลลิลิตรต่อขวด หรือหน่วยฐานไม่ใช่ขวด จึงนับไม่ได้', 'ให้เภสัชกรใส่มิลลิลิตรต่อขวดในรายการสินค้า และดูว่าหน่วยฐานเป็นขวด ถ้าแก้หน่วยฐานไม่ได้ให้เพิ่มเป็นสินค้าใหม่ หรือเอายานี้ออกจากบิล', true],
  limit_earlier_unchecked: ['ยังไม่ได้ดูว่าซื้อยาที่จำกัดจำนวนกลุ่มนี้ไปแล้วในวันนี้หรือไม่', ''],
  // Others see these too: which medicine it is and what was answered are behind a button (warfarinWords).
  warfarin_hospital: ['คนใช้ยามีเรื่องที่ต้องส่งโรงพยาบาลทันที', `ส่งโรงพยาบาลทันที ${beforeNext}`],
  warfarin_doctor: ['คนใช้ยามีเรื่องที่ต้องติดต่อแพทย์วันนี้', `ติดต่อแพทย์วันนี้ ${beforeNext}`],
  warfarin_not_asked: ['ยังไม่ได้ถามเรื่องที่ต้องถาม เพราะยาที่คนใช้ยากินอยู่', `${ask} แล้วใส่ในกล่องซักประวัติ`],
  warfarin_unknown: ['ตรวจไม่ได้ เพราะไม่ทราบคำตอบเรื่องที่ต้องถาม จากยาที่คนใช้ยากินอยู่', 'ถามอีกครั้งถ้าทำได้ และบอกเภสัชกร'],
  warfarin_review: ['ให้เภสัชกรดูยาทุกตัวในบิล เพราะยาที่คนใช้ยากินอยู่', ''],
  not_built: ['โปรแกรมยังไม่มีกติกาของเรื่องเหล่านี้', takeOut],
}

/** Of a reason that has more than one cause: what it is, and what helps. */
export type Cause = NoDiscount | 'no_price' | 'line_unreadable' | 'off_too_large' | 'too_large' | 'nothing_to_lower' | 'ceiling_unreadable' | 'total_too_large' | 'empty' | 'bill_unreadable' | 'day_or_lots_unreadable' | 'on_credit' | 'no_place' | 'old_server' | 'not_covered'
const causes: Record<Cause, Words> = {
  drug: ['คิดยอดไม่ได้: ร้านไม่ได้เปิดส่วนลดรายการของยา', normal],
  infant_formula: ['คิดยอดไม่ได้: นมผงทารกลดราคาไม่ได้', normal],
  infant_formula_unknown: ['คิดยอดไม่ได้: ไม่ทราบว่าเป็นนมผงทารกหรือไม่ จึงลดราคาไม่ได้', normal],
  no_price: ['คิดยอดไม่ได้: หน่วยนี้ไม่มีราคาขาย', 'เลือกหน่วยอื่นที่มีราคา หรือเอาสินค้านี้ออกจากบิล'],
  line_unreadable: ['คิดยอดไม่ได้: อ่านราคาหรือข้อมูลของสินค้านี้ในเครื่องไม่ได้', takeOut],
  off_too_large: ['คิดยอดไม่ได้: ส่วนลดของบรรทัดไม่น้อยกว่ายอดของบรรทัด', 'แก้ส่วนลดของบรรทัดให้น้อยลง หรือใช้ราคาปกติ'],
  too_large: ['คิดยอดไม่ได้: ส่วนลดท้ายบิลมากเกินไป', 'ลดส่วนลดท้ายบิลให้ไม่เกินยอดนี้'],
  nothing_to_lower: ['คิดยอดไม่ได้: บิลนี้ไม่มีรายการที่ลดท้ายบิลได้', 'เอาส่วนลดท้ายบิลออก'],
  ceiling_unreadable: ['คิดยอดไม่ได้: อ่านเพดานส่วนลดของคนขาย หรือส่วนลดท้ายบิลไม่ได้', `เอาส่วนลดท้ายบิลออก ถ้ายังไม่หาย ${getNew}`, true],
  total_too_large: ['ยอดของบิลมากเกินที่โปรแกรมคิดได้', 'ลดจำนวน หรือแยกเป็นหลายบิล'],
  empty: ['ยังไม่มีสินค้าในบิล', 'ใส่สินค้าในตะกร้า'],
  bill_unreadable: ['อ่านข้อมูลของบิลไม่ได้', 'เริ่มบิลใหม่', true],
  day_or_lots_unreadable: ['อ่านวันของเครื่องหรือรายการ Lot ไม่ได้', `ตั้งวันและเวลาของเครื่องนี้ให้ถูก ถ้าถูกแล้ว ${getNew}`, true],
  on_credit: [reasons.not_built![0], 'ไม่ขายบิลนี้เป็น Credit', true],
  old_server: ['ยาควบคุมพิเศษต้องมีใบสั่งยา และเซิร์ฟเวอร์ยังรับใบสั่งยาไม่ได้', 'เอายานี้ออกจากบิล และแจ้งผู้ดูแลร้านให้อัปเดตเซิร์ฟเวอร์'],
  not_covered: reasons.not_on_prescription!,
  no_place: ['ติดเรื่องที่ต้องให้เภสัชกรยืนยัน แต่โปรแกรมยังไม่มีที่ให้กด', takeOut],
}

const limited: Record<OverLimit['of'], string> = { dextromethorphan: 'เดกซ์โตรเมธอร์แฟน', antihistamine: 'ยาแก้แพ้ในบัญชีของประกาศ' }
/** How much there is, how much too much, and what may stay. */
export function limitWords({ of, count, most, liquid }: OverLimit): string[] {
  const [n, tooMany] = [(x: number) => x.toLocaleString('en-US'), Math.max(0, count - most)]
  if (!liquid) return [`ยาเม็ดหรือแคปซูลที่มี${limited[of]}: รวม ${n(count)} เม็ด เกิน ${n(tooMany)} เม็ด`, `ลดให้เหลือรวมไม่เกิน ${n(most)} เม็ด`]
  const over = [...(tooMany ? [`${n(tooMany)} ขวด`] : []), ...(liquid.ml > liquid.mostMl ? [`${n(liquid.ml - liquid.mostMl)} มล.`] : [])]
  return [`ยาน้ำที่มี${limited[of]}: รวม ${n(count)} ขวด ${n(liquid.ml)} มล. เกิน ${over.join(' และ ')}`, `ลดให้เหลือไม่เกิน ${n(most)} ขวด และรวมไม่เกิน ${n(liquid.mostMl)} มล.`]
}

const lackWords: Record<PrescriptionField, string> = { prescriberName: 'ชื่อผู้สั่ง', prescriberProfession: 'วิชาชีพผู้สั่ง', prescriberPlace: 'ที่อยู่หรือที่ทำงานผู้สั่ง', patientName: 'ชื่อผู้ป่วย', patientAge: 'อายุผู้ป่วย', patientAddress: 'ที่อยู่ผู้ป่วย', prescriptionNo: 'เลขใบสั่ง' }
export const lacksWords = (lacks: readonly PrescriptionField[]) => `ขาด: ${lacks.map((field) => lackWords[field]).join(' · ')}`

/** An INR of 250 hundredths is 2.5. */
export const inrText = (hundredths: number) => (hundredths / 100).toFixed(hundredths % 10 ? 2 : 1)
export const warfarinAsked = { bleeding: 'มีเลือดออกหรือไม่', headInjury: 'ศีรษะกระแทกหรือไม่', inr: 'ผล INR ล่าสุด' }
const answerWords = { yes: 'มี', none: 'ไม่มี', unknown: 'ไม่ทราบ', not_asked: 'ยังไม่ได้ถาม' }
/** Only for whoever asks: which medicine it is, and what was answered. */
export const warfarinWords = ({ bleeding, headInjury, inr }: OfWarfarin, isSure: boolean) => [
  isSure ? takenWords([{ name: 'Warfarin' }]) : 'ยาที่กินอยู่อาจเป็น Warfarin',
  `${warfarinAsked.bleeding}: ${answerWords[bleeding]}`, `${warfarinAsked.headInjury}: ${answerWords[headInjury]}`,
  `${warfarinAsked.inr}: ${inr.is === 'yes' ? `${inrText(inr.hundredths)} · ไม่ทราบวันตรวจและช่วงที่แพทย์กำหนด เทียบไม่ได้` : answerWords[inr.is]}`,
]
export const takenWords = (its: readonly { name: string }[]) => `ยาที่กินอยู่: ${its.map(({ name }) => name).join(' · ')}`
/** The drugs, and what the data say of them. Others see this screen too, so behind has what would name what the person takes, and what the data say when
 *  the bill alone does not tell it: their words may name it. */
export function interactionWords({ inBill, other, from, taken = [], effect, management, applies }: FoundInteraction): { lines: string[]; behind: string[] } {
  const isOfBill = from.includes('bill')
  const said = [...(effect ? [`ผล: ${effect}`] : []), ...(management ? [`วิธีจัดการ: ${management}`] : []), ...(applies ? [`ข้อมูลนี้ใช้กับ: ${applies}`] : [])]
  return {
    lines: [`ตัวยา: ${inBill.name} กับ${isOfBill ? ` ${other.name}${taken.length ? ' และตีกับยาที่คนใช้ยากินอยู่ด้วย' : ''}` : 'ยาที่คนใช้ยากินอยู่'}`, ...(isOfBill ? said : [])],
    behind: [...(taken.length ? [takenWords(taken)] : []), ...(isOfBill ? [] : said)],
  }
}
const ageOf = (months: number) => (months % 12 ? `${months} เดือน` : `${months / 12} ปี`)
/** What the data say of who takes the drug. All of it but the drug tells what that person answered, so it is behind, but for what is said to anybody who may become pregnant. */
export function patientWords({ topic, message, advice, ages, trimesters, ingredients }: FoundForPatient, isOfAnswer: boolean): { lines: string[]; behind: string[] } {
  const range = ages && [ages.from !== null && `ตั้งแต่ ${ageOf(ages.from)}`, ages.below !== null && `ต่ำกว่า ${ageOf(ages.below)}`].filter(Boolean).join(' และ')
  const said = [...(isOfAnswer ? [`เรื่อง: ${topic}`] : []), ...(range ? [`ใช้กับอายุ: ${range}`] : []), ...(trimesters ? [`ใช้กับไตรมาสที่: ${trimesters.join(', ')} (หน้าขายไม่ได้ถามไตรมาส)`] : []), `ผล: ${message}`, `คำแนะนำ: ${advice}`]
  const drugs = `ตัวยา: ${ingredients.map(({ name }) => name).join(' · ')}`
  return isOfAnswer ? { lines: [drugs], behind: said } : { lines: [drugs, ...said], behind: [] }
}
export const patientGapsTitle = 'ตรวจคำเตือนเรื่องอายุ โรค หรือภาวะของคนใช้ยาได้ไม่ครบ'

/** Nearly every bill has them, and one drug may have twenty: one line, and all of them behind it. */
export const notCoveredTitle = (all: readonly string[]) => `ข้อมูลยาตีกันยังไม่ครบทุกคู่${all.length ? ` · ${all.length} ข้อ` : ''}`

/** What a gate is about, for those that the program does not check yet. */
export const topics: Record<number, string> = {
  13: 'วงเงิน Credit',
  16: 'ทรามาดอล: เลขบัตร อายุ และจำนวนในใบสั่ง', 17: 'ทรามาดอล: อายุผู้ซื้อ', 18: 'ทรามาดอลสูตรผสม: จำนวนต่อครั้งการรักษา', 19: 'ทรามาดอลสูตรเดี่ยว: จำนวนเทียบกับใบสั่ง',
  20: 'ทรามาดอล: ลูกค้าเป็นคลินิกหรือร้านอื่น', 21: 'ทรามาดอลสูตรเดี่ยว: เกิน 20 เม็ดตามใบสั่ง', 22: 'ทรามาดอล: คนเดียวกันซื้อใน 7 วันที่ผ่านมา', 23: 'ทรามาดอล: หน่วยหนึ่งมีกี่เม็ด',
  24: 'INR และอาการของคนใช้วาร์ฟาริน', 27: 'ทรามาดอลสูตรเดี่ยว: วิชาชีพของผู้สั่ง',
}

export const topicsAsked: Record<Topic, string> = { age: 'อายุ', allergies: 'แพ้ยา', conditions: 'โรคหรือภาวะ', g6pd: 'พร่อง G6PD', pregnancy: 'ตั้งครรภ์', breastfeeding: 'ให้นม', medicines: 'ยาที่กินอยู่' }
export const gapWords: Record<Gap['why'], string> = { not_asked: 'ยังไม่ได้ถาม', unknown: 'ไม่ทราบหรือไม่ตอบ', unmatched: 'มีคำตอบที่เครื่องนี้เทียบกับข้อมูลยาไม่ได้' }

/** docs/design/03-screens-permissions.md section 3: whoever may set the class of a drug, in charge of this shop or not. */
const ofKinds = 'เภสัชกรที่มีสิทธิ์กำหนดประเภทยา ไม่ต้องลงเวรที่สาขานี้'
/** For the gates 3 and 4, a pharmacist is one of this shop. */
const who: Record<string, string> = {
  seller: 'คนขายทำได้', pharmacist: 'ต้องเป็นเภสัชกรผู้มีหน้าที่ปฏิบัติการของสาขานี้ หรือผู้แทนที่แจ้งแล้ว',
  owner_or_pharmacist: 'เจ้าของหรือเภสัชกรยืนยันได้', nobody: 'ข้ามไม่ได้ ต้องแก้ตะกร้า',
}

export type Group = 'blocked' | 'changed' | 'waits' | 'unknown' | 'warning'

/** Those that wait for a person in the document. The rules take an approval for no others (whatStops), and do not say so themselves. */
const approvable: unknown[] = [4, 6, 7, 8, 15]

/** isOpen: nobody approved it. An outcome that is not known here blocks. */
export function wordsOf({ gate, outcome, because, by }: Finding, isOpen: boolean, cause?: Cause): { group: Group; title: string; next: string; who: string } {
  const isDiscount = gate === 15 && outcome === 'warning'
  const isApproved = (outcome === 'blocked' || isDiscount) && !isOpen
  const group = isApproved || outcome === 'warning' ? 'warning' : outcome === 'unknown' ? 'unknown' : approvable.includes(gate) ? 'waits' : 'blocked'
  const [title, next, isNotOfTheCart] = cause ? causes[cause] : because === 'kind_unknown' && by === 'pharmacist' ? [reasons.kind_unknown![0], reasons.named_like_drug![1]] : Object.hasOwn(reasons, because) ? reasons[because]! : [`ข้อที่หน้านี้ยังไม่มีคำอธิบาย (${because}${gate === null ? '' : ` ด่าน ${gate}`})`, 'แจ้งผู้ดูแลโปรแกรมพร้อมรหัสนี้']
  // A pharmacist still has to say it to the person.
  if (isApproved) return { group, title, next: because.startsWith('warfarin_') ? next : '', who: 'มีคนยืนยันข้อนี้ของบิลนี้แล้ว' }
  if (isDiscount) return { group, title, next: '', who: askWords(false) }
  if (outcome === 'warning' || by === null) return { group, title, next: [readBox, lookAtBox, compareBox].includes(next) ? reasons.short![1] : because === 'allergy_unmatched' ? `ถามชื่อยาที่แพ้ให้ชัด และ${askPharmacist}` : because === 'interaction_stop' || because === 'patient_stop' ? askPharmacist : because === 'not_built' ? '' : next, who: isToSee({ gate, outcome, because, by, lines: [] }) ? 'รับทราบพร้อมการรับเงิน' : 'ขายต่อได้' }
  if (isNotOfTheCart) return { group, title, next, who: 'ข้ามไม่ได้' }
  return { group, title, next, who: (gate === 2 && by === 'pharmacist' ? ofKinds : who[by]) ?? `ไม่ทราบว่าใครทำได้ (${by})` }
}

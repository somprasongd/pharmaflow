import { plainText } from './answers'
import { UNKNOWN } from './unknown'

// What the fields of a prescription are called, at the till and in the bill (test/scenarios/POS-07.md), in the order in which both show them.

export const paperNames = {
  prescriberName: 'ชื่อผู้สั่งยา', prescriberProfession: 'วิชาชีพผู้สั่ง', prescriptionNo: 'เลขใบสั่ง',
  patientName: 'ชื่อผู้ป่วย', patientYears: 'อายุ (ปี)', patientMonths: 'เดือน', patientAddress: 'ที่อยู่ผู้ป่วย', prescriberPlace: 'ที่อยู่หรือที่ทำงานผู้สั่ง',
}
/** What somebody typed in a field of it. Empty: nobody knows, also when they wrote so. */
export const knownOf = (typed: string) => ([UNKNOWN, 'ไม่รู้'].includes(plainText(typed)) ? '' : typed.trim())
/** In place of the number: it is no number, and the program never decides by itself that the paper has none. */
export const saysNone = (typed: string) => ['ไม่มี', 'ไม่มีเลข'].includes(plainText(typed))
/** Those that the program keeps. */
export const professions: [code: string, word: string][] = [['physician', 'แพทย์'], ['dentist', 'ทันตแพทย์'], ['veterinarian', 'สัตวแพทย์']]

// What the fields of a prescription are called, at the till and in the bill (test/scenarios/POS-07.md), in the order in which both show them.

export const paperNames = {
  prescriberName: 'ชื่อผู้สั่งยา', prescriberProfession: 'วิชาชีพผู้สั่ง', prescriptionNo: 'เลขใบสั่ง',
  patientName: 'ชื่อผู้ป่วย', patientYears: 'อายุ (ปี)', patientMonths: 'เดือน', patientAddress: 'ที่อยู่ผู้ป่วย', prescriberPlace: 'ที่อยู่หรือที่ทำงานผู้สั่ง',
}
/** Those that the program keeps. */
export const professions: [code: string, word: string][] = [['physician', 'แพทย์'], ['dentist', 'ทันตแพทย์'], ['veterinarian', 'สัตวแพทย์']]

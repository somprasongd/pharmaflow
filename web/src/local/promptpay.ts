// What a QR of PromptPay says, made here so that it also works without the server (test/scenarios/PAY-02.md, S20). In the form of EMVCo for
// a code that the shop shows. Which part each kind of number is in: docs/design/06-offline-printing.md. The text has the whole number in it,
// so it goes into no bill, log or text of an error.

const part = (id: string, value: string) => `${id}${`${value.length}`.padStart(2, '0')}${value}`

/** 01: a mobile phone, with the code of the country. 02: a tax or ID number. 03: an e-wallet. Null: none of them. */
function receiver(promptpayId: string) {
  if (/^0\d{9}$/.test(promptpayId)) return part('01', `0066${promptpayId.slice(1)}`)
  return /^\d{13}$/.test(promptpayId) ? part('02', promptpayId) : /^\d{15}$/.test(promptpayId) ? part('03', promptpayId) : null
}
export const isPromptPayId = (promptpayId: string) => receiver(promptpayId) !== null

/** CRC-16/CCITT-FALSE. */
function checkOf(text: string) {
  let crc = 0xffff
  for (const letter of text) {
    crc ^= letter.charCodeAt(0) << 8
    for (let i = 0; i < 8; i++) crc = ((crc << 1) ^ (crc & 0x8000 ? 0x1021 : 0)) & 0xffff
  }
  return crc.toString(16).toUpperCase().padStart(4, '0')
}

/** For one payment of this much. Null: there is no such number or amount. */
export function promptPayText(promptpayId: string, satang: number) {
  const to = receiver(promptpayId)
  if (!to || !Number.isSafeInteger(satang) || satang <= 0) return null
  // Only letters are moved, so nothing here divides into a fraction.
  const digits = `${satang}`.padStart(3, '0')
  const text = [part('00', '01'), part('01', '12'), part('29', part('00', 'A000000677010111') + to), part('58', 'TH'), part('53', '764'), part('54', `${digits.slice(0, -2)}.${digits.slice(-2)}`), '6304'].join('')
  return text + checkOf(text)
}

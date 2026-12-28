/** Why a file cannot be sent, and what to do. */
export type Unusable = { title: string; next: string }

/** The server looks into the picture too: internal/platform/files/accept.go. */
export const pictureTypes = ['image/jpeg', 'image/png', 'image/webp']
/** Far more than a phone makes. Something larger is no photo, and takes all the memory to open. */
export const maxPicked = 30 * 1024 * 1024
/** The longer side in points. */
const longest = 400
/** Small letters on a box can still be read. */
const quality = 0.85

const heic: Unusable = { title: 'เปิดรูปแบบ HEIC ของ iPhone ไม่ได้', next: 'เปิดรูปนั้นในโทรศัพท์ จับภาพหน้าจอ แล้วเลือกภาพที่จับได้ หรือเปิดหน้านี้ในโทรศัพท์แล้วกด “ถ่ายรูป”' }
const otherType: Unusable = { title: 'ไฟล์นี้ไม่ใช่รูป JPEG, PNG หรือ WebP', next: 'เลือกไฟล์อื่น หรือเปิดไฟล์นี้ จับภาพหน้าจอ แล้วเลือกภาพที่จับได้' }
const tooLarge: Unusable = { title: 'ไฟล์รูปนี้ใหญ่เกิน 30 MB', next: 'เปิดรูปนั้น จับภาพหน้าจอ แล้วเลือกภาพที่จับได้ หรือถ่ายใหม่' }
const broken: Unusable = { title: 'เปิดรูปนี้ไม่ได้ ไฟล์อาจเสียหรือรูปใหญ่เกินไป', next: 'ถ่ายใหม่ หรือเลือกรูปอื่น' }

/** A small JPEG of a picture that somebody picked, drawn anew: nothing else of the file goes with it, such as where it was taken. */
export async function shrink(file: File): Promise<Blob | Unusable> {
  // A computer that does not know HEIC gives it no type.
  if (/^image\/hei[cf]/.test(file.type) || /\.hei[cf]$/i.test(file.name)) return heic
  if (!pictureTypes.includes(file.type)) return otherType
  if (file.size > maxPicked) return tooLarge
  try {
    // Turned as the phone says: the browser does that by itself.
    const bitmap = await createImageBitmap(file)
    const canvas = document.createElement('canvas')
    const scale = Math.min(1, longest / Math.max(bitmap.width, bitmap.height))
    canvas.width = Math.max(1, Math.round(bitmap.width * scale))
    canvas.height = Math.max(1, Math.round(bitmap.height * scale))
    const pen = canvas.getContext('2d')
    if (!pen) return broken
    pen.fillStyle = 'white'
    pen.fillRect(0, 0, canvas.width, canvas.height)
    pen.imageSmoothingQuality = 'high'
    pen.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    bitmap.close()
    return await new Promise<Blob | null>((done) => { canvas.toBlob(done, 'image/jpeg', quality) }) ?? broken
  } catch {
    return broken
  }
}

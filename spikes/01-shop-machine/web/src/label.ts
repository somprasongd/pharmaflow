import type { Product } from './db'

export const LABEL = { widthMm: 70, heightMm: 50, dpi: 203 }
const W = Math.round((LABEL.widthMm / 25.4) * LABEL.dpi)
const H = Math.round((LABEL.heightMm / 25.4) * LABEL.dpi)
const PAD = 14

export type LabelData = { shop: string; address: string; phone: string; date: string; patient: string; product: Product; qty: number; pharmacist: string }

const words = new Intl.Segmenter('th', { granularity: 'word' })

/** Thai has no spaces between words, so break where the segmenter says a word ends. */
function wrap(g: CanvasRenderingContext2D, text: string, max: number): string[] {
  const out: string[] = []
  let line = ''
  for (const { segment } of words.segment(text)) {
    if (line && g.measureText(line + segment.trimEnd()).width > max && !/^[ๆฯ,.:;)\]]/.test(segment)) {
      out.push(line.trimEnd())
      line = segment.trimStart()
    } else line += segment
  }
  if (line.trim()) out.push(line.trimEnd())
  return out
}

/** Draws the label as pure black and white at the printer's own resolution. Throws instead of cutting text off. */
export async function drawLabel(d: LabelData): Promise<HTMLCanvasElement> {
  await Promise.all(['400', '700'].flatMap((w) => [document.fonts.load(`${w} 20px Sarabun`, 'กี้'), document.fonts.load(`${w} 20px Sarabun`, 'Ab1')]))
  if (!document.fonts.check('700 20px Sarabun', 'กี้')) throw new Error('โหลดฟอนต์ไทยไม่ได้')
  const c = Object.assign(document.createElement('canvas'), { width: W, height: H })
  const g = c.getContext('2d', { willReadFrequently: true })!
  const p = d.product
  const rows: [string, number, number][] = [
    [d.shop, 22, 700],
    [`${d.address} โทร ${d.phone}`, 17, 400],
    [`วันที่ ${d.date}   ชื่อ ${d.patient}`, 19, 400],
    [`${p.name} ${p.strength} (${d.qty} ${p.unit})`, 25, 700],
    [p.generic, 18, 400],
    [`ใช้สำหรับ: ${p.indication}`, 18, 400],
    [p.usage, 27, 700],
    [p.warning, 18, 400],
  ]
  for (let k = 1; k >= 0.78; k -= 0.04) {
    g.fillStyle = '#fff'
    g.fillRect(0, 0, W, H)
    g.fillStyle = '#000'
    g.textBaseline = 'alphabetic'
    let y = 6
    let wide = false
    rows.forEach(([text, size, weight], i) => {
      const s = Math.round(size * k)
      g.font = `${weight} ${s}px Sarabun`
      for (const l of wrap(g, text, W - PAD * 2)) {
        if (g.measureText(l).width > W - PAD * 2) wide = true
        y += Math.round(s * 1.36) // room for two marks above and one below
        g.fillText(l, PAD, y - Math.round(s * 0.3))
      }
      if (i === 2) g.fillRect(PAD, (y += 3), W - PAD * 2, 2)
    })
    const foot = Math.round(17 * k)
    if (!wide && y + foot * 1.9 <= H - 4) {
      g.font = `400 ${foot}px Sarabun`
      g.fillText(`เภสัชกร ..............................  (${d.pharmacist})`, PAD, H - 12)
      const img = g.getImageData(0, 0, W, H)
      for (let i = 0; i < img.data.length; i += 4) {
        const v = img.data[i] > 150 ? 255 : 0
        img.data[i] = img.data[i + 1] = img.data[i + 2] = v
      }
      g.putImageData(img, 0, 0)
      return c
    }
  }
  throw new Error('ข้อความยาวเกินฉลาก กรุณาย่อวิธีใช้หรือคำเตือน')
}

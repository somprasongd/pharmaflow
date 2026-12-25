// สร้าง dist/index.html: ไฟล์เดียว เปิดได้โดยไม่ต้องต่อเน็ต
// อ่านค่าจาก tokens.css แล้วหยุดทันทีถ้าคู่สีใดชัดไม่พอ
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { page } from './page.mjs'
import { packageDir, resolve, themed, themes, vars } from './tokens.mjs'

const root = import.meta.dirname
const read = (p) => readFileSync(`${root}/${p}`, 'utf8')

const luminance = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const ratio = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

// สีจางตาม opacity เมื่อวางบนพื้นนั้น เช่น text-bar-foreground/70
const faded = (fg, bg, opacity) => '#' + [1, 3, 5].map((i) => Math.round(parseInt(fg.slice(i, i + 2), 16) * opacity + parseInt(bg.slice(i, i + 2), 16) * (1 - opacity)).toString(16).padStart(2, '0')).join('')

// [ตัวหน้า, พื้น, ขั้นต่ำ, ใช้กับ, ความทึบถ้าไม่เต็ม] · ตัวอักษร 4.5 · เส้นขอบและวงโฟกัส 3
const pairList = [
  ['--foreground', '--background', 4.5, 'เนื้อหา'],
  ['--muted-foreground', '--background', 4.5, 'ข้อความรอง'],
  ['--muted-foreground', '--muted', 4.5, 'ข้อความรองบนพื้นเทา'],
  ['--primary-foreground', '--primary', 4.5, 'ปุ่มหลัก แถบบน'],
  ['--primary-foreground', '--primary-hover', 4.5, 'ปุ่มหลักตอนชี้'],
  ['--action-foreground', '--action', 4.5, 'ปุ่มรับเงิน'],
  ['--action-foreground', '--action-hover', 4.5, 'ปุ่มรับเงินตอนชี้'],
  ['--bar-foreground', '--bar', 4.5, 'แถบบน Menu'],
  ['--bar-foreground', '--bar-hover', 4.5, 'Menu ตอนชี้'],
  ['--bar-foreground', '--bar', 4.5, 'ชื่อกลุ่มใน Menu', 0.7],
  ['--bar-foreground', '--bar', 4.5, 'ปุ่มบนแถบล่าง', 0.8],
  ['--action', '--bar', 4.5, 'จุดเน้นบนแถบบน'],
  ['--action', '--bar-hover', 4.5, 'Menu ที่เปิดอยู่'],
  ['--link', '--background', 4.5, 'หัวข้อ ยอดเงิน'],
  ['--link', '--card', 4.5, 'หัวข้อบนการ์ด'],
  ['--link', '--secondary', 4.5, 'ชื่อในแถวที่เลือก'],
  ['--link', '--accent', 4.5, 'ชื่อในแถวตอนชี้'],
  ['--accent-foreground', '--accent', 4.5, 'แถวตอนชี้'],
  ['--muted-foreground', '--accent', 4.5, 'ไม่ทราบในแถวตอนชี้'],
  ['--foreground', '--card', 4.5, 'เนื้อหาบนการ์ด'],
  ['--muted-foreground', '--card', 4.5, 'ข้อความรองบนการ์ด'],
  ['--foreground', '--secondary', 4.5, 'เนื้อหาในแถวที่เลือก'],
  ['--muted-foreground', '--secondary', 4.5, 'ไม่ทราบในแถวที่เลือก'],
  ['--secondary-foreground', '--secondary-hover', 4.5, 'ปุ่มรองตอนชี้'],
  ['--secondary-foreground', '--secondary', 4.5, 'ปุ่มรอง แถวที่เลือก'],
  ['--block-solid-foreground', '--block', 4.5, 'ป้ายกั้นขาย'],
  ['--block-foreground', '--block-surface', 4.5, 'กล่องกั้นขาย'],
  ['--block', '--background', 4.5, 'ข้อความช่องกรอกผิด'],
  ['--block', '--card', 4.5, 'ข้อความช่องกรอกผิดบนการ์ด'],
  ['--warn-foreground', '--warn-surface', 4.5, 'กล่องเตือน'],
  ['--warn-solid-foreground', '--warn', 4.5, 'ป้ายเตือน'],
  ['--unknown-foreground', '--unknown-surface', 4.5, 'กล่องตรวจไม่ได้'],
  ['--done-foreground', '--done-surface', 4.5, 'กล่องเสร็จแล้ว'],
  ['--input', '--background', 3, 'ขอบช่องกรอก'],
  ['--ring', '--background', 3, 'วงโฟกัส'],
  ['--input', '--card', 3, 'ขอบช่องกรอกบนการ์ด'],
  ['--ring', '--card', 3, 'วงโฟกัสบนการ์ด'],
  ['--unknown-border', '--unknown-surface', 3, 'ขอบกล่องตรวจไม่ได้'],
]
const measure = (theme, mode) => {
  const from = themed(theme, mode)
  return pairList.map(([fg, bg, min, use, opacity = 1]) => {
    // อ่านได้เฉพาะ # กับเลขฐานสิบหก 6 หลัก สีโปร่งใสหรือแบบอื่นคำนวณแล้วผิด จึงต้องหยุด
    for (const name of [fg, bg]) if (!/^#[0-9a-f]{6}$/i.test(resolve(name, from))) throw new Error(`${theme} ${mode} ${name} เป็น ${resolve(name, from)} ต้องเป็น # กับเลขฐานสิบหก 6 หลัก`)
    const under = resolve(bg, from)
    const color = faded(resolve(fg, from), under, opacity)
    return { theme, mode, fg, bg, min, use, color, value: ratio(color, under) }
  })
}
const pairs = measure('mangosteen', 'light')
const all = themes.flatMap((t) => ['light', 'dark'].flatMap((mode) => measure(t.id, mode)))

// เขียนกลับด้านไว้ เพราะ NaN ไม่น้อยกว่าเลขใด
const failed = all.filter((p) => !(p.value >= p.min))
if (failed.length) {
  for (const p of failed) console.error(`ชัดไม่พอ: ${p.theme} ${p.mode} ${p.use} ${p.fg} บน ${p.bg} = ${p.value.toFixed(2)} ต้อง ${p.min}`)
  process.exit(1)
}

const scale = (name) => Object.keys(vars).filter((k) => k.startsWith(`--color-${name}-`))
  .map((k) => ({ step: k.split('-').at(-1), name: k.slice(8), hex: vars[k], dark: luminance(vars[k]) < 0.3 }))

const fontFaces = ['ibm-plex-sans-thai', 'ibm-plex-sans-thai-looped'].flatMap((family) => ['400', '600'].flatMap((weight) => {
  const dir = packageDir(`@fontsource/${family}`)
  return readFileSync(`${dir}/${weight}.css`, 'utf8').split('@font-face').slice(1)
    .filter((f) => new RegExp(`${family}-(thai|latin)-${weight}`).test(f))
    .map((f) => '@font-face' + f.replace(/\/\*[\s\S]*?\*\//g, '').replace(/src:[^;]+;/, () => {
      const file = f.match(/files\/[\w-]+\.woff2/)[0]
      return `src:url(data:font/woff2;base64,${readFileSync(`${dir}/${file}`).toString('base64')}) format('woff2');`
    }))
})).join('')

mkdirSync(`${root}/.build`, { recursive: true })
mkdirSync(`${root}/dist`, { recursive: true })
const body = page({ scale, pairs, resolve, themed, themes })
writeFileSync(`${root}/.build/page.html`, body)
writeFileSync(`${root}/.build/input.css`, `@import "tailwindcss" source(none);\n@import "../tokens.css";\n@import "../themes.css";\n@source "./page.html";\n`)
execFileSync(process.execPath, [`${packageDir('@tailwindcss/cli')}/dist/index.mjs`, '-i', '.build/input.css', '-o', '.build/out.css', '--minify'], { cwd: root, stdio: 'inherit' })

writeFileSync(`${root}/dist/index.html`, body.replace('<!--css-->', () =>
  `<!-- IBM Plex Sans Thai, IBM Plex Sans Thai Looped · Copyright IBM Corp. · SIL Open Font License 1.1 · ดู FONT-LICENSE.txt -->\n<style>${fontFaces}</style>\n<style>${read('.build/out.css')}</style>`))
writeFileSync(`${root}/dist/FONT-LICENSE.txt`, readFileSync(`${packageDir('@fontsource/ibm-plex-sans-thai')}/LICENSE`))
console.log(`ผ่าน ${pairs.length} คู่สี × ${themes.length} ธีม × 2 โหมด · ชัดน้อยสุด ${Math.min(...all.filter((p) => p.min === 4.5).map((p) => p.value)).toFixed(1)}:1 (ตัวอักษร) · dist/index.html ${(readFileSync(`${root}/dist/index.html`).length / 1024).toFixed(0)} KB`)

// ตรวจ DESIGN.md: linter ของรูปแบบ DESIGN.md ก่อน แล้วตรวจเรื่องที่ linter นั้นไม่ดู
//   1. ค่าทุกตัวตรงกับ tokens.css และไม่มีสีตกหล่น
//   2. ชิ้นส่วนใน YAML กับคำอธิบายใน Components ตรงกันหนึ่งต่อหนึ่ง
//   3. {token} ที่อ้างในข้อความมีอยู่จริง
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { lint } from '@google/design.md/linter'
import { css, resolve, touchVars, vars } from './tokens.mjs'

const root = import.meta.dirname
const file = process.argv[2] ?? `${root}/../DESIGN.md`
const problems = []

// เรียกผ่าน CLI เพราะต้องรู้ที่อยู่ไฟล์จึงจะตรวจลิงก์ @ไฟล์ ได้
const cli = spawnSync(process.execPath, [`${root}/node_modules/@google/design.md/dist/index.js`, 'lint', file], { encoding: 'utf8' })
if (!cli.stdout) throw new Error(`linter ไม่ทำงาน: ${cli.stderr}`)
const { findings, summary } = JSON.parse(cli.stdout)
for (const f of findings) if (f.severity !== 'info') problems.push(`[${f.rule}] ${f.path ?? ''} ${f.message}`)

const text = readFileSync(file, 'utf8')
const { colors, typography, rounded, spacing, motion, components } = lint(text).designSystem
const prose = text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '')
const dim = (d) => `${d.value}${d.unit}`
const same = (path, actual, expected) => {
  if (actual !== expected) problems.push(`[tokens.css] ${path} เป็น ${actual} แต่ tokens.css เป็น ${expected}`)
}

// 1. ค่าตรงกับ tokens.css
for (const [name, color] of colors) same(`colors.${name}`, color.hex, vars[`--${name}`] && resolve(`--${name}`))
for (const [, name] of css.matchAll(/--color-([\w-]+):\s*var\(--\1\)/g)) {
  if (!colors.has(name) && !prose.includes(`\`${name}\``)) problems.push(`[tokens.css] สี ${name} ไม่มีใน DESIGN.md`)
}
const textSizes = Object.keys(vars).filter((k) => /^--text-\w+$/.test(k)).map((k) => `${vars[k]} / ${vars[`${k}--line-height`]}`)
const fonts = ['--font-sans', '--font-display', '--font-mono'].map((k) => vars[k])
for (const [name, t] of typography) {
  const size = `${dim(t.fontSize)} / ${dim(t.lineHeight)}`
  if (!textSizes.includes(size)) problems.push(`[tokens.css] typography.${name} ขนาด ${size} ไม่มีใน tokens.css`)
  if (!fonts.includes(t.fontFamily)) problems.push(`[tokens.css] typography.${name} ฟอนต์ไม่ตรงกับ tokens.css`)
}
for (const [name, d] of rounded) same(`rounded.${name}`, dim(d), vars[`--radius-${name}`])
for (const [name, d] of spacing) {
  if (name.startsWith('touch.')) same(`spacing.${name}`, dim(d), touchVars[`--${name.slice(6)}`])
  else if (name.startsWith('control')) same(`spacing.${name}`, dim(d), vars[`--${name}`])
  else if (d.unit !== 'px' || d.value % 4) problems.push(`[ระยะ] spacing.${name} ต้องเป็นขั้นละ 4px`)
}
const change = motion.get('state-change')
same('motion.state-change.duration', change?.duration, vars['--default-transition-duration'])
same('motion.state-change.timingFunction', change?.timingFunction, vars['--default-transition-timing-function'])

// 2. ชิ้นส่วนตรงกับคำอธิบาย
const section = prose.match(/^## Components\r?$([\s\S]*?)(?=^## |$(?![\s\S]))/m)?.[1] ?? ''
const described = [...section.matchAll(/^- \*\*`([\w-]+)`\*\*/gm)].map((m) => m[1])
for (const name of components.keys()) if (!described.includes(name)) problems.push(`[components] ${name} ไม่มีคำอธิบาย`)
for (const name of described) if (!components.has(name)) problems.push(`[components] ${name} มีคำอธิบายแต่ไม่มีใน YAML`)

// 3. token ที่อ้างในข้อความ
const groups = { colors, typography, rounded, spacing, motion, components }
for (const [, group, name] of prose.matchAll(/\{(\w+)\.([\w.-]+)\}/g)) {
  if (!groups[group]?.has(name)) problems.push(`[ข้อความ] อ้าง {${group}.${name}} แต่ไม่มี token นี้`)
}

if (problems.length) {
  console.error(problems.join('\n') + `\n\nไม่ผ่าน ${problems.length} ข้อ`)
  process.exit(1)
}
console.log(`ผ่าน · linter ${summary.errors} error ${summary.warnings} warning · ${colors.size} สี ${typography.size} ระดับตัวอักษร ${components.size} ชิ้นส่วน ตรงกับ tokens.css`)

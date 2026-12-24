// อ่านค่าจาก tokens.css ให้ build.mjs และ lint.mjs ใช้ร่วมกัน
import { existsSync, readFileSync } from 'node:fs'

// npm workspaces เก็บ package ไว้ที่ราก repo
export const packageDir = (name) => ['.', '..'].map((d) => `${import.meta.dirname}/${d}/node_modules/${name}`).find(existsSync) ?? name

export const css = readFileSync(`${import.meta.dirname}/tokens.css`, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')

const declarations = (text) => {
  const found = {}
  for (const [, name, value] of text.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) found[name] ??= value.trim()
  return found
}

export const vars = declarations(css)
export const touchVars = declarations(css.match(/\[data-density="touch"\]\s*\{([^}]*)\}/)[1])

export const resolve = (name, from = vars) => {
  const value = from[name]
  if (!value) throw new Error(`ไม่มี token ${name}`)
  const ref = value.match(/^var\((--[\w-]+)\)$/)
  return ref ? resolve(ref[1], from) : value
}

// ธีมของร้าน: รายชื่อที่นี่ต้องตรงกับ themes.css (lint ตรวจ)
export const themes = [
  { id: 'mangosteen', name: 'มังคุด', use: 'ค่าเริ่มต้น ร้านที่ยังไม่มีสีประจำ' },
  { id: 'pandan', name: 'ใบเตย', use: 'ร้านป้ายเขียว ร้านสมุนไพร' },
  { id: 'sea', name: 'น้ำทะเล', use: 'ร้านสีเขียวน้ำทะเล คลินิก' },
  { id: 'sky', name: 'ฟ้าใส', use: 'ร้านป้ายฟ้า' },
  { id: 'navy', name: 'กรมท่า', use: 'ร้านป้ายน้ำเงิน ร้านหลายสาขา' },
  { id: 'butterfly', name: 'อัญชัน', use: 'ร้านสีม่วง' },
  { id: 'lotus', name: 'กลีบบัว', use: 'ร้านสีชมพู ร้านที่ขายความงามด้วย' },
  { id: 'ruby', name: 'ทับทิม', use: 'ร้านป้ายแดง' },
  { id: 'cinnamon', name: 'อบเชย', use: 'ร้านป้ายส้ม ทอง เหลือง น้ำตาล' },
  { id: 'graphite', name: 'กราไฟต์', use: 'ร้านที่โลโก้หลายสี' },
  { id: 'contrast', name: 'คมชัดสูง', use: 'คนสายตาไม่ดี จอเก่า ร้านแสงจ้า' },
]
const themeCss = readFileSync(`${import.meta.dirname}/themes.css`, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
// { '[data-theme="pandan"]': { '--primary': ... } }
export const themeBlocks = Object.fromEntries([...themeCss.matchAll(/([^{}]+)\{([^}]*)\}/g)].map(([, s, body]) => [s.trim(), declarations(body)]))

// ค่าทุกตัวหลังทับธีมและโหมดแล้ว
export const themed = (id, mode) => {
  const own = `[data-theme="${id}"]`
  const dark = '[data-mode="dark"]'
  return mode === 'dark' ? { ...vars, ...themeBlocks[dark], ...themeBlocks[own + dark] } : { ...vars, ...themeBlocks[own] }
}

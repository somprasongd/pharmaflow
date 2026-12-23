// อ่านค่าจาก tokens.css ให้ build.mjs และ lint.mjs ใช้ร่วมกัน
import { readFileSync } from 'node:fs'

export const css = readFileSync(`${import.meta.dirname}/tokens.css`, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')

const declarations = (text) => {
  const found = {}
  for (const [, name, value] of text.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) found[name] ??= value.trim()
  return found
}

export const vars = declarations(css)
export const touchVars = declarations(css.match(/\[data-density="touch"\]\s*\{([^}]*)\}/)[1])

export const resolve = (name) => {
  const value = vars[name]
  if (!value) throw new Error(`ไม่มี token ${name}`)
  const ref = value.match(/^var\((--[\w-]+)\)$/)
  return ref ? resolve(ref[1]) : value
}

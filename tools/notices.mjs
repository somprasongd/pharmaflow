// Part of make gen: list the libraries that ship in the program, in THIRD-PARTY-NOTICES.md.
// Stops when a library has a licence we have not accepted, so a person decides.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { root } from './run.mjs'

const accepted = ['MIT', 'BSD-2-Clause', 'BSD-3-Clause', 'Apache-2.0', 'ISC', '0BSD', 'OFL-1.1']
// Only for River, and only as it came (docs/adr/0011-no-extra-services.md). For another library a person decides again.
const mpl = 'MPL-2.0'
const isRiver = (name) => /^github\.com\/riverqueue\/river(\/|$)/.test(name)
// The text of https://www.mozilla.org/media/MPL/2.0/index.txt with one space for all white space. Everything counts:
// a file that says more, or less, is another licence.
const mplText = 'e8ba82e63ba908724aaee6043943c5a2629b9ebf1af581ea0eea19a713123685'
// Build tools whose output ends up in the web app.
const bundled = ['tailwindcss']
// Types only: nothing of them is in the built files.
const typesOnly = (name) => name.startsWith('@types/') || name === 'csstype'

function licenceOf(dir) {
  const files = readdirSync(dir).filter((f) => /^(licen[sc]e|copying)/i.test(f))
  const text = files.length ? readFileSync(join(dir, files[0]), 'utf8').replace(/\s+/g, ' ') : ''
  if (/Mozilla Public License/i.test(text)) {
    const plain = text.trim().replace('http://mozilla.org/MPL/2.0/', 'https://mozilla.org/MPL/2.0/') // as River has it
    return files.length === 1 && createHash('sha256').update(plain).digest('hex') === mplText ? mpl : 'unknown'
  }
  // One file may hold the licences of several parts, and every one of them holds.
  const found = []
  if (/Permission is hereby granted, free of charge/.test(text)) found.push('MIT')
  if (/Permission to use, copy, modify, and\/or distribute/.test(text)) found.push('ISC')
  if (/Redistribution and use in source and binary forms/.test(text)) found.push(/Neither the name/i.test(text) ? 'BSD-3-Clause' : 'BSD-2-Clause')
  if (/Apache License,? Version 2\.0/i.test(text)) found.push('Apache-2.0')
  return found.join(' AND ') || 'unknown'
}

/** What the program in dir ships on either system: [{ name, version, licence, replaced }] */
export function goLibraries(dir) {
  const found = new Map()
  // A library that go.work brings in is a main module too, and a copy that somebody may have changed.
  const own = execFileSync('go', ['list', '-m'], { cwd: dir, encoding: 'utf8', env: { ...process.env, GOWORK: 'off' } }).trim()
  for (const GOOS of ['windows', 'linux']) {
    const out = execFileSync('go', ['list', '-deps', '-f', '{{with .Module}}{{.Path}}|{{.Version}}|{{.Dir}}|{{if or .Main .Replace}}replaced{{end}}{{end}}', './cmd/...'], { cwd: dir, encoding: 'utf8', env: { ...process.env, GOOS, GOARCH: 'amd64', CGO_ENABLED: '0' } })
    for (const line of out.split(/\r?\n/).filter(Boolean)) {
      const [name, version, folder, replaced] = line.split('|')
      if (name !== own) found.set(name, { name, version, licence: licenceOf(folder), replaced: replaced !== '' })
    }
  }
  return [...found.values()].sort(byName)
}

const byName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)

function npmLibraries() {
  const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8')).packages
  return Object.entries(lock)
    .map(([path, p]) => [path.split('node_modules/').pop(), p, path])
    .filter(([name, p, path]) => path.includes('node_modules/') && !p.link && !typesOnly(name) && ((!p.dev && !p.peer && !p.optional) || bundled.includes(name)))
    .map(([name, p]) => ({ name, version: p.version, licence: p.license ?? 'unknown' }))
    .sort(byName)
}

/** Why these libraries may not ship, one line each. */
export function problems(go, npm) {
  const ofRiver = (l) => l.licence === mpl && isRiver(l.name)
  const line = ({ name, version, licence }) => `${name} ${version} ${licence}`
  return [
    ...go.filter((l) => ofRiver(l) && l.replaced).map((l) => `${line(l)}: ถูกแทนด้วยตัวอื่นใน go.mod หรือ go.work ถ้าแก้ไฟล์ของไลบรารีนี้ ต้องเผยแพร่ไฟล์ที่แก้ (ADR 0011)`),
    ...[...go.filter((l) => !ofRiver(l) && !l.licence.split(' AND ').every((one) => accepted.includes(one))), ...npm.filter((l) => !accepted.includes(l.licence))].map((l) => `${line(l)}: อยู่นอกรายการที่ยอมรับ`),
  ]
}

/** What MPL-2.0 section 3.2 asks for: where the source is, and the licence. */
export function unmodified(go) {
  const rows = go.filter((l) => l.licence === mpl).map(({ name, version }) => {
    const path = name.replace(/[A-Z]/g, (c) => `!${c.toLowerCase()}`) // how the proxy of Go writes a capital letter
    return `| ${name} | [${version}](https://proxy.golang.org/${path}/@v/${version}.zip) | [${mpl}](https://pkg.go.dev/${name}@${version}?tab=licenses) |`
  })
  if (!rows.length) return ''
  return `### Source code of libraries under ${mpl}\n\nThese libraries are part of the server, unmodified, and stay under the Mozilla Public License 2.0.\nThe source code of exactly the version that is used, and the licence:\n\n| Library | Source code | Licence |\n|---|---|---|\n${rows.join('\n')}\n\n`
}

function write() {
  const go = goLibraries(root)
  const npm = npmLibraries()
  const refused = problems(go, npm)
  if (refused.length) {
    console.error('ไลบรารีที่ไปกับโปรแกรมไม่ได้จนกว่าจะมีคนตัดสิน:')
    for (const r of refused) console.error(`  ${r}`)
    process.exit(1)
  }
  const table = (rows) => ['| Library | Version | Licence |', '|---|---|---|', ...rows.map((r) => `| ${r.name} | ${r.version} | ${r.licence} |`)].join('\n')
  const start = '<!-- generated by make gen: start -->'
  const end = '<!-- generated by make gen: end -->'
  const file = join(root, 'THIRD-PARTY-NOTICES.md')
  const old = readFileSync(file, 'utf8')
  const eol = old.includes('\r\n') ? '\r\n' : '\n'
  const [before, rest] = old.split(start)
  if (!rest?.includes(end)) throw new Error('THIRD-PARTY-NOTICES.md ไม่มีเครื่องหมายส่วนที่สร้างอัตโนมัติ')
  const server = [{ name: 'Go standard library', version: '', licence: 'BSD-3-Clause' }, ...go]
  const body = `${start}\n\n### Server\n\n${table(server)}\n\n${unmodified(go)}### Web app\n\n${table(npm)}\n\n${end}`.replaceAll('\n', eol)
  writeFileSync(file, before + body + rest.split(end)[1])
}

// Also through a link: ending without a word would look like success.
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) write()

// Tests of which licences may ship. See test/scenarios/licences.md.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { goLibraries, problems, unmodified } from './notices.mjs'
import { root } from './run.mjs'

const river = 'github.com/riverqueue/river'
const mpl = readFileSync(join(execFileSync('go', ['list', '-m', '-f', '{{.Dir}}', river], { cwd: root, encoding: 'utf8' }).trim(), 'LICENSE'), 'utf8')
const mit = 'Permission is hereby granted, free of charge, to any person\n'

/** A Go program that uses one library, which lies in a folder of its own. */
function program(t, licence, { name = 'example.com/Lib', work = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'pf-notices-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  mkdirSync(join(dir, 'cmd'))
  mkdirSync(join(dir, 'lib'))
  writeFileSync(join(dir, 'go.mod'), `module example.com/shop\n\ngo 1.27\n\nrequire ${name} v1.2.3\n${work ? '' : `\nreplace ${name} => ./lib\n`}`)
  if (work) writeFileSync(join(dir, 'go.work'), 'go 1.27\n\nuse (\n\t.\n\t./lib\n)\n')
  writeFileSync(join(dir, 'cmd/main.go'), `package main\n\nimport _ "${name}"\n\nfunc main() {}\n`)
  writeFileSync(join(dir, 'lib/go.mod'), `module ${name}\n\ngo 1.27\n`)
  writeFileSync(join(dir, 'lib/lib.go'), 'package lib\n')
  writeFileSync(join(dir, 'lib/LICENSE'), licence)
  return dir
}

test('licences/S1 River, unmodified', () => {
  const lib = { name: `${river}/riverdriver`, version: 'v2.0.1', licence: 'MPL-2.0', replaced: false }
  assert.deepEqual(problems([lib, { ...lib, name: river }], []), [])
  const text = unmodified([{ ...lib, name: 'github.com/BurntSushi/river' }, { name: 'example.com/other', version: 'v1.0.0', licence: 'MIT', replaced: false }])
  assert.match(text, /unmodified/)
  assert.match(text, /https:\/\/proxy\.golang\.org\/github\.com\/!burnt!sushi\/river\/@v\/v2\.0\.1\.zip/)
  assert.match(text, /https:\/\/pkg\.go\.dev\/github\.com\/BurntSushi\/river@v2\.0\.1\?tab=licenses/)
  assert.doesNotMatch(text, /example\.com/)
  assert.equal(unmodified([]), '')
})

test('licences/S2 a changed copy of River', (t) => {
  for (const work of [false, true]) {
    const [lib] = goLibraries(program(t, mpl, { name: river, work }))
    assert.deepEqual([lib.name, lib.licence, lib.replaced], [river, 'MPL-2.0', true])
    const found = problems([lib], [])
    assert.equal(found.length, 1)
    assert.match(found[0], /riverqueue\/river.*go\.work.*เผยแพร่/)
    // The other licences allow a changed copy.
    assert.deepEqual(problems([{ ...lib, licence: 'MIT' }], []), [])
  }
})

test('licences/S3 a licence that nobody accepted', (t) => {
  for (const text of ['GNU GENERAL PUBLIC LICENSE Version 3', 'Mozilla Public License Version 1.1\n', mpl.slice(0, 500), `Our terms. Parts are under the ${mpl}`,
    `${mpl}\n"Commons Clause": the License does not grant the right to Sell the Software.\n`, mpl.replace('irrevocable', 'revocable').replace('royalty-free', 'paid'), '']) {
    const [lib] = goLibraries(program(t, text, { name: river }))
    assert.equal(lib.licence, 'unknown', text.slice(-90))
    assert.equal(problems([lib], []).length, 1)
  }
  // Terms may also stand in a second file.
  const two = program(t, mpl, { name: river })
  assert.equal(goLibraries(two)[0].licence, 'MPL-2.0')
  writeFileSync(join(two, 'lib/LICENSE-extra'), 'The License does not grant the right to Sell the Software.\n')
  assert.equal(goLibraries(two)[0].licence, 'unknown')
  for (const name of ['example.com/lib', 'github.com/riverqueue/riverpro', 'github.com/riverqueue/river-ui', `example.com/${river}`]) {
    assert.match(problems([{ name, version: 'v1.0.0', licence: 'MPL-2.0', replaced: false }], [])[0] ?? '', /นอกรายการ/, name)
  }
  assert.match(problems([], [{ name: 'web-lib', version: '1.0.0', licence: 'MPL-2.0' }])[0], /web-lib 1\.0\.0 MPL-2\.0/)
  assert.match(problems([], [{ name: river, version: '1.0.0', licence: 'MPL-2.0' }])[0], /MPL-2\.0/)
  assert.deepEqual(problems([], [{ name: 'web-lib', version: '1.0.0', licence: 'MIT' }]), [])
})

test('licences/S4 a library that comes in through go.work', (t) => {
  const [lib, ...more] = goLibraries(program(t, mit, { work: true }))
  assert.deepEqual([lib?.name, lib?.licence, more.length], ['example.com/Lib', 'MIT', 0])
  const [gpl] = goLibraries(program(t, 'GNU GENERAL PUBLIC LICENSE Version 3', { work: true }))
  assert.equal(problems([gpl], []).length, 1)
})

test('licences/S6 two licences in one file', (t) => {
  const apache = 'The other files:\n\nLicensed under the Apache License, Version 2.0 (the "License");\n'
  const [lib] = goLibraries(program(t, `Some files:\n\n${mit}\n${apache}`))
  assert.equal(lib.licence, 'MIT AND Apache-2.0')
  assert.deepEqual(problems([lib], []), [])
  assert.equal(problems([{ ...lib, licence: 'MIT AND MPL-2.0' }], []).length, 1)
  assert.match(readFileSync(join(root, 'THIRD-PARTY-NOTICES.md'), 'utf8'), /go\.yaml\.in\/yaml\/v3 \| \S+ \| MIT AND Apache-2\.0 \|/)
})

test('licences/S5 called through a link to the folder', (t) => {
  const dir = program(t, mit)
  mkdirSync(join(dir, 'tools'))
  for (const file of ['notices.mjs', 'run.mjs', 'started.mjs']) cpSync(join(root, 'tools', file), join(dir, 'tools', file))
  writeFileSync(join(dir, 'package-lock.json'), '{"packages":{}}')
  writeFileSync(join(dir, 'THIRD-PARTY-NOTICES.md'), '<!-- generated by make gen: start --><!-- generated by make gen: end -->\n')
  const link = `${dir}-link`
  symlinkSync(dir, link, 'junction')
  t.after(() => rmSync(link, { force: true }))
  const { status, stderr } = spawnSync(process.execPath, [join(link, 'tools/notices.mjs')], { encoding: 'utf8' })
  assert.equal(status, 0, stderr)
  assert.match(readFileSync(join(dir, 'THIRD-PARTY-NOTICES.md'), 'utf8'), /example\.com\/Lib/)
})

// Tests of which licences may ship. See test/scenarios/licences.md.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { goLibraries, problems, unmodified } from './notices.mjs'

const mpl = 'Mozilla Public License Version 2.0\n==================================\n\n1. Definitions\n'

/** A Go program that uses one library, which lies in a folder of its own. */
function program(t, licence) {
  const dir = mkdtempSync(join(tmpdir(), 'pf-notices-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  mkdirSync(join(dir, 'cmd'))
  mkdirSync(join(dir, 'lib'))
  writeFileSync(join(dir, 'go.mod'), 'module example.com/shop\n\ngo 1.27\n\nrequire example.com/Lib v1.2.3\n\nreplace example.com/Lib => ./lib\n')
  writeFileSync(join(dir, 'cmd/main.go'), 'package main\n\nimport _ "example.com/Lib"\n\nfunc main() {}\n')
  writeFileSync(join(dir, 'lib/go.mod'), 'module example.com/Lib\n\ngo 1.27\n')
  writeFileSync(join(dir, 'lib/lib.go'), 'package lib\n')
  writeFileSync(join(dir, 'lib/LICENSE'), licence)
  return dir
}

test('licences/S1 an unmodified library under MPL-2.0', () => {
  const river = { name: 'github.com/BurntSushi/river/v2', version: 'v2.0.1', licence: 'MPL-2.0', replaced: false }
  assert.deepEqual(problems([river], []), [])
  const text = unmodified([river, { name: 'example.com/other', version: 'v1.0.0', licence: 'MIT', replaced: false }])
  assert.match(text, /unmodified/)
  assert.match(text, /https:\/\/proxy\.golang\.org\/github\.com\/!burnt!sushi\/river\/v2\/@v\/v2\.0\.1\.zip/)
  assert.match(text, /https:\/\/pkg\.go\.dev\/github\.com\/BurntSushi\/river\/v2@v2\.0\.1\?tab=licenses/)
  assert.doesNotMatch(text, /example\.com/)
  assert.equal(unmodified([]), '')
})

test('licences/S2 a changed copy of a library under MPL-2.0', (t) => {
  const [lib] = goLibraries(program(t, mpl))
  assert.deepEqual([lib.name, lib.licence, lib.replaced], ['example.com/Lib', 'MPL-2.0', true])
  const found = problems([lib], [])
  assert.equal(found.length, 1)
  assert.match(found[0], /example\.com\/Lib.*replace.*เผยแพร่/)
  // The other licences allow a changed copy.
  assert.deepEqual(problems([{ ...lib, licence: 'MIT' }], []), [])
})

test('licences/S3 a licence that nobody accepted', (t) => {
  for (const text of ['GNU GENERAL PUBLIC LICENSE Version 3', 'Mozilla Public License Version 1.1\n', `Our terms. Parts are under the ${mpl}`, '']) {
    const [lib] = goLibraries(program(t, text))
    assert.equal(lib.licence, 'unknown', text)
    assert.equal(problems([lib], []).length, 1, text)
  }
  assert.match(problems([], [{ name: 'web-lib', version: '1.0.0', licence: 'MPL-2.0' }])[0], /web-lib 1\.0\.0 MPL-2\.0/)
  assert.deepEqual(problems([], [{ name: 'web-lib', version: '1.0.0', licence: 'MIT' }]), [])
})

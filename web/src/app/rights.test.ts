import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { allRights } from './menu'

const read = (path: string) => readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8').replaceAll('\r\n', '\n')

test('SYS-02/S1 a change of the table in document 03 goes to the test in Go that compares every cell', () => {
  const section = read('docs/design/03-screens-permissions.md').split('\n## 3. ')[1]?.split(/\n##+ /)[0] ?? ''
  const table = section.split('\n').filter((line) => /^[|¹²³⁴]/.test(line)).join('\n')
  const compared = /^const compared = "(\w+)"$/m.exec(read('internal/modules/org/rights_test.go'))?.[1]
  expect(createHash('sha256').update(table).digest('hex'), 'The rights in document 03 changed. Change internal/modules/org/rights.go too, then run: go test ./internal/modules/org').toBe(compared)
})

test('SYS-02/S1 the server knows every right that the menu uses', () => {
  const server = read('internal/modules/org/rights.go')
  expect([...allRights].filter((right) => !server.includes(`"${right}"`))).toEqual([])
})

// Reads what go test -json writes and prints what go test prints, for test.mjs. go test says that a package
// passed when all its tests were skipped, or when none ran.
import { createInterface } from 'node:readline'

/** Returns false when a package passed without one test that ran. */
export async function goResults(stream, log = console.log) {
  let good = true
  const packages = new Map()
  for await (const line of createInterface({ input: stream })) {
    const e = line.startsWith('{') ? JSON.parse(line) : { Action: 'build-output', Output: line }
    if (e.Action === 'build-output') { log(e.Output.trimEnd()); continue }
    if (!packages.has(e.Package)) packages.set(e.Package, { said: [], ends: new Map() })
    const { said, ends } = packages.get(e.Package)
    const isEnd = /^(pass|fail|skip)$/.test(e.Action)
    if (e.Action === 'output') said.push([e.Test, e.Output])
    if (!isEnd) continue
    if (e.Test) { ends.set(e.Test, e.Action); continue }

    // A test that did not end was cut off, and says why. Of a test that passed, go test says nothing.
    // Of a package that passed, only its last line: what TestMain prints could hold the address of a database.
    const shown = e.Action === 'fail' ? said.filter(([test, text]) => !test || (!/^(pass|skip)$/.test(ends.get(test)) && !/^=== (PAUSE|CONT|NAME)/.test(text))) : said.filter(([test]) => !test).slice(-1)
    log(shown.map(([, text]) => text).join('').trimEnd())
    // A test with parts says that it passed when all of them were skipped.
    const names = [...ends.keys()]
    const single = names.filter((name) => !names.some((other) => other.startsWith(`${name}/`)))
    const skipped = single.filter((name) => ends.get(name) === 'skip')
    if (e.Action === 'pass' && skipped.length === single.length) {
      good = false
      log(`ไม่มีการทดสอบใดได้รันใน ${e.Package}`)
    } else if (skipped.length) log(`ข้าม ${skipped.length} ข้อใน ${e.Package}: ${skipped.join(', ')}`)
    packages.delete(e.Package)
  }
  return good
}

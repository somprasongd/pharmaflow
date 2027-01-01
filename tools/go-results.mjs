// Reads what go test -json writes and prints what go test prints, for test.mjs. go test says that a package
// passed when all its tests were skipped, or when none ran.
import { createInterface } from 'node:readline'
import { goLimit } from './run.mjs'

// go test cuts a package off at goLimit, and then names only the test that ran at that moment. A package that is on
// its way there says so long before, because nobody sees how long a package that passed took.
const slow = 300

/** Returns false when a package passed without one test that ran. */
export async function goResults(stream, log = console.log) {
  let good = true
  const packages = new Map()
  for await (const line of createInterface({ input: stream })) {
    const e = line.startsWith('{') ? JSON.parse(line) : { Action: 'build-output', Output: line }
    if (e.Action === 'build-output') { log(e.Output.trimEnd()); continue }
    if (!packages.has(e.Package)) packages.set(e.Package, { said: [], ends: new Map(), began: new Map(), took: new Map() })
    const { said, ends, began, took } = packages.get(e.Package)
    const isEnd = /^(pass|fail|skip)$/.test(e.Action)
    if (e.Action === 'output') said.push([e.Test, e.Output])
    // One that waits for its turn beside the others takes no time, and go test does not count that wait either.
    if (/^(run|cont)$/.test(e.Action)) began.set(e.Test, e.Time)
    if (e.Action === 'pause') began.delete(e.Test)
    if (!isEnd) continue
    if (e.Test) { ends.set(e.Test, e.Action); took.set(e.Test, e.Elapsed); continue }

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
    if (e.Elapsed > slow || said.some(([, text]) => text.startsWith('panic: test timed out'))) {
      // The parts of a test run at the same time and wait for each other, so only the whole test says where the time went.
      const slowest = [...began].filter(([name]) => !name.includes('/'))
        .map(([name, time]) => took.has(name) ? { name, seconds: took.get(name), end: '' } : { name, seconds: (Date.parse(e.Time) - Date.parse(time)) / 1000, end: ' (ยังไม่จบ)' })
        .sort((a, b) => b.seconds - a.seconds).slice(0, 5)
      log(`ช้า ${e.Package} ใช้ ${Math.round(e.Elapsed)} วินาที go test ตัดที่ ${goLimit} วินาที ข้อที่นานที่สุด: ${slowest.map((one) => `${one.name} ${one.seconds.toFixed(1)}${one.end}`).join(', ')}`)
    }
    packages.delete(e.Package)
  }
  return good
}

// Loaded before a test of the tools, by steps.mjs. The test fails when it opens a file of the repo that its step
// does not know about, because make verify would keep the result when that file changes. What a program that the
// test starts opens is not seen here: that has to go into alsoRead in steps.mjs by hand.
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { git } from './run.mjs'
import { everyStepReads, testReads } from './steps.mjs'

const root = process.cwd()
const inRepo = (path) => relative(root, resolve(path)).replaceAll('\\', '/')
const opened = [] // [path, whether a file in it is read too]
for (const from of [fs, fs.promises]) {
  for (const name of ['open', 'openSync', 'readFile', 'readFileSync', 'createReadStream', 'copyFile', 'copyFileSync', 'cp', 'cpSync']) {
    const real = from[name]
    if (real) from[name] = Object.assign((path, ...more) => {
      if (typeof path === 'string' || path instanceof URL) opened.push([inRepo(path instanceof URL ? fileURLToPath(path) : path), more.at(-1)?.filter ?? (() => true)])
      return real(path, ...more)
    }, real)
  }
}
syncBuiltinESMExports()

process.on('exit', () => {
  const test = inRepo(process.argv[1] ?? '')
  if (!test.endsWith('.test.mjs')) return
  const reads = testReads(test)
  const files = git(root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard']).split('\0').filter((f) => f && !reads(f) && !everyStepReads(f))
  // A folder is copied with all that is in it.
  const unknown = files.filter((f) => opened.some(([o, taken]) => (o === f || o === '' || f.startsWith(`${o}/`)) && taken(resolve(root, f))))
  if (!unknown.length) return
  console.error(`${test} เปิดไฟล์ที่ขั้นของมันไม่รู้ว่าอ่าน ให้เพิ่มใน alsoRead ของ tools/steps.mjs: ${unknown.join(', ')}`)
  process.exitCode = 1
})

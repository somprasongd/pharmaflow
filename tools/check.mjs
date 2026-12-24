// make check: everything that needs no database.
import { root } from './run.mjs'
import { checks } from './steps.mjs'

await Promise.all(checks(root).map(async ({ name, run }) => {
  try {
    await run()
    console.log(`ผ่าน    ${name}`)
  } catch (e) {
    console.error(`ไม่ผ่าน ${name}\n${e.full ?? e.message}`)
    process.exitCode = 1
  }
}))

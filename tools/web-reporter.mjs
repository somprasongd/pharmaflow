// Writes the state of each web test file, how many of its tests ran, the names of the others, and how many errors
// happened outside the tests, for web-tests.mjs.
import { writeFileSync } from 'node:fs'

export default class {
  onTestRunEnd(modules, errors) {
    // A file whose tests all skipped themselves still says that it passed.
    const files = modules.map((m) => {
      const tests = [...m.children.allTests()]
      // A test that passes by failing shows nothing either.
      const skipped = tests.filter((t) => t.result().state === 'skipped' || t.options.fails).map((t) => t.fullName)
      return [m.moduleId, m.state(), tests.length - skipped.length, skipped]
    })
    writeFileSync(process.env.PF_WEB_REPORT, JSON.stringify({ files, errors: errors.length }))
  }
}

// Writes the state of each web test file, how many of its tests ran, and how many errors happened outside the tests, for web-tests.mjs.
import { writeFileSync } from 'node:fs'

export default class {
  onTestRunEnd(modules, errors) {
    // A file whose tests all skipped themselves still says that it passed.
    const ran = (m) => [...m.children.allTests()].filter((t) => t.result().state !== 'skipped').length
    writeFileSync(process.env.PF_WEB_REPORT, JSON.stringify({ files: modules.map((m) => [m.moduleId, m.state(), ran(m)]), errors: errors.length }))
  }
}

// Writes the state of each web test file and how many of its tests ran, which test files it finds by the names it was
// given, and how many errors happened outside the tests, for web-tests.mjs.
import { writeFileSync } from 'node:fs'

export default class {
  onInit(vitest) {
    this.vitest = vitest
  }

  async onTestRunEnd(modules, errors) {
    const found = (await this.vitest.globTestSpecifications(this.vitest.filenamePattern)).map((s) => s.moduleId)
    // A file whose tests all skipped themselves still says that it passed.
    const ran = (m) => [...m.children.allTests()].filter((t) => t.result().state !== 'skipped').length
    writeFileSync(process.env.PF_WEB_REPORT, JSON.stringify({ files: modules.map((m) => [m.moduleId, m.state(), ran(m)]), found, errors: errors.length }))
  }
}

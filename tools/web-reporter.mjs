// Writes the state and number of tests of each web test file, which test files Vitest can find at all, and how many
// errors happened outside the tests, for web-tests.mjs.
import { writeFileSync } from 'node:fs'

export default class {
  onInit(vitest) {
    this.vitest = vitest
  }

  async onTestRunEnd(modules, errors) {
    const found = (await this.vitest.globTestSpecifications()).map((s) => s.moduleId)
    writeFileSync(process.env.PF_WEB_REPORT, JSON.stringify({ files: modules.map((m) => [m.moduleId, m.state(), [...m.children.allTests()].length]), found, errors: errors.length }))
  }
}

// Writes the state and number of tests of each web test file, and how many errors happened outside the tests, for web-tests.mjs.
import { writeFileSync } from 'node:fs'

export default class {
  onTestRunEnd(modules, errors) {
    writeFileSync(process.env.PF_WEB_REPORT, JSON.stringify({ files: modules.map((m) => [m.moduleId, m.state(), [...m.children.allTests()].length]), errors: errors.length }))
  }
}

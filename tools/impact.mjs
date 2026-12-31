// What a change touches, and so what has to be tested (docs/design/11-ai-sdlc.md section 5).
// Which gates and which Go tests run, which screens, and how risky the change is. steps.mjs decides about the web tests.
import { execFileSync } from 'node:child_process'
import { existsSync, globSync, readFileSync } from 'node:fs'
import { posix } from 'node:path'

const repo = 'github.com/somprasongd/pharmaflow/'

export const isDoc = (f) => /^(docs|spikes|test\/(scenarios|manual))\//.test(f) || /^[^/]*(\.md|LICENSE|\.env\.example)$/.test(f)
// What an AI is told to do. Claude reads these files in every folder, and Windows ignores their case.
export const isOrders = (f) => /(^|\/)(\.claude(\/|$)|(claude(\.local)?|review|agents)\.md$)/i.test(f) || f === 'docs/design/11-ai-sdlc.md'
// The gate itself and everything that decides how code is built, with the names that a tool reads instead of ours.
export const isTooling = (f) =>
  isOrders(f) ||
  /^(tools|\.github)\//.test(f) ||
  /^((GNU)?Makefile|go\.(mod|sum|work|work\.sum)|package(-lock)?\.json|npm-shrinkwrap\.json|\.npmrc|compose\.yaml|sqlc\.(ya?ml|json)|\.golangci\.\w+|\.gitleaks\.toml|\.gitattributes|\.gitignore)$/i.test(f) ||
  /^design-system\/[^/]+\.mjs$/.test(f) ||
  /^(web|design-system|packages\/[^/]+)\/(package\.json|\.npmrc|tsconfig[^/]*\.json|\.?oxlint[^/]*|[^/]+\.(config|workspace)\.\w+)$/i.test(f)
const isWeb = (f) => /^(web|assets|design-system|packages)\//.test(f)
// Behind or around every screen: the server that serves them all, and the web app outside its features.
const isShared = (f) => /^(cmd\/pharmaflow|internal\/server|design-system|web\/public|web\/src\/app)\//.test(f) || /^web\/[^/]+$/.test(f)
const isSource = (f) => /^(api|db)\//.test(f) || /\/(queries\.sql|oapi-codegen\.yaml)$/.test(f)
export const isGenerated = (f) => /\.gen\.\w+$|^web\/src\/api\/|\/internal\/[a-z]+(db|api)\//.test(f) || f === 'THIRD-PARTY-NOTICES.md'
const isGo = (f) => /^(cmd|internal|db)\//.test(f) || f === 'web/embed.go'

// Modules and their screens are high risk except the ones listed here, so a new one starts strict.
const normalModules = ['report']
const normalScreens = ['report', 'ops']
const isHighRisk = (f) =>
  isTooling(f) ||
  /^(db|deploy|packages\/rules|api\/sync|test\/cases|web\/src\/(local|device))\//.test(f) ||
  (featureOf(f) !== undefined && !normalScreens.includes(featureOf(f))) ||
  (/^(cmd|internal)\//.test(f) && !normalModules.includes(moduleOf(f)))

const moduleOf = (f) => /^internal\/modules\/([^/]+)/.exec(f)?.[1] ?? /^db\/migrations\/\d+_([a-z]+)_/.exec(f)?.[1]

/**
 * changed: paths from the root of the repo. goImports: package folder → folders it imports,
 * webImports: file → files it imports. Both only for this repo's own code.
 */
export function impact(changed, { goImports, webImports }) {
  const code = changed.filter((f) => !isDoc(f))
  const tooling = changed.filter((f) => isTooling(f) && !(isOrders(f) && isDoc(f)))
  const unknown = code.filter((f) => !isTooling(f) && !isWeb(f) && !isSource(f) && !isGo(f) && !/^(test|deploy)\//.test(f))
  const full = tooling.length > 0 || unknown.length > 0

  const packages = code.filter(isGo).map((f) => packageOf(f, goImports)).filter(Boolean)
  const direct = new Set(code.map(moduleOf).filter(Boolean))
  const reached = new Set([...callersOf(packages, goImports)].map((p) => moduleOf(`${p}/`)).filter(Boolean))

  const all = new Set()
  const smoke = new Set()
  const features = new Set([...webImports.keys()].map(featureOf).filter(Boolean))
  const changedWeb = code.filter((f) => f.startsWith('web/src/'))
  const near = [
    ...changedWeb.filter((f) => /^web\/src\/(api|local|device)\//.test(f)),
    ...[...direct].map((m) => `web/src/api/${m}.ts`),
  ]
  for (const f of features) {
    if (direct.has(f) || changedWeb.some((c) => featureOf(c) === f)) all.add(f)
  }
  for (const f of callersOf(near, webImports)) if (featureOf(f)) all.add(featureOf(f))
  for (const f of callersOf([...changedWeb, ...[...reached].map((m) => `web/src/api/${m}.ts`)], webImports)) if (featureOf(f)) smoke.add(featureOf(f))
  for (const m of reached) if (features.has(m)) smoke.add(m)
  if (full || code.some((f) => /^(packages\/rules|test\/cases|api\/sync)\//.test(f))) for (const f of features) all.add(f)
  if (code.some(isShared)) for (const f of features) smoke.add(f)
  for (const f of all) smoke.delete(f)

  return {
    docsOnly: code.length === 0 && tooling.length === 0,
    full,
    generate: full || changed.some((f) => isSource(f) || isGenerated(f)),
    build: full || code.some(isWeb),
    // Only what the gate writes about them: every web test runs, or none (steps.mjs).
    web: full ? 'all' : 'none',
    screens: { all: [...all].sort(), smoke: [...smoke].sort() },
    risk: unknown.length || changed.some(isHighRisk) ? 'high' : code.length ? 'normal' : 'low',
  }
}

/**
 * What imports the change and is not part of it: files, and the rest of a changed Go package as a folder.
 * goFiles: file → packages it imports. webImports: file → files it imports.
 */
export function callers(changed, { goFiles, webImports }) {
  const folders = new Set([...goFiles.keys()].map((f) => posix.dirname(f)))
  const modules = changed.map(moduleOf).filter(Boolean)
  const packages = new Set([
    ...changed.filter((f) => isGo(f) || f.endsWith('.go')).map((f) => packageOf(f, folders)).filter(Boolean),
    // A migration changes what the module that owns the tables reads.
    ...changed.filter((f) => f.startsWith('db/')).map(moduleOf).filter(Boolean).flatMap((m) => [...folders].filter((d) => `${d}/`.startsWith(`internal/modules/${m}/`))),
  ])
  // The web calls a module through the code that is generated from its API.
  const files = new Set([...changed, ...modules.map((m) => `web/src/api/${m}.ts`)])
  const found = new Set()
  for (const [f, to] of goFiles) {
    if (changed.includes(f)) continue
    if (packages.has(posix.dirname(f))) found.add(`${posix.dirname(f)}/`)
    else if (to.some((p) => packages.has(p))) found.add(f)
  }
  for (const [f, to] of webImports) if (!changed.includes(f) && to.some((t) => files.has(t))) found.add(f)
  return [...found].sort()
}

const featureOf = (f) => /^web\/src\/features\/([^/]+)\//.exec(f)?.[1]

// The closest folder above the file that is a Go package. Embedded files belong to the package that embeds them.
function packageOf(file, packages) {
  for (let dir = posix.dirname(file); dir !== '.'; dir = posix.dirname(dir)) if (packages.has(dir)) return dir
}

// The given items and everything that imports them, directly or through others.
function callersOf(start, imports) {
  const found = new Set(start)
  for (let size = -1; size !== found.size;) {
    size = found.size
    for (const [from, to] of imports) if (!found.has(from) && to.some((t) => found.has(t))) found.add(from)
  }
  return found
}

export function readGoImports(root) {
  // Go leaves out the files that are not for the system it looks at, and a shop runs the server on either.
  const out = ['windows', 'linux'].map((GOOS) => execFileSync('go', ['list', '-e', '-f', '{{.ImportPath}} {{join .Imports " "}} {{join .TestImports " "}} {{join .XTestImports " "}}', './...'], { cwd: root, encoding: 'utf8', env: { ...process.env, GOOS } })).join('\n')
  const ours = (p) => p.startsWith(repo)
  const strip = (p) => p.slice(repo.length)
  const found = new Map()
  for (const line of out.split(/\r?\n/).filter(ours)) {
    const [from, ...to] = line.split(/\s+/)
    found.set(strip(from), [...new Set([...(found.get(strip(from)) ?? []), ...to.filter(ours).map(strip)])])
  }
  return found
}

/** folder of each Go package → the packages that its code imports, those that its tests import, and the files outside it that its tests name. */
export function readGoPackages(root) {
  const strip = (all) => all.split(' ').filter((p) => p.startsWith(repo)).map((p) => p.slice(repo.length))
  const found = new Map()
  for (const GOOS of ['windows', 'linux']) {
    const out = execFileSync('go', ['list', '-e', '-f', '{{.ImportPath}}|{{join .Imports " "}}|{{join .TestImports " "}} {{join .XTestImports " "}}', './...'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, GOOS } })
    for (const line of out.split(/\r?\n/).filter((l) => l.startsWith(repo))) {
      const [path, code, tests] = line.split('|')
      const one = found.get(path.slice(repo.length)) ?? { code: new Set(), tests: new Set(), names: new Set() }
      strip(code).forEach((p) => one.code.add(p))
      strip(tests).forEach((p) => one.tests.add(p))
      found.set(path.slice(repo.length), one)
    }
  }
  for (const f of globSync('{api,cmd,internal,db,web}/**/*_test.go', { cwd: root, exclude: ['**/node_modules'] }).map((f) => f.replaceAll('\\', '/'))) {
    const dir = posix.dirname(f)
    for (const [, path] of readFileSync(`${root}/${f}`, 'utf8').matchAll(/["`]((?:\.\.\/)*\.\.(?:\/[^"`]*)?)["`]/g)) {
      const name = posix.join(dir, path).replace(/(.)\/$/, '$1')
      // Only dots is a wrong name that a test tries out, unless it is the whole repository.
      // dbtest puts the names of files together, and only of packages that it imports.
      if (/[^./]/.test(path) || (name === '.' && dir !== 'internal/platform/db/dbtest')) found.get(dir)?.names.add(name)
    }
  }
  return found
}

const isIn = (name, f) => name === f || name === '.' || f.startsWith(`${name.replace(/\/$/, '')}/`)
/** Whether a test in Go names the file, or a folder that it is in. */
export const namedInGo = (packages) => (f) => [...packages.values()].some(({ names }) => [...names].some((n) => isIn(n, f)))


/**
 * The Go packages whose tests can see the change, or 'all'. A test file is seen by its own package only. Other code is
 * seen by whatever calls it, directly or through others, and by the tests that use one of those.
 * webCases: see readWebCases.
 */
export function goPackages(changed, packages, webCases = new Set()) {
  const seen = new Set()
  const code = new Set()
  for (const f of changed) {
    const readers = [...packages].filter(([, { names }]) => [...names].some((n) => isIn(n, f))).map(([dir]) => dir)
    readers.forEach((dir) => seen.add(dir))
    // What every Go test is built or run with, whoever else names it.
    if (/^(go\.(mod|sum)|compose\.yaml)$|^tools\/(test|go-results|run)\.mjs$/.test(f)) return 'all'
    // The tools have tests of their own, and what the web shows is not in a Go test: they serve files of their own.
    if (/^tools\//.test(f) || (isWeb(f) && !f.endsWith('.go'))) continue
    const own = isDoc(f) ? undefined : packageOf(f, packages)
    if (own && f.endsWith('_test.go')) seen.add(own)
    else if (own) code.add(own)
    else if (![...packages.values()].some(({ names }) => [...names].some((n) => n !== '.' && isIn(n, f))) && !isDoc(f) && !isOrders(f) && !knownToOthers(f) && !webCases.has(f)) return 'all'
  }
  const reached = callersOf(code, new Map([...packages].map(([dir, p]) => [dir, [...p.code]])))
  for (const [dir, { tests }] of packages) if (reached.has(dir) || [...tests].some((p) => reached.has(p))) seen.add(dir)
  // The tests in tools/ have a step of their own.
  return [...seen].filter((dir) => !dir.startsWith('tools/')).sort()
}
// Files at the root that say how to look at code, make it or write about it, and nothing that a Go test runs with.
const knownToOthers = (f) => /^(\.golangci\.yml|\.gitleaks\.toml|sqlc\.yaml|package(-lock)?\.json|\.gitignore|\.gitattributes)$|^\.github\//.test(f)

/**
 * The files of test/cases/ that a test of the web or of the sale rules imports and that no code in Go may read. Go code
 * that puts a name in that folder together, or has the name of the file outside a comment, may read it.
 */
export function readWebCases(root) {
  const all = (pattern) => globSync(pattern, { cwd: root, exclude: ['**/node_modules'] }).map((f) => f.replaceAll('\\', '/'))
  const text = (f) => readFileSync(`${root}/${f}`, 'utf8')
  const imported = new Set(all('{web,packages/rules}/src/**/*.test.{ts,tsx}').flatMap((f) => importsOf(f, text(f))))
  // Comments and single characters are matched too, so that a quote in them does not start a string.
  const strings = all('{api,cmd,internal,db,web}/**/*.go').flatMap((f) => text(f).match(/`[^`]*`|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|\/\*[^]*?\*\/|\/\/.*/g) ?? []).filter((s) => /^["`]/.test(s))
  // The folder or the one above it, and not the whole name of one file in it.
  if (strings.some((s) => /(^.|[/\\])cases([/\\]|.$)(?![\w-]+\.json.$)|\.\.[/\\]test[/\\]?.$/.test(s))) return new Set()
  return new Set(all('test/cases/**/*.json').filter((f) => imported.has(f) && !strings.some((s) => s.includes(posix.basename(f)))))
}

export function readGoFiles(root) {
  const files = globSync('{api,cmd,internal,db,web,tools}/**/*.go', { cwd: root, exclude: ['**/node_modules'] }).map((f) => f.replaceAll('\\', '/'))
  return new Map(files.map((f) => [f, [...readFileSync(`${root}/${f}`, 'utf8').matchAll(/"([^"\s]+)"/g)].map(([, p]) => p).filter((p) => p.startsWith(repo)).map((p) => p.slice(repo.length))]))
}

export function readWebImports(root, options) {
  const files = globSync('web/src/**/*.{ts,tsx}', { cwd: root }).map((f) => f.replaceAll('\\', '/'))
  return new Map(files.map((file) => [file, importsOf(file, readFileSync(`${root}/${file}`, 'utf8'), options).map((i) => resolve(root, i)).filter(Boolean)]))
}

// Type-only imports are left out of the tests to run: they disappear when the app is built, and tsc
// checks them. A reviewer needs them, because a value can change its meaning and keep its type.
export function importsOf(file, text, { types = false } = {}) {
  const found = []
  // An apostrophe in a comment would look like the start of a path.
  const code = text.replace(/\/\*[\s\S]*?\*\/|(^|\s)\/\/.*$/gm, ' ')
  for (const [, clause, from] of code.matchAll(/\b(?:import|export)\b((?:\s+type\b)?[^'"`;=]*?)(?:\bfrom\s*|\(\s*|\s+)['"]([^'"]+)['"]/g)) {
    if (!types && /^\s+type\b(?!\s*(,|from))/.test(clause)) continue
    if (from.startsWith('@/')) found.push(`web/src/${from.slice(2)}`)
    else if (from.startsWith('.')) found.push(posix.join(posix.dirname(file), from))
  }
  return found
}

export const resolve = (root, path) => [path, `${path}.ts`, `${path}.tsx`, `${path}/index.ts`, `${path}/index.tsx`].find((f) => /\.\w+$/.test(f) && existsSync(`${root}/${f}`))

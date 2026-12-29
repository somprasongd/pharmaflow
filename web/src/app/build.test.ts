import { createHash } from 'node:crypto'
import { build, parseAst, type Rolldown } from 'vite'
import { expect, test, vi } from 'vitest'

// What a shop gets: the same build as npm run build, kept in memory. Vitest sets NODE_ENV to test,
// which would build the React for development.
vi.stubEnv('NODE_ENV', 'production')
const { output } = await build({ logLevel: 'silent', build: { write: false } }) as Rolldown.RolldownOutput
vi.unstubAllEnvs()
const modules = output.flatMap((file) => (file.type === 'chunk' ? file.moduleIds : []))
const textOf = (file: (typeof output)[number]) => (file.type === 'asset' ? String(file.source) : file.code)

test('ui/S15 the sample page and the tests are not in the app that shops get', () => {
  expect(modules.some((file) => file.endsWith('/src/app/main.tsx'))).toBe(true)
  expect(modules.filter((file) => /\/react-dom\/.*\.development\.js$/.test(file))).toEqual([])
  expect(modules.filter((file) => /\/src\/(samples\/|ui\/testing|.*\.test\.)/.test(file))).toEqual([])
  expect(output.map((file) => file.fileName).filter((name) => name.endsWith('.html'))).toEqual(['index.html'])
  // A class that only the sample page has, and one that only a test names.
  for (const file of output) expect(textOf(file)).not.toMatch(/\.samples\b|\.text-red-600\b/)
})

test('OFF-01/S1 the worker has every file of this build with its hash, and needs no other file', () => {
  const worker = output.find((file) => file.fileName === 'sw.js')
  if (worker?.type !== 'chunk') throw new Error('no sw.js')
  const files = output.filter((file) => file !== worker).map((file) => [
    file.fileName === 'index.html' ? '/' : `/${file.fileName}`,
    `sha256-${createHash('sha256').update(file.type === 'asset' ? file.source : file.code).digest('base64')}`,
  ] as const)
  expect(['.js', '.css', '.woff2', '.svg'].filter((kind) => !files.some(([path]) => path.endsWith(kind)))).toEqual([])
  // src/sw.ts knows the type of these only.
  expect(files.filter(([path]) => path !== '/' && !/\.(js|css|woff2?|svg)$/.test(path))).toEqual([])
  const listed = [...worker.code.matchAll(/["'`]?(\/[^"'`:{},]*)["'`]?:["'`](sha256-[^"'`]+)["'`]/g)].map(([, path, hash]) => [path, hash])
  expect(listed.toSorted()).toEqual(files.toSorted())
  expect([worker.imports, worker.dynamicImports, worker.exports]).toEqual([[], [], []])
})

test('OFF-01/S14 fonts and pictures have their own hash as name, so that the worker of another version knows them too', () => {
  const files = output.filter((file) => file.fileName !== 'sw.js' && file.fileName !== 'index.html')
  // The page loads its one script and its style sheet at once.
  expect(files.filter((file) => file.type === 'chunk')).toHaveLength(1)
  for (const file of files) if (file.type === 'asset' && !file.fileName.endsWith('.css')) expect(file.fileName).toContain(`-${createHash('sha256').update(file.source).digest('base64url')}.`)
})

test('OFF-01/S19 the program tells its version with every request', () => {
  // Only what main.tsx calls gets into the build.
  expect(output.filter((file) => file.fileName !== 'sw.js').map(textOf).join('')).toContain('X-Page-Version')
})

test('OFF-01/S19 the page says its version', () => {
  const page = output.filter((file) => file.fileName === 'index.html').map(textOf).join('')
  expect(page).toMatch(/<meta name="version" content="[\w-]{16}"/)
})

test.each([['1', false, 'ถอนตัวเก็บหน้าเว็บ'], ['true', true, 'ไม่ได้ใช้ค่านี้']])('OFF-01/S21 PF_WITHDRAW_OFFLINE=%s keeps files: %s, and the build says so', async (value, keeps, words) => {
  vi.stubEnv('NODE_ENV', 'production')
  vi.stubEnv('PF_WITHDRAW_OFFLINE', value)
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const built = await build({ logLevel: 'silent', build: { write: false } }) as Rolldown.RolldownOutput
  vi.unstubAllEnvs()
  const said = warn.mock.calls.flat().join()
  warn.mockRestore()
  expect(textOf(built.output.find((file) => file.fileName === 'sw.js')!).includes('":"sha256-')).toBe(keeps)
  expect(said).toContain(words)
})

test('ui/S12 the style sheet and the page that shops get load only their own files', () => {
  const read = output.filter((file) => /\.(css|html)$/.test(file.fileName)).map(textOf)
  expect(read.length).toBeGreaterThan(1)
  const loaded = read.flatMap((text) => [...text.matchAll(/(?:\burl\(\s*|@import\s*|\b(?:src|href)=)["']?([^"')\s>]+)/g)].map(([, url]) => url))
  expect(loaded.length).toBeGreaterThan(1)
  expect(loaded.filter((url) => !url?.startsWith('/assets/'))).toEqual([])
})

test('SYS-03/S69 the page has no script or style of its own, which the server tells browsers to refuse', () => {
  const page = output.filter((file) => file.fileName === 'index.html').map(textOf).join('')
  expect(page).toContain('<script')
  expect(page).not.toMatch(/<script(?![^>]*\ssrc=)|<style|<base|\sstyle=|\son\w+=|\bdata:/i)
})

test('SYS-09/S18 nothing is drawn before the script has put on the colours of this device', () => {
  const page = output.filter((file) => file.fileName === 'index.html').map(textOf).join('')
  expect(page.split('</head>')[0]).toMatch(/<script type="module" blocking="render"[^>]* src=/)
})

// The addresses in the scripts that are never loaded. An address that is not here has to be looked at.
const neverLoaded = [
  // Names that React gives the browser when it makes these elements. They only look like addresses.
  'http://www.w3.org/1998/Math/MathML',
  'http://www.w3.org/1999/xlink',
  'http://www.w3.org/2000/svg',
  'http://www.w3.org/XML/1998/namespace',
  // React and Base UI write these in an error, for a developer who wants to read more.
  'https://react.dev/errors/',
  'https://base-ui.com/production-error',
  // Dexie writes these in an error too: that the browser has no IndexedDB, and that a transaction ended too early.
  'https://tinyurl.com/y2uuvskb',
  'http://bit.ly/2kdckMn',
  // features/label compares the scheme of a source with it, so that nothing else can be opened (LBL-03/S13). It is no address.
  'https:',
]
/** Every text in the code. A name such as wS, which the build made up, is not one, and a comment loads nothing. */
function textsOf(node: unknown): string[] {
  if (typeof node !== 'object' || node === null) return []
  if (Array.isArray(node)) return node.flatMap(textsOf)
  const { type, value, regex } = node as { type?: string; value?: unknown; regex?: { pattern: string } }
  if (regex) return [regex.pattern]
  if (type === 'Literal') return typeof value === 'string' ? [value] : []
  if (type === 'TemplateElement') return [(value as { cooked?: string | null; raw: string }).cooked ?? (value as { raw: string }).raw]
  return Object.values(node).flatMap(textsOf)
}
// The one comment that browsers follow tells their developer tools where the source is.
const sources = /\/[/*][#@]\s*source(?:Mapping)?URL=(\S+)/g
const outside = (code: string) => [...textsOf(parseAst(code)), ...[...code.matchAll(sources)].map(([, address = '']) => address)].flatMap((text) => text.match(/\b(?:https?|wss?):[^\s"'`\\)]*|(?<=^|["'`=(\s])\/\/(?:[\w[$]|$)[^\s"'`\\)]*/gi) ?? [])

test('ui/S12 the scripts that shops get, with those of the libraries, name no address on the internet', () => {
  const scripts = output.filter((file) => /\.[cm]?js$/.test(file.fileName)).map(textOf)
  expect(scripts.join('')).toContain('PharmaFlow')
  expect([...new Set(scripts.flatMap(outside))].toSorted()).toEqual(neverLoaded.toSorted())
})

test('ui/S12 every way that a script names an address on the internet is found', () => {
  const ways = ['s.src="https://a.example/x.js"', "import('http://a.example/x.js')", 'new WebSocket(`wss://a.example`)', '"ws://"+host', '"HTTPS:"+rest', 's.src="//a.example/x.js"', 's.src=`//${host}/x.js`', '`//a.example/${name}`', '"<script src=//a.example/x.js>"', '"url(//a.example/x.woff2)"', 's.src="//$HOST/x.js"', '/https:\\/\\/a.example/.source', 'x()\n//# sourceMappingURL=https://a.example/x.js.map']
  expect(ways.filter((way) => outside(way).length === 0)).toEqual([])
  expect(['"/assets/x.js"', '`/api/${id}`', 'a.replace(/\\//g,"")', 'x = a ? wS : b', 'x = { ws: 1 }'].flatMap(outside)).toEqual([])
})

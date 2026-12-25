import { expect, test } from 'vitest'

// The text of every file that ends up in the app, so a rule also holds for screens written later.
const files = Object.entries(import.meta.glob<string>(['/index.html', '/src/**/*.{ts,tsx,css}', '!/src/**/*.test.*', '!/src/ui/testing.tsx', '!/src/api/**'], { query: '?raw', import: 'default', eager: true }))

// Every style sheet the app may import: ours, those of the design system and those of libraries.
const sheets = Object.fromEntries(
  Object.entries({
    ...import.meta.glob<string>('/src/**/*.css', { query: '?raw', import: 'default', eager: true }),
    ...import.meta.glob<string>('/../design-system/*.css', { query: '?raw', import: 'default', eager: true }),
    ...import.meta.glob<string>(['/../node_modules/tailwindcss/index.css', '/../node_modules/@fontsource/ibm-plex-sans-thai{,-looped}/*.css'], { query: '?raw', import: 'default', eager: true }),
  }).map(([path, text]) => [path.replace(/^(\/|\.\.\/)+/, ''), text.replaceAll(/\/\*[\s\S]*?\*\//g, '')]),
)
const fileOf = (name: string, from: string) => {
  if (name.startsWith('.')) return new URL(name, `file:///${from}`).pathname.slice(1)
  if (name === 'tailwindcss') return 'node_modules/tailwindcss/index.css'
  return name.replace(/^@pharmaflow\/design-system\//, 'design-system/').replace(/^@fontsource\//, 'node_modules/@fontsource/')
}
/** The sheet and all it imports, directly or through others. A sheet we cannot read is an error. */
function imported(sheet: string): string[] {
  const text = sheets[sheet]
  if (text === undefined) throw new Error(`the app imports ${sheet}, and this test does not read it`)
  return [sheet, ...[...text.matchAll(/@import\s+(?:url\()?["']?([^"');\s]+)/g)].flatMap(([, name = '']) => imported(fileOf(name, sheet)))]
}
const inApp = [...new Set(files.flatMap(([file, text]) => [...text.matchAll(/^import .*?["']([^"']+\.css)["']/gm)].flatMap(([, name = '']) => imported(fileOf(name, file.slice(1))))))]

const using = (rule: RegExp, allowed: Record<string, RegExp> = {}) =>
  files.flatMap(([file, text]) => text.split('\n').filter((line) => rule.test(allowed[file] ? line.replace(allowed[file], '') : line)).map((line) => `${file}: ${line.trim()}`))

test('reads the files of the app', () => {
  expect(files.map(([file]) => file)).toEqual(expect.arrayContaining(['/index.html', '/src/app/app.tsx', '/src/app/styles.css', '/src/ui/notice.tsx']))
  expect(inApp).toEqual(expect.arrayContaining(['src/app/styles.css', 'design-system/tokens.css', 'design-system/themes.css', 'node_modules/tailwindcss/index.css']))
})

/** What an element is given, without the values: those are in quotes or braces, and may have a > in them. */
function given(text: string) {
  let names = ''
  let quote = ''
  let depth = 0
  for (const char of text) {
    if (quote) quote = char === quote ? '' : quote
    else if (char === '{') depth++
    else if (char === '}') depth--
    else if (depth) continue
    else if (char === '"' || char === "'") quote = char
    else if (char === '>') break
    else names += char
  }
  return names
}
/** The elements in this text that can be pressed, also inside a value of another one. */
const pressed = (text: string) =>
  [...text.matchAll(/<([a-z]\w*)\b/g)].filter(({ 0: start, index }) => /\bon(Click|DoubleClick|Pointer\w+|Mouse\w+)=/.test(given(text.slice(index + start.length)))).map(([, tag]) => tag)

test('ui/S1 only elements that the keyboard reaches can be pressed', () => {
  expect(files.flatMap(([file, text]) => pressed(text).filter((tag) => !/^(button|a|input|select)$/.test(tag ?? '')).map((tag) => `${file} ${tag}`))).toEqual([])
})

test('ui/S1 every way to write an element that can be pressed is found', () => {
  const ways = [
    '<div onClick={open}>',
    '<div className="[&>svg]:size-4" onClick={open}>',
    "<div className='[&>svg]:size-4' onClick={open}>",
    '<div className={`[&>svg]:size-4 ${look}`} onClick={open}>',
    '<div ref={(it) => keep(it)} onClick={open}>',
    '<div\n  className="a > b"\n  onPointerDown={open}\n>',
    '<div data-x={a > b} onClick={open}>',
    '<div className={count > 0 ? "a" : `b ${c}`} style={{ width: a > b ? 1 : 2 }} onClick={open}>',
    '<Card action={<div onClick={open} />} />',
  ]
  for (const way of ways) expect(pressed(way), way).toEqual(['div'])
  expect(pressed('<div className="a"><button onClick={open}>')).toEqual(['button'])
  expect(pressed('<button icon={<div onClick={open} />} onClick={open}>')).toEqual(['button', 'div'])
  expect(pressed('<Button onClick={open}>')).toEqual([])
  expect(pressed('<div className={a > b ? c : d}><Button onClick={open}>')).toEqual([])
})

const noRing = /\boutline-(none|hidden|0)\b|outline(-width|-style)?:\s*(none|0)/
test('ui/S1 nothing hides the focus ring or changes the order of Tab', () => {
  expect(using(noRing)).toEqual([])
  expect(using(/tabIndex=\{?["']?[1-9]/)).toEqual([])
  expect(inApp.filter((sheet) => !sheet.startsWith('node_modules/') && noRing.test(sheets[sheet] ?? ''))).toEqual([])
})

const property = '(?:bg|text|border(?:-[xytrblse])?|outline|ring|fill|stroke|accent|decoration|divide|caret|placeholder|from|via|to|shadow)'
const status = new RegExp(`\\b${property}-(block|destructive|warn)\\b|--(color-)?(block|destructive|warn)\\b`)
// A colour that is written out: a name of ours for a raw colour, a value in brackets, or a style.
const raw = new RegExp([
  /-(plum|leaf|neutral|red|amber|green)-\d+/,
  /\b(bg|text|border)-(white|black)\b/,
  /#[0-9a-f]{3,8}\b(?=['"\];_)])/,
  /\b(rgb|hsl|hwb|lab|lch|oklab|oklch|color|color-mix)a?\(/,
  /(?<![\w-])dark:/,
  // text-[red] is a colour, text-[1.5rem] and text-[length:...] are not.
  new RegExp(`\\b${property}-\\[(?!length:|calc\\(|min\\(|max\\(|clamp\\(|[\\d.-])`),
  /\[[\w-]*(color|background|fill|stroke)[\w-]*:(?!var\()/,
  /\b(color|background|backgroundColor|border\w*Color|outlineColor|fill|stroke)["']?\s*[:=]\s*\{?["'`](?!none|currentColor|transparent|inherit)/,
].map((part) => part.source).join('|'), 'i')

test('ui/S8 red and yellow only come from the parts that block, warn or show a wrong field', () => {
  const wrongField = /aria-invalid:border-destructive\b/g
  expect(using(status, {
    '/src/ui/notice.tsx': /-(block|warn)-(surface|border|foreground)\b/g,
    '/src/ui/field.tsx': /\btext-block\b/g,
    '/src/ui/input.tsx': wrongField,
    '/src/ui/checkbox.tsx': wrongField,
    '/src/ui/radio-group.tsx': wrongField,
  })).toEqual([])
})

test('ui/S8 screens name colours by what they are for', () => {
  // DESIGN.md, Known Gaps: the curtain behind a dialog has no name for what it does yet.
  expect(using(raw, { '/src/ui/dialog.tsx': /\bbg-plum-950\/50/ })).toEqual([])
})

const found = (rule: RegExp, texts: string[]) => texts.filter((text) => rule.test(text))

test('ui/S8 every way to write a colour is found', () => {
  const reds = ['bg-block', 'hover:bg-block-surface', 'bg-(--block)', 'text-(--color-warn)', 'border-[var(--destructive)]', 'color: var(--block)', 'bg-[--warn]']
  expect(found(status, reds)).toEqual(reds)
  const raws = ['text-[red]', 'bg-[#f00]', 'bg-[#f00]/50', 'text-[color:red]', 'bg-(--color-red-600)', 'text-red-600', '[color:red]', '[background-color:#fff]', "style={{ color: 'red' }}", 'fill="red"', 'bg-[rgb(1_2_3)]', 'dark:bg-card', 'text-black', 'shadow-[red]']
  expect(found(raw, raws)).toEqual(raws)
  expect(found(new RegExp(`${status.source}|${raw.source}`, 'i'), ['text-[1.5rem]', 'max-w-[26rem]', 'text-foreground', 'bg-primary', '[scrollbar-color:var(--bar-hover)_transparent]', 'fill="none"', 'stroke="currentColor"', 'border-l-3', 'unblock', 'text-(length:--control)'])).toEqual([])
})

test('ui/S12 nothing comes from the internet', () => {
  const internet = /(https?:|["'(]\s*)\/\/[\w.-]+/
  expect(using(internet)).toEqual([])
  expect(inApp.filter((sheet) => internet.test(sheets[sheet] ?? ''))).toEqual([])
  // Whatever a style sheet loads is packed next to it.
  const loaded = inApp.flatMap((sheet) => [...(sheets[sheet] ?? '').matchAll(/\burl\(\s*["']?([^"')]*)/g)].map(([, url]) => url))
  expect(loaded.length).toBeGreaterThan(0)
  expect(loaded.filter((url) => !url?.startsWith('./files/'))).toEqual([])
})

test('ui/S12 both fonts are packed in both weights', () => {
  for (const family of ['ibm-plex-sans-thai', 'ibm-plex-sans-thai-looped']) for (const weight of [400, 600]) expect(inApp).toContain(`node_modules/@fontsource/${family}/${weight}.css`)
})

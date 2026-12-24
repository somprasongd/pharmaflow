import { expect, test } from 'vitest'

// The text of every file that ends up in the app, so a rule also holds for screens written later.
const files = Object.entries(import.meta.glob<string>(['/index.html', '/src/**/*.{ts,tsx,css}', '!/src/**/*.test.*', '!/src/api/**'], { query: '?raw', import: 'default', eager: true }))
const styles = files.find(([file]) => file.endsWith('styles.css'))?.[1] ?? ''
const fontStyles = import.meta.glob<string>('/../node_modules/@fontsource/ibm-plex-sans-thai{,-looped}/[46]00.css', { query: '?raw', import: 'default', eager: true })

const using = (rule: RegExp, allowed: Record<string, RegExp> = {}) =>
  files.flatMap(([file, text]) => text.split('\n').filter((line) => rule.test(allowed[file] ? line.replace(allowed[file], '') : line)).map((line) => `${file}: ${line.trim()}`))

test('reads the files of the app', () => {
  expect(files.map(([file]) => file)).toEqual(expect.arrayContaining(['/index.html', '/src/app/app.tsx', '/src/app/styles.css', '/src/ui/notice.tsx']))
})

test('ui/S1 only elements that the keyboard reaches can be pressed', () => {
  const all = files.map(([file, text]) => [file, text.replaceAll('=>', '')] as const)
  const pressed = all.flatMap(([file, text]) => [...text.matchAll(/<([a-z]\w*)\b[^<>]*\bon(Click|DoubleClick|Pointer\w+|Mouse\w+)=/g)].map(([, tag]) => `${file} ${tag}`))
  expect(pressed.filter((p) => !/ (button|a|input|select)$/.test(p))).toEqual([])
})

test('ui/S1 nothing hides the focus ring or changes the order of Tab', () => {
  expect(using(/\boutline-(none|hidden|0)\b|outline:\s*(none|0)|tabIndex=\{?["']?[1-9]/)).toEqual([])
})

const property = '(?:bg|text|border(?:-[xytrblse])?|outline|ring|fill|stroke|accent|decoration|divide|caret|placeholder|from|via|to)'

test('ui/S8 red and yellow only come from the parts that block, warn or show a wrong field', () => {
  expect(using(new RegExp(`\\b${property}-(block|destructive|warn)\\b|var\\(--(color-)?(block|destructive|warn)`), {
    '/src/ui/notice.tsx': /-(block|warn)-(surface|border|foreground)\b/g,
    '/src/ui/field.tsx': /aria-invalid:border-destructive|\btext-block\b/g,
  })).toEqual([])
})

test('ui/S8 screens name colours by what they are for', () => {
  // DESIGN.md, Known Gaps: the curtain behind a dialog has no name for what it does yet.
  const curtain = /backdrop:bg-plum-950\/50/
  const unnamed = { '/src/ui/confirm-dialog.tsx': curtain, '/src/app/shell.tsx': curtain }
  expect(using(/-(plum|leaf|neutral|red|amber|green)-\d+|\b(bg|text|border)-(white|black)\b|#[0-9a-f]{3,8}\b(?=['"\];])|\b(rgb|hsl|oklch)a?\(|(?<![\w-])dark:/i, unnamed)).toEqual([])
})

test('ui/S12 nothing comes from the internet', () => {
  expect(using(/(https?:|["'(])\/\/[\w.-]+\.\w/)).toEqual([])
  const sources = Object.values(fontStyles).flatMap((text) => [...text.matchAll(/url\(([^)]*)\)/g)].map(([, url]) => url))
  expect(sources.length).toBeGreaterThan(0)
  expect(sources.filter((url) => !url?.startsWith('./files/'))).toEqual([])
})

test('ui/S12 both fonts are packed in both weights', () => {
  for (const family of ['ibm-plex-sans-thai', 'ibm-plex-sans-thai-looped']) for (const weight of [400, 600]) expect(styles).toContain(`@import "@fontsource/${family}/${weight}.css";`)
})

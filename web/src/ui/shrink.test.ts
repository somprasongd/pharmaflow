// @vitest-environment happy-dom
import { beforeEach, expect, test, vi } from 'vitest'
import { maxPicked, shrink } from './shrink'

// No picture is opened here: a file says in its text how large it is, and what is drawn is written down.
let drawn: unknown[]
let canMake: boolean

beforeEach(() => {
  drawn = []
  canMake = true
  vi.stubGlobal('createImageBitmap', async (blob: Blob) => {
    const [width, height] = (await blob.text()).split('x').map(Number)
    if (!width || !height) throw new Error('not a picture')
    return { width, height, close: () => drawn.push('closed') }
  })
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => {
    const pen = { fillStyle: '', fillRect: (...at: number[]) => drawn.push([pen.fillStyle, ...at]), drawImage: (_: unknown, ...at: number[]) => drawn.push(at) }
    return pen as unknown as GPUCanvasContext
  })
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (this: HTMLCanvasElement, done, type) {
    done(canMake ? new Blob([`${this.width}x${this.height}`], { type }) : null)
  })
})

const picked = (content: string, type = 'image/png', name = 'สมมติ') => new File([content], name, { type })

test.each([
  ['lying', '4000x3000', 400, 300],
  ['standing', '3000x4000', 300, 400],
  ['one point too long', '401x401', 400, 400],
  ['just as long', '400x200', 400, 200],
  ['small already', '120x80', 120, 80],
  ['a line', '5000x1', 400, 1],
])('PRD-01/S63 a picture that is %s: drawn anew as a JPEG on white, no longer than 400 points and never made larger', async (_, size, width, height) => {
  const small = await shrink(picked(size))
  if (!(small instanceof Blob)) throw new Error(small.title)
  expect([small.type, await small.text()]).toEqual(['image/jpeg', `${width}x${height}`])
  expect(drawn).toEqual([['white', 0, 0, width, height], [0, 0, width, height], 'closed'])
})

test.each<[string, File, RegExp]>([
  ['HEIC', picked('40x30', 'image/heic'), /HEIC.*จับภาพหน้าจอ/],
  ['HEIC that the computer does not know', picked('40x30', '', 'IMG_1.HEIC'), /HEIC.*จับภาพหน้าจอ/],
  ['another type', picked('40x30', 'image/gif'), /ไม่ใช่รูป JPEG, PNG หรือ WebP.*เลือกไฟล์อื่น/],
  ['no picture inside', picked('broken'), /เปิดรูปนี้ไม่ได้.*ถ่ายใหม่/],
])('PRD-01/S64 %s: why, and what to do', async (_, file, words) => {
  expect(Object.values(await shrink(file)).join(' ')).toMatch(words)
  expect(drawn).toEqual([])
})

test('PRD-01/S64 more than 30 MB is not even opened, and a browser that cannot make the small one says so', async () => {
  const sized = (value: number) => Object.defineProperty(picked('40x30'), 'size', { value })
  expect(await shrink(sized(maxPicked + 1))).toMatchObject({ title: 'ไฟล์รูปนี้ใหญ่เกิน 30 MB' })
  expect(drawn).toEqual([])
  expect(await shrink(sized(maxPicked))).toBeInstanceOf(Blob)
  canMake = false
  expect(await shrink(picked('40x30'))).toMatchObject({ title: expect.stringContaining('เปิดรูปนี้ไม่ได้') as string })
})

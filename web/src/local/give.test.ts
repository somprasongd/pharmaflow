import { expect, test } from 'vitest'
import type { Role } from '@/api/api.gen.schemas'
import { ceilingOf } from './give'

test.each<[Role[], boolean, number | 'unlimited']>([
  [['owner'], true, 'unlimited'], [['owner', 'pharmacist'], true, 'unlimited'], [['owner'], false, 0], [['owner', 'pharmacist'], false, 1000],
  [['pharmacist'], true, 1000], [['pharmacist'], false, 1000], [['assistant'], true, 0], [['assistant'], false, 0], [['accountant'], true, 0], [[], true, 0],
])('POS-02/S85 %j with the right %s may give %s', (roles, mayExceedDiscount, ceiling) => expect(ceilingOf({ roles, mayExceedDiscount })).toBe(ceiling))

test('POS-02/S85 the server has the same number', () => {
  const [server] = Object.values(import.meta.glob<string>('/../internal/modules/sale/check.go', { query: '?raw', import: 'default', eager: true }))
  expect(Number(/pharmacistCeiling = (\d+)/.exec(server!)?.[1])).toBe(ceilingOf({ roles: ['pharmacist'], mayExceedDiscount: false }))
})

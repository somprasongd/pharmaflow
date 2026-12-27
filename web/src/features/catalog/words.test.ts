import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { dosageForms } from '@/ui/product-words'
import { legalClasses } from './words'

test('PRD-01/S20 the names of the legal classes are those of the central data', () => {
  const data = readFileSync(new URL('../../../../db/migrations/00011_drugref_first_data.sql', import.meta.url), 'utf8')
  const [, list = ''] = /insert into drugref\.legal_class \(code, name_th, rank\) values\r?\n([^;]*);/.exec(data) ?? []
  expect([...list.matchAll(/\('(\w+)', '([^']+)'/g)].map(([, code, name]) => [code, name])).toEqual(legalClasses)
})

test('OFF-01/S63 the names of the dosage forms are those of the central data', () => {
  const data = readFileSync(new URL('../../../../db/migrations/00011_drugref_first_data.sql', import.meta.url), 'utf8')
  const [, list = ''] = /insert into drugref\.dosage_form \(code, name_th, route, area\) values\r?\n([^;]*);/.exec(data) ?? []
  expect([...list.matchAll(/\('(\w+)', '([^']+)'/g)].map(([, code, name]) => [code, name])).toEqual(dosageForms)
})

// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test, vi } from 'vitest'
import { AppView } from './app'
import type { Right } from './menu'

vi.mock('@/features/catalog/products-page', () => ({ ProductsPage: (props: object) => JSON.stringify(props) }))

test.each<[Right[], boolean, boolean]>([[['sell'], false, false], [['edit-products'], true, false], [['classify-drugs'], false, true], [['edit-products', 'classify-drugs'], true, true]])('PRD-03/S36 the rights %s decide who may change and who may confirm', (rights, mayEdit, mayClassify) => {
  const html = renderToStaticMarkup(<QueryClientProvider client={new QueryClient()}><AppView path="/catalog/products" rights={new Set(rights)} /></QueryClientProvider>)
  expect(html.replaceAll('&quot;', '"')).toContain(JSON.stringify({ mayEdit, mayClassify }).slice(1))
})

test.each<[Right[], boolean]>([[['edit-products', 'classify-drugs', 'sell'], false], [['edit-prices'], true]])('PRD-08/S18 the rights %s decide who sees the prices', (rights, mayPrice) => {
  const html = renderToStaticMarkup(<QueryClientProvider client={new QueryClient()}><AppView path="/catalog/products" rights={new Set(rights)} /></QueryClientProvider>)
  expect(html.replaceAll('&quot;', '"')).toContain(`"mayPrice":${mayPrice}`)
})

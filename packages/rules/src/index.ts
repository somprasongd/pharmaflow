// The rules of a sale (docs/adr/0007-sale-rules-on-terminal.md). They take data and give an answer, and know no screen,
// network, database or clock.
export { priceLine, type LineToPrice, type PricedLine, type ProductToPrice, type ShopPrice } from './price/line-price'

/** Every bill keeps it. It goes up by one whenever the rules may give another answer to the same data. */
export const rulesVersion = 1

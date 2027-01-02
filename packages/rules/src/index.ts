// The rules of a sale (docs/adr/0007-sale-rules-on-terminal.md). They take data and give an answer, and know no screen,
// network, database or clock.
export { checkSale, leftOf, whatStops, type Approval, type CheckedSale, type Left } from './gates/check-sale'
export { type DrugFacts, type Ingredient, type Interaction, type InteractionFacts, type PatientTopic, type PatientWarning } from './checks/drug-facts'
export { coverageOf, isOfCoverage, type Checked, type Coverage, type DrugCovered, type Subject, type SubjectCovered } from './coverage/coverage'
export { takesWarfarin } from './gates/law'
export { mayBeDrug } from './gates/kind'
export { lookedAt, type Looked } from './gates/looked'
export { isPharmacistHere } from './gates/pharmacist'
export { isToSee, type Finding, type FoundForPatient, type FoundInteraction, type InDateItem, type OfPrescription, type OverLimit, type Post, type PrescriptionField, type ProductToSell, type ReleasedBy, type SaleBill, type SaleFacts, type SaleLine, type Staff } from './gates/sale'
export { isNoWorse, pairOf, wholeOf, whyLost, type Lost, type Seal, type SeenPair } from './gates/seal'
export { mayBeSaid } from './gates/stock'
export { asksOfWarfarin } from './gates/warfarin'
export { isAnswer, isOfWarfarin, isText, nothingAsked, topics, warfarinIn, type Answer, type Answers, type Gap, type KnownCodes, type Named, type OfWarfarin, type Topic } from './history/answers'
export { type AskedOnFile, type FileGap, type FileState, type FileTopic, type OnFile } from './history/on-file'
export { takeLots, type BillToTake, type LineToTake, type LotInShop, type PickedLot, type ShortLine, type TakenLot, type TakenLots } from './lots/take-lots'
export { priceBill, type Ask, type BillLine, type BillToPrice, type LineInBill, type PricedBill } from './price/bill-discount'
export { priceLines, type LineOfBill } from './price/bill-lines'
export { type ChargedLine, type NoDiscount } from './price/line-override'
export { priceLine, type LineToPrice, type PricedLine, type ProductToPrice, type ShopPrice } from './price/line-price'
export { roundCash, type CashToRound, type RoundedCash } from './price/round-cash'

/** Every bill keeps it. It goes up by one whenever the rules may give another answer to the same data. */
export const rulesVersion = 27

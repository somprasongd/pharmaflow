import { Construction, Lock } from 'lucide-react'
import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useState, type MouseEvent, type ReactNode } from 'react'
import { BillQueue } from '@/features/bills/bill-queue'
import type { SameAs } from '@/features/bills/bill-details'
import { paperRights } from '@/features/bills/bill-words'
import { BillsPage } from '@/features/bills/bills-page'
import { OwnerList } from '@/features/bills/owner-list'
import { AddProducts } from '@/features/catalog/add-products'
import { MergeFromBill } from '@/features/catalog/merge-from-bill'
import { ProductsPage, type ProductStock } from '@/features/catalog/products-page'
import { SendPicture, UnsentPictures } from '@/features/catalog/send-picture'
import { WaitingPictures } from '@/features/catalog/waiting-pictures'
import { CustomersPage } from '@/features/customer/customers-page'
import { StuckCustomers, useStuckCustomers } from '@/features/customer/stuck-customers'
import { ProductLabels } from '@/features/label/product-labels'
import type { LabelPreviewer } from '@/features/label/write-label'
import { SystemStatus } from '@/features/ops/system-status'
import { DutyPage, DutyToday } from '@/features/org/duty-page'
import { SettingsPage } from '@/features/org/settings-page'
import { StaffPage } from '@/features/org/staff-page'
import { findProducts, productWords } from '@/features/purchase/product-search'
import { ProposalsPage } from '@/features/purchase/proposals-page'
import { ReceiptsPage } from '@/features/purchase/receipts-page'
import { ReceivePage } from '@/features/purchase/receive-page'
import { SearchPick } from '@/features/purchase/search-pick'
import { SuppliersPage } from '@/features/purchase/suppliers-page'
import { PendingPage, usePending } from '@/features/report/pending-page'
import { ShiftsPage } from '@/features/shifts/shifts-page'
import { Backorders } from '@/features/stock/backorders'
import { CorrectLot } from '@/features/stock/correct-lot'
import { HeldPage } from '@/features/stock/held-page'
import { LotsPage, type ProductFinder } from '@/features/stock/lots-page'
import { productIn } from '@/features/stock/lot-words'
import { BalanceInDetails, BalanceInRow, BalancesProblem } from '@/features/stock/product-balance'
import { nameKey } from '@/features/stock/product-lots'
import type { LotEditor } from '@/features/purchase/receipt-view'
import type { EditorProps } from '@/features/purchase/receipt-editor'
import type { Adder } from '@/features/purchase/use-adding'
import { Button } from '@/ui/button'
import { Empty } from '@/ui/empty'
import { LabelPreview } from '@/ui/label-paper'
import { Page } from '@/ui/page'
import type { ProductToSell } from '@/api/api.gen.schemas'
import type { Server } from './gate'
import { follow, navigate, usePath, useSearch } from './location'
import { mayOpen, menuFor, pageAt, type Right } from './menu'
import { NeedsServer } from './needs-server'
import { BillLeft, SellPage, type Selling } from './selling'
import { Shell } from './shell'

/** person: their menu, for the bar. server: whether it is there, and whether it knows this person. */
type AppProps = { rights: ReadonlySet<Right>; person?: ReactNode; shopId?: number; selling?: Selling; server?: Server; onLock?: () => void }

/** The label as the page to sell on prints it. What is only known at a sale is left to write by hand. */
const labelPreview: LabelPreviewer = ({ size, onFit, ...on }) => <LabelPreview on={{ ...on, day: '', taker: '', quantity: '', pharmacist: '' }} size={size} onFit={onFit} />

/** What finds the drug whose label somebody copies. */
const drugFinder: ProductFinder = (onPick) => <SearchPick label="ค้นยาที่จะคัดลอกฉลาก" name="products" ask={findProducts} keyOf={({ id }) => id} textOf={productWords} onPick={onPick} />

/** What the details of a product show of its labels. Only the work on labels opens the list with the ids of products (products in internal/server/pending.go). */
const labelsFor = (rights: ReadonlySet<Right>, search = '') => {
  const asked = new URLSearchParams(search)
  // Those that a till added are opened for what the till sent, and not for their labels.
  const ids = asked.get('fromTill') === 'true' ? [] : asked.getAll('ids')
  return (productId: number, version?: number) => <ProductLabels productId={productId} version={version} mayChoose={rights.has('classify-drugs')} renderPreview={labelPreview} finder={drugFinder} isAsked={ids.includes(`${productId}`)} />
}

/** What a receipt opens to correct a lot. */
const lotEditor: LotEditor = (asked) => <CorrectLot {...asked} />

/** What a page searches a product with, as the page that receives goods does. A scan stays in the field, with what it found below. */
const finderFor = (label: string): ProductFinder => (onPick) => (
  <SearchPick label={label} name="products" ask={findProducts} keyOf={({ id }) => id} textOf={productWords} onPick={onPick} onEnter={() => false}
    renderAfter={(_, { isNone, isCode }) => isNone && isCode && <p className="text-sm">ไม่พบ Barcode นี้ ลองค้นด้วยชื่อบนกล่อง</p>} />
)
const lotFinder = finderFor('ยิง Barcode หรือค้นสินค้า เพื่อดูทุก Lot ที่ยังมีของ')
const mainFinder = finderFor('ยิง Barcode หรือค้นชื่อสินค้าที่มีอยู่')

/** What a bill opens to say which product something is that a device added. */
const sameFor = (rights: ReadonlySet<Right>, onOpen: (productId: number, isHere: boolean) => void): SameAs => (asked) => <MergeFromBill {...asked} finder={mainFinder} find={findProducts} mayClassify={rights.has('classify-drugs')} mayPrice={rights.has('edit-prices')} onOpen={onOpen} />

export function App(props: AppProps) {
  const [path, search] = [usePath(), useSearch()]
  const sale = pageAt('/sale')
  // Who may sell begins there. The address without a page is replaced, so that going back does not come here again.
  const isHome = path === '/' && !!sale && mayOpen(props.rights, sale)
  useEffect(() => {
    if (!isHome) return
    history.replaceState(null, '', '/sale')
    dispatchEvent(new PopStateEvent('popstate'))
  }, [isHome])
  return <AppView path={isHome ? '/sale' : path} search={isHome ? '' : search} {...props} />
}

/** What the page that receives goods opens to add a product. */
const adderFor = (rights: ReadonlySet<Right>): Adder => (asked) => <AddProducts {...asked} renderLabels={labelsFor(rights)} stock={(product) => stockOf().inDetails(product, [product.id])} mayEdit={rights.has('edit-products')} mayClassify={rights.has('classify-drugs')} mayPrice={rights.has('edit-prices')} />

/** How many there are, in the list of products and in the details. */
const stockOf = (toLots?: (product: ProductToSell, typed: string) => void): ProductStock => ({
  inRow: (product, among) => <BalanceInRow product={product} among={among} />,
  inDetails: (product, among, typed) => <BalanceInDetails product={product} among={among} onLots={toLots && typed !== undefined ? () => toLots(product, typed) : undefined} />,
  problem: (pages) => <BalancesProblem pages={pages} />,
})

/** What the page that receives goods shows at a product. */
const photo: EditorProps['photo'] = ({ id, ...product }) => <SendPicture productId={id} {...product} isSmall />

/** Where a link that the server sent goes, when that is a page of this program. */
export function linkTo(address: string) {
  const url = URL.canParse(address, location.origin) ? new URL(address, location.origin) : undefined
  if (url?.origin !== location.origin || !pageAt(url.pathname)) return undefined
  const href = url.pathname + url.search + url.hash
  return { href, onClick: (event: MouseEvent) => { follow(event, href) } }
}

export function AppView({ path: typed, search = '', rights, person, shopId, selling, server, onLock }: AppProps & { path: string; search?: string }) {
  // Somebody may type /sale/ for /sale.
  const path = typed.replace(/(?<=.)\/+$/, '')
  const groups = menuFor(rights)
  const closed = pageAt(path)
  const page = closed && mayOpen(rights, closed) ? closed : undefined
  /** This device let them in by itself, so no request of a page would be theirs. */
  const isOwn = !!server?.onPin
  const pending = usePending(path, isOwn)
  const stuck = useStuckCustomers(rights.has('view-customers'))
  const hasStuck = stuck.n !== 0 || !!stuck.late
  const maySend = !isOwn && (rights.has('receive-goods') || rights.has('count-stock'))
  // While it is asked again after nothing but failures, nobody knows either.
  const isUnknown = isOwn || !!pending.error || (!pending.data && pending.errorUpdateCount > 0)
  useEffect(() => {
    document.title = page ? `${page.title} · PharmaFlow` : 'PharmaFlow'
  }, [page])
  const note = isOwn && !server.isAway ? 'หน้าอื่นนอกจากขายเปิดได้เมื่อใส่ PIN กับเซิร์ฟเวอร์' : server?.isAway ? 'ติดต่อเซิร์ฟเวอร์ไม่ได้ ตอนนี้ใช้ได้เฉพาะหน้าขาย' : undefined
  /** For whom a printed label was. As the server decides it. */
  const seesHealth = rights.has('view-health')
  const seesPeople = rights.has('sell') || seesHealth
  const scope = selling?.me.salesScope
  const toBill = mayOpen(rights, pageAt('/sale/bills')!) ? (id: number) => navigate(`/sale/bills?bill=${id}`) : undefined
  const toProduct = mayOpen(rights, pageAt('/catalog/products')!) ? (id: number, isHere = true) => navigate(`/catalog/products?ids=${id}&open=${id}${isHere ? '' : '&status=not_in_shop'}`) : undefined
  const client = useQueryClient()
  /** From which product somebody went to its lots. What they searched is kept only here, and goes with the lock: it may be a name. */
  const [left, setLeft] = useState<{ product: ProductToSell; typed: string; address: string }>()
  const back = left && productIn(search) === left.product.id ? left : undefined
  const mayLots = mayOpen(rights, pageAt('/stock/lots')!)
  const toLots = (product: ProductToSell, searched: string) => {
    const at = new URLSearchParams(search)
    at.set('product', `${product.id}`)
    const address = `${path}?${at}`
    setLeft({ product, typed: searched, address })
    client.setQueryData(nameKey(product.id), product)
    navigate(address, true) // so going back finds the product open
    navigate(`/stock/lots?product=${product.id}`)
  }
  return <Shell note={note} groups={groups} path={path} person={person} tasks={isUnknown ? null : pending.data && pending.data.length + (hasStuck ? 1 : 0)}>{maySend && <UnsentPictures isHidden={path === '/sale'} />}{content()}</Shell>

  function content() {
    if (isOwn && selling && (path === '/' || (closed && page?.path !== '/sale'))) {
      const maySell = rights.has('sell')
      return <><NeedsServer title={closed?.title} name={selling.me.name} maySell={maySell} server={server} onLock={() => onLock?.()} />{!maySell && path === '/sale' && <BillLeft bills={selling.bills} />}</>
    }
    if (path === '/' || page?.path === '/settings/system') return <SystemStatus />
    if (page?.path === '/sale' && selling) return <SellPage {...selling} />
    const toBackorders = selling && rights.has('receive-goods') ? () => navigate('/stock/receipts?view=backorders') : undefined
    if (page?.path === '/sale/bills') return <BillsPage seesHealth={seesHealth} paper={paperRights((right) => rights.has(right), selling?.me)} title={page.title} search={search} onSearch={(next, inPlace) => navigate(path + next, inPlace)} seesCosts={rights.has('view-cost')} scope={scope} mayRefund={rights.has('refund')} giver={selling && { staffId: selling.me.id, shopId: selling.me.shopId, now: () => selling.day?.clock.now().at ?? Date.now() }} maySell={rights.has('sell')} seesPeople={seesPeople} mayManage={rights.has('manage-shop')} onQueue={() => navigate('/sale/bill-queue')} onBackorders={toBackorders} onProduct={toProduct} sameAs={toProduct && rights.has('edit-products') ? sameFor(rights, toProduct) : undefined} />
    if (page?.path === '/sale/owner-list') return <OwnerList title={page.title} search={search} onSearch={(next, inPlace) => navigate(path + next, inPlace)} rights={[...rights].join(' ')} scope={scope} me={selling?.me} onQueue={() => navigate('/sale/bill-queue')} onBackorders={toBackorders} onShift={mayOpen(rights, pageAt('/sale/shifts')!) ? (id) => navigate(`/sale/shifts?shift=${id}`) : undefined} />
    if (page?.path === '/sale/shifts') return <ShiftsPage title={page.title} search={search} onSearch={(next, inPlace) => navigate(path + next, inPlace)} seesExpected={rights.has('view-expected-cash')} mayManage={rights.has('manage-shop')} mayAcknowledge={rights.has('manage-cash')} />
    if (page?.path === '/sale/bill-queue') return <BillQueue title={page.title} scope={scope} search={search} onSearch={(next, inPlace) => navigate(path + next, inPlace)} seesClosed={rights.has('view-sales-report') && rights.has('view-cost') && scope !== 'own'} seesCosts={rights.has('view-cost')} seesPeople={seesPeople} seesHealth={seesHealth} onBill={toBill} />
    if (page?.path === '/tasks') return <PendingPage title={page.title} pending={pending} linkTo={linkTo} here={<StuckCustomers {...stuck} />} isHere={hasStuck} />
    if (page?.path === '/catalog/products') return <ProductsPage title={page.title} finder={mainFinder} renderLabels={labelsFor(rights, search)} search={search} onSearch={(next, inPlace) => navigate(path + next, inPlace)} stock={stockOf(mayLots ? toLots : undefined)} back={back} maySend={maySend} onReceive={rights.has('receive-goods') ? () => navigate('/stock/receive') : undefined} mayPrice={rights.has('edit-prices')} mayEdit={rights.has('edit-products')} mayClassify={rights.has('classify-drugs')} />
    if (page?.path === '/catalog/waiting-pictures') return <WaitingPictures title={page.title} />
    if (page?.path === '/stock/receive') return <ReceivePage title={page.title} search={search} shopId={shopId} onSearch={(next) => navigate(path + next)} onConfirmed={(id) => navigate(`/stock/receipts?receipt=${id}`)} mayAdd={rights.has('edit-products')} maySetPrices={rights.has('price-on-receipt')} adder={adderFor(rights)} photo={rights.has('edit-products') ? undefined : photo} />
    if (page?.path === '/stock/receipts') return <ReceiptsPage title={page.title} search={search} onSearch={(next) => navigate(path + next)} mayReceive={rights.has('receive-goods')} mayVoid={rights.has('adjust-stock')} seesCosts={rights.has('view-cost')} onDraft={(id) => navigate(`/stock/receive?draft=${id}`)} lotEditor={lotEditor} staffId={selling?.me.id} backorders={selling && <Backorders why={new URLSearchParams(search).get('why')} onWhy={(why) => navigate(`${path}?view=backorders${why && `&why=${why}`}`, true)} staffId={selling.me.id} onGo={navigate} mayHold={rights.has('adjust-stock')} onBill={toBill} />} onDecide={rights.has('price-on-receipt') ? () => navigate('/stock/price-proposals') : undefined} />
    if (page?.path === '/stock/price-proposals') return <ProposalsPage title={page.title} onReceipt={rights.has('receive-goods') ? (id) => navigate(`/stock/receipts?receipt=${id}`) : undefined} />
    if (page?.path === '/stock/suppliers') return <SuppliersPage title={page.title} search={search} onSearch={(next) => navigate(path + next)} mayEdit={rights.has('receive-goods')} mayPay={rights.has('pay-suppliers')} />
    if (page?.path === '/stock/lots') return <LotsPage title={page.title} search={search} onSearch={(next) => navigate(path + next)} finder={lotFinder} onProduct={back && (() => navigate(back.address))} onBill={toBill} mayCorrect={rights.has('receive-goods')} holder={rights.has('adjust-stock') ? selling?.me.id : undefined} onVoided={() => navigate('/stock/receipts?status=voided')} />
    if (page?.path === '/stock/held' && selling) return <HeldPage title={page.title} staffId={selling.me.id} mayRelease={selling.me.rights.includes('dispense-controlled')} onBill={toBill} />
    if (page?.path === '/customers') return <CustomersPage title={page.title} mayMerge={rights.has('classify-drugs')} isAlike={new URLSearchParams(search).get('view') === 'alike'} onAlike={(is) => navigate(is ? '/customers?view=alike' : '/customers')} />
    if (page?.path === '/settings/shop') return <SettingsPage title={page.title} top={rights.has('record-duty-pharmacists') && <DutyToday onRecord={() => navigate('/settings/duty-pharmacists')} onStaff={() => navigate('/settings/staff')} />} />
    if (page?.path === '/settings/duty-pharmacists') return <DutyPage title={page.title} {...(rights.has('manage-shop') && { onStaff: () => navigate('/settings/staff') })} />
    if (page?.path === '/settings/staff') return <StaffPage />
    if (page) return <Page title={page.title}><Empty icon={Construction}>ยังไม่ได้สร้างหน้านี้</Empty></Page>
    if (!closed) return <Page><Empty>ไม่พบหน้านี้</Empty></Page>
    return (
      <Page>
        <Empty icon={Lock} action={rights.has('sell') ? <Button onClick={() => navigate('/sale')}>ไปหน้าขาย</Button> : <Button onClick={() => navigate('/tasks')}>ไปงานค้าง</Button>}>
          <p className="font-semibold">ไม่มีสิทธิ์เปิดหน้านี้</p>
          <p>{closed.forPharmacists ? 'หน้านี้สำหรับเภสัชกร ให้เภสัชกรเข้าใช้แล้วเปิด' : 'ให้เจ้าของปรับสิทธิ์ที่หน้าพนักงาน หรือสลับคน'}</p>
        </Empty>
        {closed.path === '/sale' && selling && <BillLeft bills={selling.bills} />}
      </Page>
    )
  }
}

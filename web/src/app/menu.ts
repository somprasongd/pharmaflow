import { Activity, Archive, BookOpen, ChartColumn, Eye, FileSearch, FileText, IdCard, Image, Layers, LayoutDashboard, ListTodo, Package, PackagePlus, ReceiptText, Send, Settings, ShoppingCart, Store, Tag, Thermometer, UserCog, Users, Wallet, Wrench, type LucideIcon } from 'lucide-react'

// The rights in docs/design/03-screens-permissions.md section 3 that decide which pages show, and what a page offers.
const rights = ['sell', 'refund', 'manage-cash', 'view-expected-cash', 'edit-products', 'edit-prices', 'classify-drugs', 'view-cost', 'receive-goods', 'price-on-receipt', 'adjust-stock', 'count-stock', 'pay-suppliers', 'view-customers', 'view-sales-report', 'view-drug-register', 'track-and-trace', 'manage-shop', 'record-duty-pharmacists', 'view-health', 'open-health-when-needed', 'edit-drug-register'] as const
export type Right = (typeof rights)[number]
export const allRights: ReadonlySet<Right> = new Set(rights)

export type MenuPage = {
  path: string
  title: string
  icon: LucideIcon
  /** One of these is enough. Everyone who is signed in may open a page without rights. */
  rights?: Right[]
  /** Only a pharmacist may hold the right (note 1 in that section), so an owner cannot give it to somebody else. */
  forPharmacists?: true
}
export type MenuGroup = { title: string; pages: MenuPage[] }

// The 21 pages of phase 1. The server uses /api and /assets, so no page may start with those.
const groups: MenuGroup[] = [
  { title: 'วันนี้', pages: [
    { path: '/dashboard', title: 'Dashboard', icon: LayoutDashboard },
    { path: '/tasks', title: 'งานค้าง', icon: ListTodo },
  ] },
  { title: 'ขาย', pages: [
    { path: '/sale', title: 'ขาย', icon: ShoppingCart, rights: ['sell'] },
    { path: '/sale/bills', title: 'บิล', icon: ReceiptText, rights: ['sell', 'view-sales-report'] },
    { path: '/sale/shifts', title: 'รอบขาย', icon: Wallet, rights: ['sell', 'manage-cash', 'view-expected-cash'] },
    { path: '/sale/owner-list', title: 'ให้เจ้าของดู', icon: Eye, rights: ['view-sales-report'] },
  ] },
  { title: 'สินค้า', pages: [
    { path: '/catalog/products', title: 'รายการสินค้า', icon: Package, rights: ['sell', 'edit-products', 'edit-prices', 'classify-drugs'] },
    { path: '/catalog/labels', title: 'ฉลากยา', icon: Tag, rights: ['sell', 'classify-drugs'] },
    { path: '/catalog/data-tools', title: 'เครื่องมือข้อมูล', icon: Wrench, rights: ['edit-products', 'classify-drugs', 'manage-shop'] },
  ] },
  { title: 'คลังและซื้อ', pages: [
    { path: '/stock/receive', title: 'รับเข้า', icon: PackagePlus, rights: ['receive-goods'] },
    { path: '/stock/receipts', title: 'ใบรับและเจ้าหนี้', icon: FileText, rights: ['receive-goods', 'pay-suppliers'] },
    { path: '/stock/suppliers', title: 'ผู้ขาย', icon: Store, rights: ['receive-goods', 'pay-suppliers'] },
    { path: '/stock/lots', title: 'Lot และวันหมดอายุ', icon: Layers, rights: ['receive-goods', 'adjust-stock'] },
    { path: '/stock/held', title: 'ของที่กัก', icon: Archive, rights: ['adjust-stock'] },
  ] },
  { title: 'ลูกค้า', pages: [
    { path: '/customers', title: 'ลูกค้าและสมาชิก', icon: Users, rights: ['view-customers'] },
  ] },
  { title: 'กฎหมาย', pages: [
    { path: '/law/registers', title: 'ขย.', icon: BookOpen, rights: ['view-drug-register'] },
    { path: '/law/track-and-trace', title: 'Track and Trace', icon: Send, rights: ['track-and-trace'], forPharmacists: true },
    { path: '/law/temperature', title: 'อุณหภูมิ', icon: Thermometer, rights: ['count-stock'] },
  ] },
  { title: 'รายงานและการเงิน', pages: [
    { path: '/reports/sales', title: 'ยอดขาย', icon: ChartColumn, rights: ['view-sales-report', 'sell'] },
  ] },
  { title: 'ตั้งค่า', pages: [
    { path: '/settings/shop', title: 'ร้าน เครื่อง และระบบ', icon: Settings, rights: ['manage-shop'] },
    { path: '/settings/staff', title: 'พนักงาน', icon: UserCog, rights: ['manage-shop'] },
  ] },
]

/** Pages that are only opened from another place, such as the pending work or the menu of the person. */
const others: MenuPage[] = [
  { path: '/sale/bill-queue', title: 'คิวตรวจบิล', icon: FileSearch, rights: ['refund'] },
  { path: '/stock/price-proposals', title: 'ข้อเสนอราคาขาย', icon: Tag, rights: ['price-on-receipt'] },
  { path: '/catalog/waiting-pictures', title: 'รูปสินค้าที่รอกดรับ', icon: Image, rights: ['edit-products'] },
  { path: '/settings/duty-pharmacists', title: 'เภสัชกรผู้มีหน้าที่', icon: IdCard, rights: ['record-duty-pharmacists'] },
  { path: '/settings/system', title: 'สถานะระบบ', icon: Activity },
]

export const mayOpen = (held: ReadonlySet<Right>, page: MenuPage) => !page.rights || page.rights.some((right) => held.has(right))

/** What this person sees. Hiding a page protects nothing: the server checks every request itself. */
export const menuFor = (held: ReadonlySet<Right>): MenuGroup[] =>
  groups
    .map((group) => ({ ...group, pages: group.pages.filter((page) => mayOpen(held, page)) }))
    .filter((group) => group.pages.length > 0)

/** The page at this address, also when this person may not open it. */
export const pageAt = (path: string) => [...groups.flatMap((group) => group.pages), ...others].find((page) => page.path === path)

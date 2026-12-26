import { Construction, Lock } from 'lucide-react'
import { useEffect, type ReactNode } from 'react'
import { ProductsPage } from '@/features/catalog/products-page'
import { SystemStatus } from '@/features/ops/system-status'
import { SettingsPage } from '@/features/org/settings-page'
import { StaffPage } from '@/features/org/staff-page'
import { Button } from '@/ui/button'
import { Empty } from '@/ui/empty'
import { Page } from '@/ui/page'
import { navigate, usePath } from './location'
import { menuFor, pageAt, type Right } from './menu'
import { Shell } from './shell'

/** person: their menu, for the bar. */
type AppProps = { rights: ReadonlySet<Right>; person?: ReactNode }

export function App(props: AppProps) {
  return <AppView path={usePath()} {...props} />
}

export function AppView({ path: typed, rights, person }: AppProps & { path: string }) {
  // Somebody may type /sale/ for /sale.
  const path = typed.replace(/(?<=.)\/+$/, '')
  const groups = menuFor(rights)
  const page = groups.flatMap((group) => group.pages).find((each) => each.path === path)
  useEffect(() => {
    document.title = page ? `${page.title} · PharmaFlow` : 'PharmaFlow'
  }, [page])
  return <Shell groups={groups} path={path} person={person}>{content()}</Shell>

  function content() {
    if (path === '/') return <SystemStatus />
    if (page?.path === '/catalog/products') return <ProductsPage title={page.title} mayPrice={rights.has('edit-prices')} mayEdit={rights.has('edit-products')} mayClassify={rights.has('classify-drugs')} />
    if (page?.path === '/settings/shop') return <SettingsPage title={page.title} />
    if (page?.path === '/settings/staff') return <StaffPage />
    if (page) return <Page title={page.title}><Empty icon={Construction}>ยังไม่ได้สร้างหน้านี้</Empty></Page>
    const closed = pageAt(path)
    if (!closed) return <Page><Empty>ไม่พบหน้านี้</Empty></Page>
    return (
      <Page>
        <Empty icon={Lock} action={<Button onClick={() => navigate('/dashboard')}>กลับ Dashboard</Button>}>
          <p className="font-semibold">ไม่มีสิทธิ์เปิดหน้านี้</p>
          <p>{closed.forPharmacists ? 'หน้านี้สำหรับเภสัชกร ให้เภสัชกรเข้าใช้แล้วเปิด' : 'ให้เจ้าของปรับสิทธิ์ที่หน้าพนักงาน หรือสลับคน'}</p>
        </Empty>
      </Page>
    )
  }
}

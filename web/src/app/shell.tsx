import { CloudOff, Menu, X } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import logo from '../../../assets/pharmaflow-logo-dark.svg'
import mark from '../../../assets/pharmaflow-mark-dark.svg'
import { IconButton } from '@/ui/button'
import { Sheet, SheetContent } from '@/ui/sheet'
import { follow } from './location'
import type { MenuGroup, MenuPage } from './menu'

// Where there is no name in bold, a line says which page is open without the colour.
const line = 'border-x-3 border-transparent aria-[current=page]:border-l-current'
// Below 1180px (73.75rem) only the icons fit. The sale page keeps that width, to leave room for the basket.
const looks = {
  full: { group: '', heading: 'px-3 pt-3.5 pb-1', item: 'h-control px-3', text: '', off: 'ml-auto size-3.5' },
  icons: { group: 'not-first:mt-1.5 not-first:border-t not-first:border-bar-hover not-first:pt-1.5', heading: 'sr-only', item: `h-control justify-center ${line}`, text: 'sr-only', off: 'absolute top-1 right-0 size-3' },
  wide: {
    group: 'max-[73.75rem]:not-first:mt-1.5 max-[73.75rem]:not-first:border-t max-[73.75rem]:not-first:border-bar-hover max-[73.75rem]:not-first:pt-1.5',
    heading: 'max-[73.75rem]:sr-only min-[73.75rem]:px-3 min-[73.75rem]:pt-3.5 min-[73.75rem]:pb-1',
    item: 'max-[73.75rem]:h-control max-[73.75rem]:justify-center max-[73.75rem]:border-x-3 max-[73.75rem]:border-transparent max-[73.75rem]:aria-[current=page]:border-l-current min-[73.75rem]:h-control-sm min-[73.75rem]:px-3',
    text: 'max-[73.75rem]:sr-only',
    off: 'max-[73.75rem]:absolute max-[73.75rem]:top-1 max-[73.75rem]:right-0 size-3 min-[73.75rem]:ml-auto',
  },
}

/** note: why only the page to sell on can be used now. */
type MenuProps = { groups: MenuGroup[]; path: string; onOpen?: () => void; note?: string | undefined }

function PageLink({ page: { path, title, icon: Icon }, current, onOpen, className, text = title, textClass = '', off, children }: { page: MenuPage; current: string; /** It needs the server, which is away: how that is shown. */ off?: string | undefined; onOpen?: () => void; className: string; text?: string; textClass?: string; children?: ReactNode }) {
  return (
    <a
      href={path}
      title={off ? `${title} · ต้องใช้เซิร์ฟเวอร์` : title}
      aria-current={path === current ? 'page' : undefined}
      onClick={(event) => { if (follow(event, path)) onOpen?.() }}
      className={`aria-[current=page]:font-semibold aria-[current=page]:text-action ${className}`}
    >
      <Icon className="size-5 shrink-0" />
      <span className={textClass}>{text}</span>
      {off && <><CloudOff aria-hidden className={`shrink-0 ${off}`} /><span className="sr-only"> ต้องใช้เซิร์ฟเวอร์</span></>}
      {children}
    </a>
  )
}

function MainMenu({ groups, path, onOpen, note, look }: MenuProps & { look: keyof typeof looks }) {
  const { group, heading, item, text, off } = looks[look]
  const nav = useRef<HTMLElement>(null)
  useEffect(() => {
    nav.current?.querySelector(`[href="${path}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [path])
  return (
    <nav ref={nav} aria-label="Menu หลัก" className="px-2 pb-4">
      {note && <p className={`px-3 py-2 text-sm ${text}`}>{note}</p>}
      {groups.map(({ title, pages }) => (
        <div key={title} className={group}>
          <h2 className={`font-display text-xs font-semibold text-bar-foreground/70 ${heading}`}>{title}</h2>
          <ul>
            {pages.map((page) => (
              <li key={page.path}>
                <PageLink page={page} current={path} onOpen={onOpen} off={note && page.path !== '/sale' ? off : undefined} textClass={text} className={`relative flex items-center gap-3 rounded-md font-display text-md transition-colors hover:bg-bar-hover aria-[current=page]:bg-bar-hover ${item}`} />
              </li>
            ))}
          </ul>
        </div>
      ))}
    </nav>
  )
}

/** To the page, or to the field in it that somebody opens it for. The name of that field says which page it is. */
const focusPage = (main: HTMLElement | null) => (main?.querySelector<HTMLElement>('[data-page-focus]') ?? main)?.focus({ preventScroll: true })

function MenuDrawer({ groups, path, main, note, onClose }: MenuProps & { main: RefObject<HTMLElement | null>; onClose: () => void }) {
  // Closed without a choice, the focus goes back to the button. After a choice, or when the browser
  // went to another page, it goes to the page.
  const chosen = useRef(false)
  const openedOn = useRef(path)
  const choose = () => {
    chosen.current = true
    onClose()
  }
  function focusAfter() {
    if (!chosen.current && path === openedOn.current) return true
    // Not left to the sheet: it would take the first link or button in the page, and nobody hears which page it is.
    queueMicrotask(() => focusPage(main.current))
    return false
  }
  return (
    <Sheet open onOpenChange={onClose}>
      <SheetContent aria-label="Menu" finalFocus={focusAfter} className="on-plum w-[min(20rem,88vw)] bg-bar text-bar-foreground [scrollbar-color:var(--bar-hover)_transparent] [scrollbar-width:thin]">
        <div className="flex h-14 items-center justify-between pr-2 pl-5">
          <img src={logo} alt="PharmaFlow" className="h-8.5" />
          <IconButton label="ปิด Menu" onBar onClick={onClose}><X className="size-5" /></IconButton>
        </div>
        <MainMenu groups={groups} path={path} look="full" note={note} onOpen={choose} />
      </SheetContent>
    </Sheet>
  )
}

// The pages with a button of their own at the bottom of a small screen, and the short name there.
const bottomPages: Record<string, string> = { '/dashboard': 'วันนี้', '/tasks': 'งานค้าง', '/sale': 'ขาย', '/catalog/products': 'สินค้า' }
const bottomItem = 'flex h-control-lg flex-col items-center justify-center gap-0.5 border-y-3 border-transparent font-display text-xs font-semibold -outline-offset-2 hover:text-bar-foreground aria-[current=page]:border-t-current'

/** tasks: how many kinds of work wait. Null when nobody knows, undefined while it is asked. */
type ShellProps = { groups: MenuGroup[]; path: string; person?: ReactNode; tasks?: number | null; note?: string | undefined; children: ReactNode }

export function Shell({ groups, path, person, tasks, note, children }: ShellProps) {
  const [open, setOpen] = useState(false)
  const main = useRef<HTMLElement>(null)
  const shown = useRef(path)
  useEffect(() => {
    if (shown.current === path) return
    shown.current = path
    setOpen(false)
    main.current?.scrollTo(0, 0)
    focusPage(main.current)
  }, [path])

  const onSale = path === '/sale'
  return (
    <div className={`grid h-full grid-cols-[minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)_auto] bg-bar text-bar-foreground md:grid-cols-[4.25rem_minmax(0,1fr)] md:grid-rows-[auto_minmax(0,1fr)] ${onSale ? '' : 'min-[73.75rem]:grid-cols-[14.75rem_minmax(0,1fr)]'}`}>
      <header className="on-plum col-span-full flex h-14 items-center gap-2 pr-2 pl-4">
        <a href="#main" className="absolute top-2 left-2 z-10 rounded-md bg-action px-4 py-2 font-display font-semibold text-action-foreground not-focus:sr-only">ข้ามไปเนื้อหา</a>
        <IconButton label="เปิด Menu" onBar aria-haspopup="dialog" onClick={() => setOpen(true)}><Menu className="size-5" /></IconButton>
        <img src={mark} alt="PharmaFlow" className="size-8 md:hidden" />
        <img src={logo} alt="PharmaFlow" className="h-8.5 max-md:hidden" />
        {person}
      </header>
      {/* relative: without it the hidden names stretch the whole page. The same for main. */}
      <div className="on-plum relative overflow-y-auto [scrollbar-color:var(--bar-hover)_transparent] [scrollbar-width:thin] max-md:hidden"><MainMenu groups={groups} path={path} look={onSale ? 'icons' : 'wide'} note={note} /></div>
      <main id="main" ref={main} tabIndex={-1} className="relative overflow-auto bg-background text-foreground -outline-offset-2 md:rounded-tl-lg">{children}</main>
      <nav aria-label="Menu ล่าง" className="on-plum grid auto-cols-fr grid-flow-col text-bar-foreground/80 md:hidden">
        {groups.flatMap((group) => group.pages).filter((page) => page.path in bottomPages).map((page) => (
          <PageLink key={page.path} page={page} current={path} text={bottomPages[page.path]} className={`relative ${bottomItem}`}>
            {page.path === '/tasks' && (tasks === null || !!tasks) && (
              <span className={`absolute top-0.5 left-1/2 ml-2 min-w-5 rounded-full px-1 text-center text-xs tabular-nums ${tasks === null ? 'border border-dashed border-unknown-border bg-unknown-surface text-unknown-foreground' : 'bg-action text-action-foreground'}`}>
                {tasks === null ? <><span aria-hidden>?</span><span className="sr-only"> ไม่ทราบจำนวน</span></> : <>{tasks}<span className="sr-only"> เรื่อง</span></>}
              </span>
            )}
          </PageLink>
        ))}
        <button type="button" aria-haspopup="dialog" onClick={() => setOpen(true)} className={bottomItem}><Menu className="size-5" />Menu</button>
      </nav>
      {open && <MenuDrawer groups={groups} path={path} main={main} note={note} onClose={() => setOpen(false)} />}
    </div>
  )
}

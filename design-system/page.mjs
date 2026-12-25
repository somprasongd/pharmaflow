// เนื้อหาหน้า design system · ตัวอย่างทุกชิ้นเป็น HTML กับคลาส Tailwind ที่คัดลอกไปใช้ได้
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

// ---------- ไอคอน ----------
const svg = (d, c = 'size-5') => `<svg class="${c} shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`
const icon = {
  search: (c) => svg('<circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/>', c),
  block: (c) => svg('<path d="M8 3h8l5 5v8l-5 5H8l-5-5V8z"/><path d="M8 12h8"/>', c),
  warn: (c) => svg('<path d="M12 4 2.500 20h19z"/><path d="M12 10v4M12 17v.01"/>', c),
  unknown: (c) => svg('<circle cx="12" cy="12" r="9"/><path d="M9.500 9.500a2.500 2.500 0 1 1 3.500 2.300c-.7.300-1 .8-1 1.700M12 17v.01"/>', c),
  done: (c) => svg('<path d="m4 12.500 5 5L20 6.500"/>', c),
  x: (c) => svg('<path d="M6 6l12 12M18 6 6 18"/>', c),
  print: (c) => svg('<path d="M7 9V3h10v6M7 18H4v-8h16v8h-3"/><path d="M7 15h10v6H7z"/>', c),
  tag: (c) => svg('<path d="M3 12V4h8l10 10-8 7z"/><path d="M7.500 8.500v.01"/>', c),
}

// ---------- คลาสของชิ้นส่วน ----------
const base = 'inline-flex items-center justify-center gap-2 rounded-md font-semibold whitespace-nowrap transition-colors disabled:cursor-not-allowed disabled:border-border disabled:bg-muted disabled:text-muted-foreground'
const btn = {
  action: `${base} h-control-lg px-5 text-xl bg-action text-action-foreground hover:bg-action-hover`,
  primary: `${base} h-control px-4 bg-primary text-primary-foreground hover:bg-primary-hover`,
  secondary: `${base} h-control px-4 bg-secondary text-secondary-foreground hover:bg-secondary-hover`,
  outline: `${base} h-control px-4 border border-input bg-card text-foreground hover:bg-secondary hover:text-secondary-foreground`,
  ghost: `${base} h-control px-4 text-foreground hover:bg-secondary hover:text-secondary-foreground`,
  small: `${base} h-control-sm px-3 text-sm border border-input bg-card text-foreground hover:bg-secondary hover:text-secondary-foreground`,
  icon: `${base} size-control text-muted-foreground hover:bg-secondary hover:text-secondary-foreground`,
}
const field = 'h-control w-full rounded-md border border-input bg-card px-3 text-base placeholder:text-muted-foreground disabled:bg-muted disabled:text-muted-foreground'
const label = 'mb-1 block font-display text-sm font-semibold'
const kbd = (k, c = 'border-current/40') => `<kbd class="rounded-sm border ${c} px-1.5 font-mono text-xs font-normal">${k}</kbd>`
const pill = 'inline-flex h-7 items-center gap-1.5 rounded-sm px-2 font-display text-sm font-semibold whitespace-nowrap'
const badge = {
  danger: `<span class="${pill} bg-secondary text-secondary-foreground">ยาอันตราย</span>`,
  control: `<span class="${pill} bg-primary text-primary-foreground">ควบคุมพิเศษ</span>`,
  notDrug: `<span class="${pill} border border-border text-muted-foreground">ไม่ใช่ยา</span>`,
  unset: `<span class="${pill} border border-dashed border-unknown-border bg-unknown-surface text-unknown-foreground">ยังไม่ระบุประเภท</span>`,
  block: `<span class="${pill} bg-block text-block-solid-foreground">${icon.block('size-4')}กั้นขาย</span>`,
  warn: `<span class="${pill} bg-warn text-warn-solid-foreground">${icon.warn('size-4')}ใกล้หมดอายุ</span>`,
  unknown: `<span class="${pill} border border-dashed border-unknown-border bg-unknown-surface text-unknown-foreground">${icon.unknown('size-4')}ตรวจไม่ได้</span>`,
  done: `<span class="${pill} bg-done-surface text-done-foreground">${icon.done('size-4')}บันทึกแล้ว</span>`,
}
const notice = {
  block: (title, text, actions = '') => `<div role="alert" class="flex gap-3 rounded-md border border-block-border bg-block-surface px-3 py-2.5 text-md text-block-foreground">
  ${icon.block('size-6')}
  <div class="min-w-0 flex-1">
    <p class="font-display font-semibold">${title}</p>
    <p>${text}</p>${actions}
  </div>
</div>`,
  warn: (title, text, actions = '') => `<div role="status" class="flex gap-3 rounded-md border border-warn-border bg-warn-surface px-3 py-2.5 text-md text-warn-foreground">
  ${icon.warn('size-6')}
  <div class="min-w-0 flex-1">
    <p class="font-display font-semibold">${title}</p>
    <p>${text}</p>${actions}
  </div>
</div>`,
  unknown: (title, text) => `<div role="status" class="flex gap-3 rounded-md border border-dashed border-unknown-border bg-unknown-surface px-3 py-2.5 text-md text-unknown-foreground">
  ${icon.unknown('size-6')}
  <div class="min-w-0 flex-1">
    <p class="font-display font-semibold">${title}</p>
    <p>${text}</p>
  </div>
</div>`,
  none: (title, text) => `<div role="status" class="rounded-md border border-border bg-card px-3 py-2.5 text-md">
  <p class="font-display font-semibold">${title}</p>
  <p class="text-muted-foreground">${text}</p>
</div>`,
}

// ---------- โครงหน้า ----------
const section = (id, title, lead, body) => `<section id="${id}" class="scroll-mt-6 border-t border-border py-14">
<h2 class="text-2xl font-semibold text-link">${title}</h2>
<p class="mt-1 max-w-[65ch] text-muted-foreground">${lead}</p>
<div class="mt-8 space-y-10">${body}</div>
</section>`
const h3 = (t, d = '') => `<h3 class="text-lg font-semibold">${t}</h3>${d ? `<p class="max-w-[65ch] text-sm text-muted-foreground">${d}</p>` : ''}`
const demo = (title, desc, html, wrap = 'flex flex-wrap items-center gap-3') => `<div>
${h3(title, desc)}
<div class="mt-3 rounded-lg border border-border p-5"><div class="${wrap}">${html}</div></div>
<details class="mt-2 text-sm"><summary class="w-fit rounded-sm font-display font-semibold text-link">ดูโค้ด</summary>
<div class="relative mt-2"><button type="button" data-copy-code class="${btn.small} absolute top-2 right-2">คัดลอก</button><pre class="max-h-80 overflow-auto rounded-md bg-muted p-4 pr-28 font-mono text-xs"><code>${esc(html.replace(/<svg[\s\S]*?<\/svg>/g, '<Icon />').trim())}</code></pre></div></details>
</div>`

const nav = [
  ['หลักการ', 'principles'], ['สี', 'color'], ['ธีมของร้าน', 'theme'], ['ตัวอักษร', 'type'], ['ขนาดและระยะ', 'size'], ['ปุ่ม', 'button'], ['ช่องกรอก', 'form'],
  ['ป้ายสถานะ', 'badge'], ['คำเตือนยา', 'safety'], ['ตาราง', 'table'], ['กล่องโต้ตอบ', 'dialog'], ['Menu', 'nav'], ['หน้าขาย', 'sale'], ['นำไปใช้', 'usage'],
]

const swatches = (items) => `<div class="flex overflow-hidden rounded-md border border-border">${items.map((s) => `<button type="button" data-copy="${s.name}" title="คัดลอก ${s.name}" class="flex h-24 min-w-0 flex-1 flex-col justify-end p-2 text-left font-mono text-xs bg-${s.name} ${s.dark ? 'text-white' : 'text-neutral-900'}"><span class="font-semibold">${s.step}</span><span class="hidden truncate lg:block">${s.hex}</span></button>`).join('')}</div>`

const roles = [
  ['background', 'พื้นหน้า', 'bg-background'], ['muted', 'พื้นรอง', 'bg-muted'], ['primary', 'ตัวตน ปุ่มหลัก แถบบน', 'bg-primary'], ['secondary', 'ปุ่มรอง แถวที่เลือก', 'bg-secondary'],
  ['action', 'ปุ่มสำคัญที่สุด หน้าละหนึ่งปุ่ม', 'bg-action'], ['block', 'กั้นการขาย', 'bg-block'], ['warn', 'เตือน แต่ขายต่อได้', 'bg-warn'], ['done', 'งานของระบบเสร็จแล้ว', 'bg-done'],
]

// ---------- หน้าขาย ----------
const line = (n, name, unit, qty, price, meta, extra = '') => `<li class="border-b border-border px-4 py-3" data-line data-price="${price}">
<div class="grid grid-cols-[1.5rem_minmax(0,1fr)_auto_auto_6rem_auto] items-center gap-3">
<span class="text-sm text-muted-foreground">${n}</span>
<p class="truncate font-semibold">${name}</p>
<select aria-label="หน่วยของ ${name}" class="h-control-sm rounded-md border border-input bg-card px-2 text-sm"><option>${unit}</option></select>
<div class="flex items-center"><button type="button" data-step="-1" aria-label="ลด ${name}" class="size-control-sm rounded-l-md border border-input hover:bg-secondary hover:text-secondary-foreground">−</button><output class="flex h-control-sm w-11 items-center justify-center border-y border-input font-semibold tabular-nums">${qty}</output><button type="button" data-step="1" aria-label="เพิ่ม ${name}" class="size-control-sm rounded-r-md border border-input hover:bg-secondary hover:text-secondary-foreground">+</button></div>
<span data-sum class="text-right font-display text-lg font-semibold tabular-nums"></span>
<button type="button" aria-label="ฉลากของ ${name}" class="${btn.icon}">${icon.tag()}</button>
</div>
<div class="mt-1 flex flex-wrap items-center gap-2 pl-9 text-sm text-muted-foreground">${meta}${extra}</div>
</li>`

const sale = `<div class="overflow-x-auto rounded-lg border border-border"><div class="min-w-[60rem] bg-card" id="sale-demo">
<div class="on-plum flex h-14 items-center gap-6 bg-bar px-4 text-sm text-bar-foreground">
<span class="font-display text-lg font-semibold">PharmaFlow</span>
<span data-net>Online</span><span>รอบขายเปิด 09:02</span><span>เภสัชกร: สมมติ ใจดี</span><span class="ml-auto">เครื่อง A</span>
</div>
<div class="grid grid-cols-[minmax(0,1fr)_22rem]">
<div class="flex flex-col border-r border-border">
<div class="p-4"><div class="relative"><span class="absolute inset-y-0 left-3 flex items-center text-muted-foreground">${icon.search()}</span><input aria-label="ค้นหาหรือยิง Barcode" placeholder="ค้นหาหรือยิง Barcode" class="h-control-lg w-full rounded-md border border-input bg-card pr-14 pl-11 text-lg placeholder:text-muted-foreground"><span class="absolute inset-y-0 right-3 flex items-center text-muted-foreground">${kbd('F2')}</span></div></div>
<ul class="flex-1 border-t border-border">
${line(1, 'Demo Drug A 500 mg', 'แผง', 2, 45, `${badge.danger}<span>Lot A12 หมดอายุ 08/70</span>`, `<span data-show="block" hidden>${badge.block}</span>`)}
${line(2, 'Demo Sunscreen 50 ml', 'หลอด', 1, 45, `${badge.notDrug}<span>Lot C03 หมดอายุ 02/70</span>`, `<span data-show="warn" hidden>${badge.warn}</span>`)}
</ul>
<div class="border-t border-border p-4 text-sm">
<p><b class="font-display font-semibold">ตรวจได้ 1 จาก 1 รายการยา</b> · <span data-show="ok offline warn">ไม่พบคำเตือนจากข้อมูลที่มี</span><span data-show="block" hidden>พบรายการที่ต้องให้เภสัชกรยืนยัน</span> · ไม่ได้ตรวจ: ไต</p>
</div>
</div>
<aside class="flex flex-col gap-4 p-4">
<div><p class="${label}">ลูกค้า</p><button type="button" class="${btn.outline} w-full"><span class="flex-1 text-left">คุณตัวอย่าง</span> ${kbd('F8')}</button><p class="mt-1 text-sm text-muted-foreground">ผู้ใหญ่ 34 ปี ไม่ตั้งครรภ์</p></div>
<div data-show="block" hidden>${notice.block('แพ้ Demo Group A', 'Demo Drug A อยู่ในกลุ่มเดียวกัน ต้องให้เภสัชกรยืนยันพร้อมเหตุผล')}</div>
<div data-show="warn" hidden>${notice.warn('Demo Sunscreen ใกล้หมดอายุ', 'เหลือ 2 เดือน ขายต่อได้')}</div>
<div data-show="offline" hidden>${notice.none('เน็ตหลุด ขายต่อได้', 'บิลจะส่งเข้าระบบเองเมื่อต่อได้')}</div>
<dl class="mt-auto space-y-1 border-t border-border pt-4 tabular-nums">
<div class="flex justify-between"><dt>รวม</dt><dd data-total></dd></div>
<div class="flex justify-between"><dt>ส่วนลด</dt><dd>0.00</dd></div>
<div class="flex items-end justify-between pt-2"><dt class="font-display font-semibold">ต้องชำระ</dt><dd class="font-display text-amount font-semibold text-link" data-total></dd></div>
</dl>
<button type="button" data-show="ok warn offline" class="${btn.action} w-full">รับเงิน ${kbd('F4')}</button>
<button type="button" data-show="block" hidden data-open="pin" class="${btn.primary} h-control-lg w-full text-lg">เภสัชกรยืนยัน</button>
<div class="grid grid-cols-3 gap-2"><button type="button" class="${btn.small}">พัก ${kbd('F7')}</button><button type="button" class="${btn.small}">ใบสั่งยา</button><button type="button" class="${btn.small}">เพิ่มเติม</button></div>
</aside>
</div></div></div>`

const table = `<table class="w-full min-w-[42rem] bg-card text-left text-md">
<thead><tr class="border-b border-border font-display text-xs text-muted-foreground"><th class="py-2 pr-4 font-semibold">สินค้า</th><th class="py-2 pr-4 font-semibold">Lot</th><th class="py-2 pr-4 font-semibold">หมดอายุ</th><th class="py-2 pr-4 text-right font-semibold">คงเหลือ</th><th class="py-2 font-semibold">สถานะ</th></tr></thead>
<tbody class="tabular-nums">
<tr class="border-b border-border hover:bg-accent"><td class="py-2.5 pr-4 font-semibold">Demo Drug A 500 mg</td><td class="py-2.5 pr-4">A12</td><td class="py-2.5 pr-4">08/70</td><td class="py-2.5 pr-4 text-right">48</td><td class="text-muted-foreground">ปกติ</td></tr>
<tr class="border-b border-border bg-secondary" aria-selected="true"><td class="py-2.5 pr-4 font-semibold">Demo Sunscreen 50 ml</td><td class="py-2.5 pr-4">C03</td><td class="py-2.5 pr-4">02/70</td><td class="py-2.5 pr-4 text-right">6</td><td>${badge.warn}</td></tr>
<tr class="border-b border-border hover:bg-accent"><td class="py-2.5 pr-4 font-semibold">Demo Nasal Rinse</td><td class="py-2.5 pr-4">B07</td><td class="py-2.5 pr-4">11/69</td><td class="py-2.5 pr-4 text-right">3</td><td><span class="${pill} bg-block text-block-solid-foreground">${icon.block('size-4')}หมดอายุ ห้ามขาย</span></td></tr>
<tr class="border-b border-border hover:bg-accent"><td class="py-2.5 pr-4 font-semibold">สินค้าใหม่ รอตรวจ</td><td class="py-2.5 pr-4 text-muted-foreground">ไม่ทราบ</td><td class="py-2.5 pr-4 text-muted-foreground">ไม่ทราบ</td><td class="py-2.5 pr-4 text-right">12</td><td>${badge.unset}</td></tr>
</tbody></table>`

// ตัวอย่างย่อของธีม: data-theme กับ data-mode ใส่ที่กรอบใดก็ได้ ไม่ต้องอยู่ที่ html
const themeSample = (id, mode) => `<div data-theme="${id}" data-mode="${mode}" class="overflow-hidden rounded-lg border border-border bg-background text-foreground">
<div class="on-plum flex h-control items-center justify-between bg-bar px-3 font-display text-sm text-bar-foreground"><span>${mode === 'dark' ? 'มืด' : 'สว่าง'}</span><span class="rounded-sm bg-bar-hover px-2 py-1 font-semibold text-action">ขาย</span></div>
<div class="space-y-3 p-3"><div class="rounded-md border border-border bg-card p-3 text-card-foreground"><p class="flex justify-between"><span>Demo Drug A</span><span class="tabular-nums">90.00</span></p><p class="text-sm text-muted-foreground">Lot A12</p><p class="mt-2 flex flex-wrap gap-2">${badge.block}${badge.warn}${badge.unknown}</p></div>
<div class="flex flex-wrap items-center justify-between gap-2"><span class="${base} h-control px-4 bg-primary text-primary-foreground">พักบิล</span><span class="${base} h-control px-4 bg-action text-action-foreground">รับเงิน</span></div></div></div>`

export const page = ({ scale, pairs, resolve, themed, themes }) => `<!doctype html>
<html lang="th">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>PharmaFlow Design System</title>
<!--css-->
</head>
<body class="text-base antialiased">
<a href="#main" class="sr-only focus:not-sr-only">ข้ามไปเนื้อหา</a>
<div class="lg:grid lg:grid-cols-[15rem_minmax(0,1fr)]">
<header class="on-plum bg-bar text-bar-foreground lg:sticky lg:top-0 lg:h-dvh lg:overflow-y-auto">
<div class="p-6"><p class="font-display text-xl font-semibold">PharmaFlow</p><p class="font-display text-action">Design System</p><p class="mt-1 text-sm">ร่าง 1 · 23 ธ.ค. 2569</p></div>
<nav aria-label="หัวข้อ" class="flex gap-1 overflow-x-auto px-3 pb-3 lg:block lg:pb-6">${nav.map(([t, id]) => `<a href="#${id}" class="block rounded-md px-3 py-2 font-display whitespace-nowrap hover:bg-bar-hover aria-[current=true]:bg-bar-hover aria-[current=true]:font-semibold aria-[current=true]:text-action">${t}</a>`).join('')}</nav>
</header>
<main id="main" class="mx-auto w-full max-w-6xl px-5 pb-24 sm:px-10">
<div class="flex flex-wrap items-end justify-between gap-6 py-12">
<div><h1 class="text-3xl font-semibold text-link">ระบบออกแบบของ PharmaFlow</h1><p class="mt-2 max-w-[60ch] text-muted-foreground">สี ตัวอักษร และชิ้นส่วนที่ทุกหน้าใช้ร่วมกัน เขียนด้วย Tailwind และตั้งชื่อให้ใช้กับ shadcn/ui ได้ ชื่อสินค้าและคนในหน้านี้เป็นตัวอย่างสมมติ</p></div>
<fieldset class="flex items-center gap-2"><legend class="sr-only">ขนาดชิ้นส่วน</legend>${[['mouse', 'เมาส์'], ['touch', 'จอสัมผัส']].map(([v, t], i) => `<label class="cursor-pointer rounded-md border border-input px-4 py-2 font-display font-semibold has-checked:border-primary has-checked:bg-primary has-checked:text-primary-foreground has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-ring"><input type="radio" name="density" value="${v}" class="sr-only"${i ? '' : ' checked'}>${t}</label>`).join('')}</fieldset>
</div>

${section('principles', 'หลักการ', 'ใช้ตัดสินเวลาไม่แน่ใจว่าควรออกแบบทางไหน', `<dl class="grid gap-x-10 gap-y-6 md:grid-cols-2">${[
  ['สีมีความหมายเดียว', 'แดงคือไปต่อไม่ได้ เช่น กั้นการขาย หรือกรอกผิดจนบันทึกไม่ได้ เหลืองคือเตือน ไม่ใช้สองสีนี้ตกแต่ง'],
  ['มีคำกำกับสีเสมอ', 'ทุกสถานะมีข้อความและไอคอน คนที่แยกสีไม่ได้ต้องอ่านออก'],
  ['ไม่รู้ต้องบอกว่าไม่รู้', '"ตรวจไม่ได้" ใช้เส้นประสีเทา ไม่ใช้สีเขียว และไม่เขียนว่าปลอดภัย'],
  ['ปุ่มเขียวตองหน้าละหนึ่งปุ่ม', 'ตาไปหาขั้นต่อไปได้ทันที เช่น รับเงิน'],
  ['ทำครบด้วยคีย์บอร์ด', 'วงโฟกัสเห็นชัดทุกพื้น และปุ่มที่ใช้บ่อยแสดงคีย์ลัด'],
  ['ปุ่มใหญ่ขึ้นเองบนจอสัมผัส', 'ใช้ความสูงจาก token อย่าใส่ตัวเลขตายตัว'],
].map(([t, d]) => `<div><dt class="font-display text-lg font-semibold">${t}</dt><dd class="text-muted-foreground">${d}</dd></div>`).join('')}</dl>`)}

${section('color', 'สี', 'ในหน้าจอให้ใช้สีตามหน้าที่ เช่น bg-primary ไม่ใช้สีดิบ เช่น bg-plum-800 กดที่สีเพื่อคัดลอกชื่อ', `
<div>${h3('สีตามหน้าที่')}<div class="mt-3 grid grid-cols-2 gap-4 md:grid-cols-4">${roles.map(([n, d, c]) => `<button type="button" data-copy="${c}" class="text-left"><span class="block h-20 rounded-md border border-border ${c}"></span><span class="mt-2 block font-mono text-sm">${n}</span><span class="block font-sans text-sm text-muted-foreground">${d}</span><span class="block font-mono text-xs text-muted-foreground">${resolve('--' + n)}</span></button>`).join('')}</div></div>
<div class="space-y-4"><div>${h3('สีดิบ', 'ม่วงมังคุดขั้น 800 และเขียวตองขั้น 300 คือสี CI')}</div>${[['plum', 'ม่วงมังคุด'], ['leaf', 'เขียวตอง'], ['neutral', 'เทาอมม่วง'], ['red', 'แดง'], ['amber', 'เหลือง'], ['green', 'เขียวเข้ม']].map(([n, t]) => `<div><p class="mb-1 font-display text-sm font-semibold">${t} <span class="font-mono font-normal text-muted-foreground">${n}</span></p>${swatches(scale(n))}</div>`).join('')}</div>
<div>${h3('ความชัด', 'ตรวจทุกครั้งที่สร้างหน้านี้ ถ้าคู่ใดต่ำกว่าเกณฑ์ ตัวสร้างจะหยุด ตัวอักษรต้องได้ 4.5 เส้นขอบต้องได้ 3')}<div class="mt-3 grid gap-x-10 md:grid-cols-2">${pairs.map((p) => `<div class="flex items-center gap-3 border-b border-border py-2"><span class="flex h-9 w-14 items-center justify-center rounded-sm border border-border font-display font-semibold" style="background:${resolve(p.bg)};color:${p.color}">กข</span><span class="flex-1 text-sm">${p.use}</span><span class="font-mono text-sm tabular-nums">${p.value.toFixed(1)}</span></div>`).join('')}</div></div>`)}

${section('theme', 'ธีมของร้าน', 'ร้านเลือกได้ 11 ชุด แต่ละเครื่องเลือกสว่างหรือมืด สีกั้น เตือน ตรวจไม่ได้ และเสร็จแล้ว เหมือนกันทุกธีม', `<div class="divide-y divide-border border-y border-border">${themes.map((t) => `<div class="grid gap-4 py-5 md:grid-cols-[11rem_minmax(0,1fr)_minmax(0,1fr)]"><div>${h3(t.name, t.use)}<p class="mt-2 font-mono text-sm">${t.id}</p><p class="font-mono text-sm text-muted-foreground">${resolve('--primary', themed(t.id, 'light'))}<br>${resolve('--action', themed(t.id, 'light'))}</p></div>${themeSample(t.id, 'light')}${themeSample(t.id, 'dark')}</div>`).join('')}</div>`)}

${section('type', 'ตัวอักษร', 'หัวข้อ ปุ่ม และตัวเลขใหญ่ใช้แบบไม่มีหัว ชื่อยา เนื้อหา และตารางใช้แบบมีหัว', `
<div class="divide-y divide-border border-y border-border">${[
  ['text-amount', 'font-display font-semibold', '1,250.50', 'ยอดต้องชำระ'], ['text-2xl', 'font-display font-semibold', 'Lot และวันหมดอายุ', 'ชื่อหน้า'], ['text-xl', 'font-display font-semibold', 'รับเงิน 135.00', 'ปุ่มสำคัญที่สุดของหน้า'],
  ['text-lg', 'font-display font-semibold', 'ยังไม่เปิดรอบขาย', 'หัวกล่องโต้ตอบ หัวข้อย่อย'], ['text-base', '', 'Demo Drug A 500 mg เหลือ 48 แผง', 'เนื้อหา ชื่อยา'], ['text-md', '', 'Demo Drug A 500 mg', 'ตาราง Menu กล่องคำเตือน'], ['text-sm', '', 'Lot A12 หมดอายุ 08/70', 'ข้อมูลรอง'], ['text-xs', '', 'F4', 'คีย์ลัด หัวตาราง คำอธิบายใต้ช่อง เล็กสุดที่ใช้ได้'],
].map(([c, w, t, u]) => `<div class="grid items-baseline gap-x-6 py-3 md:grid-cols-[7rem_minmax(0,1fr)_12rem]"><span class="font-mono text-sm text-muted-foreground">${c}</span><span class="${c} ${w}">${t}</span><span class="text-sm text-muted-foreground">${u}</span></div>`).join('')}</div>
<div class="grid gap-8 md:grid-cols-2"><div>${h3('ตัวเลขในตาราง', 'ใส่ tabular-nums และชิดขวา หลักจะตรงกัน')}<div class="mt-3 w-40 text-right text-lg tabular-nums"><p>1,111.00</p><p>848.50</p><p>90.00</p></div></div><div>${h3('ตัวที่สับสนง่าย', 'ตรวจชื่อยาและเลข Lot ด้วยตัวเหล่านี้')}<p class="mt-3 text-2xl">ด ค ต · ถ ภ · ผ ฝ พ ฟ</p><p class="text-2xl">0 O · 1 l I · 5 S · 8 B</p></div></div>`)}

${section('size', 'ขนาดและระยะ', 'ระยะใช้ชุดของ Tailwind ขั้นละ 4 พิกเซล ความสูงปุ่มและช่องกรอกใช้ token ลองสลับเมาส์กับจอสัมผัสที่หัวหน้า', `
<div class="flex flex-wrap items-end gap-6">${[['h-control-sm', 'ในตาราง', '36 → 44'], ['h-control', 'ทั่วไป', '44 → 52'], ['h-control-lg', 'รับเงิน ช่องยิง Barcode', '56 → 64']].map(([c, d, n]) => `<div><div class="${c} w-48 rounded-md bg-secondary"></div><p class="mt-2 font-mono text-sm">${c}</p><p class="text-sm text-muted-foreground">${d} · ${n} px</p></div>`).join('')}</div>
<div class="flex flex-wrap gap-6">${[['rounded-sm', 'ป้าย'], ['rounded-md', 'ปุ่ม ช่องกรอก'], ['rounded-lg', 'กรอบเนื้อหา'], ['rounded-xl', 'กล่องโต้ตอบ']].map(([c, d]) => `<div><div class="size-20 border border-input ${c}"></div><p class="mt-2 font-mono text-sm">${c}</p><p class="text-sm text-muted-foreground">${d}</p></div>`).join('')}<div><div class="h-20 w-32 rounded-xl bg-popover shadow-overlay"></div><p class="mt-2 font-mono text-sm">shadow-overlay</p><p class="text-sm text-muted-foreground">ของที่ลอยเหนือหน้าเท่านั้น</p></div></div>`)}

${section('button', 'ปุ่ม', 'ชื่อปุ่มบอกสิ่งที่จะเกิด เช่น "คืนเงิน 90.00" ไม่ใช่ "ตกลง"', `
${demo('ลำดับความสำคัญ', 'เขียวตองใช้กับขั้นสำคัญที่สุดของหน้า ปุ่มอื่นลดระดับลงมา', `<button type="button" class="${btn.action}">รับเงิน ${kbd('F4')}</button>
<button type="button" class="${btn.primary}">บันทึกใบรับ</button>
<button type="button" class="${btn.secondary}">เพิ่มสินค้า</button>
<button type="button" class="${btn.outline}">พักบิล ${kbd('F7')}</button>
<button type="button" class="${btn.ghost}">ดูประวัติ</button>`)}
${demo('ขนาดเล็ก ไอคอน และปิดใช้', 'ปุ่มที่กดไม่ได้ต้องมีเหตุผลเขียนไว้ใกล้ปุ่ม', `<button type="button" class="${btn.small}">พิมพ์ซ้ำ</button>
<button type="button" aria-label="พิมพ์ฉลาก" class="${btn.icon}">${icon.print()}</button>
<button type="button" disabled class="${btn.primary}">ปิดรอบขาย</button>
<span class="text-sm text-muted-foreground">ยังมีบิลพักอยู่ 2 ใบ</span>`)}
<div>${h3('ปุ่มลบและยกเลิก', 'ไม่ใช้สีแดง เพราะแดงสงวนไว้ให้การกั้นขาย ใช้ปุ่มเส้นขอบ แล้วถามยืนยันโดยบอกผลที่จะเกิด')}</div>`)}

${section('form', 'ช่องกรอก', 'ชื่อช่องอยู่บนช่องเสมอ ข้อความผิดบอกวิธีแก้', demo('ชุดพื้นฐาน', '', `<div><label for="f-lot" class="${label}">เลข Lot</label><input id="f-lot" class="${field}" placeholder="เช่น A12"></div>
<div><label for="f-unit" class="${label}">หน่วย</label><select id="f-unit" class="${field}"><option>แผง</option><option>กล่อง</option></select></div>
<div><label for="f-exp" class="${label}">วันหมดอายุ</label><input id="f-exp" value="13/70" aria-invalid="true" aria-describedby="f-exp-e" class="${field} aria-invalid:border-2 aria-invalid:border-destructive"><p id="f-exp-e" class="mt-1 text-xs text-block">เดือนต้องเป็น 01 ถึง 12</p></div>
<div><label for="f-cost" class="${label}">ทุนต่อหน่วย</label><input id="f-cost" value="ไม่ทราบต้นทุน" disabled class="${field}"><p class="mt-1 text-xs text-muted-foreground">ไม่ใส่ 0 แทนค่าที่ไม่รู้</p></div>
<label class="flex h-control items-center gap-3"><input type="checkbox" checked class="size-5 accent-primary">พิมพ์ฉลากหลังรับเงิน</label>
<fieldset class="flex h-control items-center gap-6"><legend class="sr-only">วิธีรับเงิน</legend><label class="flex items-center gap-2"><input type="radio" name="pay" checked class="size-5 accent-primary">เงินสด</label><label class="flex items-center gap-2"><input type="radio" name="pay" class="size-5 accent-primary">PromptPay</label></fieldset>`, 'grid gap-5 md:grid-cols-2'))}

${section('badge', 'ป้ายสถานะ', 'ประเภทยาใช้โทนม่วง เพราะเป็นข้อมูล ไม่ใช่คำเตือน', `
${demo('ประเภทสินค้า', '', [badge.danger, badge.control, badge.notDrug, badge.unset].join('\n'))}
${demo('สถานะ', 'เขียวเข้มใช้กับงานของระบบที่เสร็จแล้วเท่านั้น ไม่ใช้กับผลตรวจยา', [badge.block, badge.warn, badge.unknown, badge.done].join('\n'))}`)}

${section('safety', 'คำเตือนยา', 'ผลตรวจมีสี่แบบ แต่ละแบบต้องดูต่างกันแม้พิมพ์ขาวดำ', [
  demo('กั้นขาย', 'ขายต่อไม่ได้จนกว่าเภสัชกรยืนยันพร้อมเหตุผล', notice.block('แพ้ Demo Group A', 'Demo Drug A อยู่ในกลุ่มเดียวกัน ต้องให้เภสัชกรยืนยันพร้อมเหตุผล', `\n    <button type="button" class="${btn.primary} mt-3">เภสัชกรยืนยัน</button>`), ''),
  demo('เตือน', 'ขายต่อได้ กดรับทราบครั้งเดียวต่อบิล', notice.warn('ของในระบบไม่พอ', 'มี 1 แผง กำลังขาย 2 แผง ขายได้ แล้วระบบจะลงเป็นค้างรับเข้า', `\n    <button type="button" class="${btn.small} mt-3">รับทราบ</button>`), ''),
  demo('ตรวจไม่ได้', 'แสดงในแผง ไม่ต้องกด', notice.unknown('ตรวจไม่ได้ 1 รายการ', 'ไม่มีข้อมูลตัวยาของสินค้านี้'), ''),
  demo('ตรวจแล้วไม่พบ', 'ไม่มีไอคอนถูกและไม่มีสีเขียว เพราะ "ไม่พบ" ไม่ได้แปลว่าปลอดภัย', notice.none('ไม่พบคำเตือนจากข้อมูลที่มี', 'ตรวจได้ 2 จาก 2 · ไม่ได้ตรวจ: ไต'), ''),
].join(''))}

${section('table', 'ตาราง', 'ตัวเลขชิดขวา ค่าที่ไม่รู้เขียนว่า "ไม่ทราบ" แถวที่เลือกใช้พื้นม่วงจาง', demo('Lot และวันหมดอายุ', '', table, 'overflow-x-auto'))}

${section('dialog', 'กล่องโต้ตอบ', 'ใช้เมื่อต้องหยุดตัดสินใจจริง ๆ รวมทุกเรื่องไว้กล่องเดียว ไม่เด้งซ้อนกัน', `<div class="flex flex-wrap gap-3"><button type="button" data-open="pin" class="${btn.primary}">เปิดกล่องยืนยันของเภสัชกร</button><button type="button" data-open="void" class="${btn.outline}">เปิดกล่องยกเลิกบิล</button><button type="button" data-toast class="${btn.outline}">แสดงข้อความแจ้งผล</button></div>`)}

${section('nav', 'Menu', 'แปดกลุ่ม พื้นม่วง ชื่อกลุ่มเป็นหัวข้อเล็ก หน้าที่เปิดอยู่ใช้ตัวอักษรเขียวตองและพื้นสว่างขึ้น ไอคอนใช้ชุด Lucide', demo('Menu หลัก (สองกลุ่มแรก)', '', `<nav aria-label="ตัวอย่าง Menu หลัก" class="on-plum w-59 rounded-md bg-bar px-2 pb-4 font-display text-bar-foreground">
${[['วันนี้', 'Dashboard', 'งานค้าง'], ['ขาย', 'ขายยา', 'บิล', 'รอบขาย']].map(([group, ...pages]) => `  <h4 class="px-3 pt-3.5 pb-1 text-xs font-semibold text-bar-foreground/70">${group}</h4>
${pages.map((t) => `  <a href="#nav"${t === 'ขายยา' ? ' aria-current="page"' : ''} class="flex h-control-sm items-center rounded-md px-3 text-md hover:bg-bar-hover aria-[current=page]:bg-bar-hover aria-[current=page]:font-semibold aria-[current=page]:text-action">${t}</a>`).join('\n')}`).join('\n')}
</nav>`))}

${section('sale', 'หน้าขาย', 'ชิ้นส่วนทั้งหมดเมื่ออยู่ด้วยกัน เลือกสถานการณ์เพื่อดูว่าหน้าจอเปลี่ยนอย่างไร', `<div>
<fieldset class="mb-4 flex flex-wrap gap-2"><legend class="sr-only">สถานการณ์</legend>${[['ok', 'ขายได้'], ['warn', 'มีคำเตือน'], ['block', 'กั้นขาย'], ['offline', 'เน็ตหลุด']].map(([v, t], i) => `<label class="cursor-pointer rounded-md border border-input px-4 py-2 font-display font-semibold has-checked:border-primary has-checked:bg-primary has-checked:text-primary-foreground has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-ring"><input type="radio" name="case" value="${v}" class="sr-only"${i ? '' : ' checked'}>${t}</label>`).join('')}</fieldset>${sale}</div>`)}

${section('usage', 'นำไปใช้', 'tokens.css คือค่าเริ่มต้น themes.css คือธีมของร้านและโหมดมืด แก้สองไฟล์นี้แล้วทุกหน้าเปลี่ยนตาม', `
<div>${h3('ในโปรเจกต์ React', 'วางไว้ในไฟล์ CSS หลัก ชิ้นส่วนของ shadcn/ui จะได้สี CI ทันที')}<pre class="mt-3 overflow-x-auto rounded-md bg-muted p-4 font-mono text-sm">@import "tailwindcss";
@import "../../design-system/tokens.css";
@import "../../design-system/themes.css";</pre></div>
<div class="grid gap-8 md:grid-cols-2"><div>${h3('ทำ')}<ul class="mt-2 list-disc space-y-1 pl-5"><li>ใช้ <code class="font-mono text-sm">bg-action</code> กับปุ่มสำคัญที่สุดหนึ่งปุ่ม</li><li>ใช้ <code class="font-mono text-sm">h-control</code> กับปุ่มและช่องกรอก</li><li>ใส่คลาส <code class="font-mono text-sm">on-plum</code> ที่กรอบพื้นม่วง วงโฟกัสจะเป็นเขียวตอง</li></ul></div><div>${h3('ไม่ทำ')}<ul class="mt-2 list-disc space-y-1 pl-5"><li>ใช้ <code class="font-mono text-sm">text-action</code> บนพื้นขาว อ่านไม่ออก</li><li>ใส่รหัสสีตรง ๆ เช่น <code class="font-mono text-sm">bg-[#4a1638]</code></li><li>ใช้สี <code class="font-mono text-sm">done</code> กับผลตรวจยา</li></ul></div></div>`)}
</main>
</div>

<dialog id="pin" aria-labelledby="pin-t" class="m-auto w-[min(30rem,calc(100vw-2rem))] rounded-xl bg-popover p-6 text-popover-foreground shadow-overlay backdrop:bg-plum-950/50">
<form method="dialog" class="space-y-4"><h2 id="pin-t" class="text-lg font-semibold">เภสัชกรยืนยัน 1 เรื่อง</h2>
${notice.block('แพ้ Demo Group A', 'Demo Drug A 500 mg อยู่ในกลุ่มเดียวกัน')}
<div><label for="why" class="${label}">เหตุผล</label><input id="why" required class="${field}" autocomplete="off"></div>
<div><label for="pinno" class="${label}">PIN เภสัชกร</label><input id="pinno" required type="password" inputmode="numeric" autocomplete="off" class="${field} text-xl tracking-[0.4em]"></div>
<div class="flex justify-end gap-3 pt-2"><button type="button" data-close class="${btn.outline}">กลับไปแก้บิล</button><button class="${btn.primary}">ยืนยันและขายต่อ</button></div></form></dialog>

<dialog id="void" aria-labelledby="void-t" class="m-auto w-[min(28rem,calc(100vw-2rem))] rounded-xl bg-popover p-6 text-popover-foreground shadow-overlay backdrop:bg-plum-950/50">
<form method="dialog" class="space-y-4"><h2 id="void-t" class="text-lg font-semibold">ยกเลิกบิลนี้?</h2><p>คืนเงินสด 135.00 บาท และรับของ 3 ชิ้นกลับ บิลเดิมยังดูได้ในประวัติ</p><div class="flex justify-end gap-3 pt-2"><button type="button" data-close class="${btn.outline}">ไม่ยกเลิก</button><button class="${btn.primary}">ยกเลิกบิล คืน 135.00</button></div></form></dialog>

<div id="toast" role="status" aria-live="polite" class="pointer-events-none fixed inset-x-0 bottom-6 z-50 flex justify-center"></div>
<template id="toast-t"><div class="flex items-center gap-3 rounded-md bg-plum-950 px-4 py-3 text-white shadow-overlay"><span class="text-action">${icon.done()}</span><span data-text></span></div></template>

<script>
const $$ = (s, r = document) => [...r.querySelectorAll(s)]
let timer
const toast = (text) => {
  const node = document.getElementById('toast-t').content.cloneNode(true)
  node.querySelector('[data-text]').textContent = text
  document.getElementById('toast').replaceChildren(node)
  clearTimeout(timer)
  timer = setTimeout(() => document.getElementById('toast').replaceChildren(), 2500)
}
const copy = async (text, said) => {
  try { await navigator.clipboard.writeText(text); toast(said) } catch { toast('คัดลอกไม่ได้ เบราว์เซอร์ไม่อนุญาต') }
}
$$('[data-copy]').forEach((b) => b.addEventListener('click', () => copy(b.dataset.copy, 'คัดลอก ' + b.dataset.copy + ' แล้ว')))
$$('[data-copy-code]').forEach((b) => b.addEventListener('click', () => copy(b.nextElementSibling.textContent, 'คัดลอกโค้ดแล้ว')))
$$('[data-open]').forEach((b) => b.addEventListener('click', () => document.getElementById(b.dataset.open).showModal()))
$$('[data-close]').forEach((b) => b.addEventListener('click', () => b.closest('dialog').close()))
$$('[data-toast]').forEach((b) => b.addEventListener('click', () => toast('บันทึกบิลแล้ว')))

const density = $$('[name=density]')
const setDensity = (v) => { document.documentElement.dataset.density = v }
density.forEach((r) => r.addEventListener('change', () => setDensity(r.value)))
if (matchMedia('(pointer: coarse)').matches) density[1].checked = true
setDensity(density.find((r) => r.checked).value)

const sale = document.getElementById('sale-demo')
const money = (n) => n.toLocaleString('en-US', { minimumFractionDigits: 2 })
const total = () => {
  let sum = 0
  $$('[data-line]', sale).forEach((l) => {
    const v = l.dataset.price * l.querySelector('output').textContent
    l.querySelector('[data-sum]').textContent = money(v)
    sum += v
  })
  $$('[data-total]', sale).forEach((t) => { t.textContent = money(sum) })
}
$$('[data-step]', sale).forEach((b) => b.addEventListener('click', () => {
  const out = b.parentElement.querySelector('output')
  out.textContent = Math.max(1, +out.textContent + +b.dataset.step)
  total()
}))
const setCase = (v) => {
  $$('[data-show]', sale).forEach((e) => { e.hidden = !e.dataset.show.split(' ').includes(v) })
  sale.querySelector('[data-net]').textContent = v === 'offline' ? 'Offline ค้างส่ง 2 บิล' : 'Online'
}
$$('[name=case]').forEach((r) => r.addEventListener('change', () => setCase(r.value)))
setCase($$('[name=case]').find((r) => r.checked).value)
total()

const links = $$('nav[aria-label="หัวข้อ"] a')
const spy = new IntersectionObserver((es) => es.forEach((e) => {
  if (e.isIntersecting) links.forEach((a) => a.setAttribute('aria-current', a.hash === '#' + e.target.id))
}), { rootMargin: '-10% 0px -80% 0px' })
$$('main section').forEach((s) => spy.observe(s))
</script>
</body>
</html>
`

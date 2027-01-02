---
version: alpha
name: PharmaFlow
description: >-
  โปรแกรมบริหารร้านยาที่คนหน้าร้านใช้ทั้งวัน การ์ดขาวบนพื้นอ่อน แถบบนและปุ่มหลักสีม่วงมังคุด
  และมีปุ่มเขียวตองหน้าละหนึ่งปุ่มบอกขั้นต่อไป แดงกับเหลืองสงวนไว้ให้การกั้นและการเตือน
  แบ่งพื้นที่ด้วยเส้นบาง ไม่ใช้เงา เรื่องที่ระบบไม่รู้ต้องบอกว่าไม่รู้
colors:
  background: "#fbf9fa"
  foreground: "#241a20"
  card: "#ffffff"
  muted: "#f5f1f3"
  muted-foreground: "#685a63"
  primary: "#4a1638"
  primary-hover: "#5e234a"
  primary-foreground: "#ffffff"
  link: "#73335d"
  secondary: "#f3e8ef"
  secondary-hover: "#e6cfdd"
  secondary-foreground: "#4a1638"
  accent: "#faf5f8"
  accent-foreground: "#4a1638"
  bar: "#4a1638"
  bar-hover: "#5e234a"
  bar-foreground: "#ffffff"
  action: "#cdeb45"
  action-hover: "#b9da2e"
  action-foreground: "#241a20"
  border: "#e9e2e6"
  input: "#857580"
  ring: "#73335d"
  block: "#c81e1e"
  block-solid-foreground: "#ffffff"
  block-surface: "#fef2f1"
  block-border: "#f3a29c"
  block-foreground: "#851414"
  warn: "#f5b82e"
  warn-solid-foreground: "#6b4500"
  warn-surface: "#fff9e8"
  warn-border: "#ffd466"
  warn-foreground: "#6b4500"
  unknown-surface: "#f5f1f3"
  unknown-border: "#857580"
  unknown-foreground: "#4f434b"
  done-surface: "#eef8f2"
  done-foreground: "#155f3a"
typography:
  amount:
    fontFamily: '"IBM Plex Sans Thai", "Leelawadee UI", Tahoma, sans-serif'
    fontSize: 2.75rem
    fontWeight: 600
    lineHeight: 3.25rem
  page-title:
    fontFamily: '"IBM Plex Sans Thai", "Leelawadee UI", Tahoma, sans-serif'
    fontSize: 1.5rem
    fontWeight: 600
    lineHeight: 2.125rem
  section-title:
    fontFamily: '"IBM Plex Sans Thai", "Leelawadee UI", Tahoma, sans-serif'
    fontSize: 1.5rem
    fontWeight: 600
    lineHeight: 2.125rem
  dialog-title:
    fontFamily: '"IBM Plex Sans Thai", "Leelawadee UI", Tahoma, sans-serif'
    fontSize: 1.125rem
    fontWeight: 600
    lineHeight: 1.75rem
  button-lg:
    fontFamily: '"IBM Plex Sans Thai", "Leelawadee UI", Tahoma, sans-serif'
    fontSize: 1.25rem
    fontWeight: 600
    lineHeight: 1.875rem
  subheading:
    fontFamily: '"IBM Plex Sans Thai", "Leelawadee UI", Tahoma, sans-serif'
    fontSize: 1.125rem
    fontWeight: 600
    lineHeight: 1.75rem
  button:
    fontFamily: '"IBM Plex Sans Thai", "Leelawadee UI", Tahoma, sans-serif'
    fontSize: 1rem
    fontWeight: 600
    lineHeight: 1.625rem
  label:
    fontFamily: '"IBM Plex Sans Thai", "Leelawadee UI", Tahoma, sans-serif'
    fontSize: 0.875rem
    fontWeight: 600
    lineHeight: 1.375rem
  body-lg:
    fontFamily: '"IBM Plex Sans Thai Looped", "Leelawadee UI", Tahoma, sans-serif'
    fontSize: 1.125rem
    fontWeight: 400
    lineHeight: 1.75rem
  body:
    fontFamily: '"IBM Plex Sans Thai Looped", "Leelawadee UI", Tahoma, sans-serif'
    fontSize: 1rem
    fontWeight: 400
    lineHeight: 1.625rem
  body-strong:
    fontFamily: '"IBM Plex Sans Thai Looped", "Leelawadee UI", Tahoma, sans-serif'
    fontSize: 1rem
    fontWeight: 600
    lineHeight: 1.625rem
  body-md:
    fontFamily: '"IBM Plex Sans Thai Looped", "Leelawadee UI", Tahoma, sans-serif'
    fontSize: 0.9375rem
    fontWeight: 400
    lineHeight: 1.4375rem
  menu:
    fontFamily: '"IBM Plex Sans Thai", "Leelawadee UI", Tahoma, sans-serif'
    fontSize: 0.9375rem
    fontWeight: 400
    lineHeight: 1.4375rem
  menu-active:
    fontFamily: '"IBM Plex Sans Thai", "Leelawadee UI", Tahoma, sans-serif'
    fontSize: 0.9375rem
    fontWeight: 600
    lineHeight: 1.4375rem
  body-sm:
    fontFamily: '"IBM Plex Sans Thai Looped", "Leelawadee UI", Tahoma, sans-serif'
    fontSize: 0.875rem
    fontWeight: 400
    lineHeight: 1.375rem
  table-header:
    fontFamily: '"IBM Plex Sans Thai", "Leelawadee UI", Tahoma, sans-serif'
    fontSize: 0.8125rem
    fontWeight: 600
    lineHeight: 1.25rem
  caption:
    fontFamily: '"IBM Plex Sans Thai Looped", "Leelawadee UI", Tahoma, sans-serif'
    fontSize: 0.8125rem
    fontWeight: 400
    lineHeight: 1.25rem
  shortcut:
    fontFamily: 'ui-monospace, "Cascadia Mono", Consolas, monospace'
    fontSize: 0.8125rem
    fontWeight: 400
    lineHeight: 1.25rem
rounded:
  sm: 0.25rem
  md: 0.5rem
  lg: 0.75rem
  xl: 1rem
  full: 999px
spacing:
  xs: 4px
  sm: 8px
  md: 12px
  base: 16px
  lg: 20px
  xl: 24px
  section: 56px
  control-sm: 2.25rem
  control: 2.75rem
  control-lg: 3.5rem
  touch:
    control-sm: 2.75rem
    control: 3.25rem
    control-lg: 4rem
motion:
  state-change:
    duration: 120ms
    delay: 0ms
    timingFunction: cubic-bezier(0.2, 0, 0, 1)
components:
  button-action:
    backgroundColor: "{colors.action}"
    textColor: "{colors.action-foreground}"
    typography: "{typography.button-lg}"
    rounded: "{rounded.md}"
    height: "{spacing.control-lg}"
    padding: 0 20px
  button-action-hover:
    backgroundColor: "{colors.action-hover}"
    textColor: "{colors.action-foreground}"
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.primary-foreground}"
    typography: "{typography.button}"
    rounded: "{rounded.md}"
    height: "{spacing.control}"
    padding: 0 16px
  button-primary-hover:
    backgroundColor: "{colors.primary-hover}"
    textColor: "{colors.primary-foreground}"
  button-secondary:
    backgroundColor: "{colors.secondary}"
    textColor: "{colors.secondary-foreground}"
    typography: "{typography.button}"
    rounded: "{rounded.md}"
    height: "{spacing.control}"
    padding: 0 16px
  button-secondary-hover:
    backgroundColor: "{colors.secondary-hover}"
    textColor: "{colors.secondary-foreground}"
  button-outline:
    backgroundColor: "{colors.card}"
    textColor: "{colors.foreground}"
    typography: "{typography.button}"
    rounded: "{rounded.md}"
    height: "{spacing.control}"
    padding: 0 16px
  button-outline-hover:
    backgroundColor: "{colors.secondary}"
    textColor: "{colors.secondary-foreground}"
  button-ghost:
    backgroundColor: "{colors.background}"
    textColor: "{colors.foreground}"
    typography: "{typography.button}"
    rounded: "{rounded.md}"
    height: "{spacing.control}"
    padding: 0 16px
  button-ghost-hover:
    backgroundColor: "{colors.secondary}"
    textColor: "{colors.secondary-foreground}"
  button-small:
    backgroundColor: "{colors.card}"
    textColor: "{colors.foreground}"
    typography: "{typography.label}"
    rounded: "{rounded.md}"
    height: "{spacing.control-sm}"
    padding: 0 12px
  button-icon:
    backgroundColor: "{colors.background}"
    textColor: "{colors.muted-foreground}"
    rounded: "{rounded.md}"
    size: "{spacing.control}"
  shortcut-key:
    typography: "{typography.shortcut}"
    rounded: "{rounded.sm}"
    padding: 0 6px
  input:
    backgroundColor: "{colors.card}"
    textColor: "{colors.foreground}"
    typography: "{typography.body}"
    rounded: "{rounded.md}"
    height: "{spacing.control}"
    padding: 0 12px
  input-border:
    backgroundColor: "{colors.input}"
    height: 1px
  input-error-text:
    backgroundColor: "{colors.card}"
    textColor: "{colors.block}"
    typography: "{typography.caption}"
  input-disabled:
    backgroundColor: "{colors.muted}"
    textColor: "{colors.muted-foreground}"
    typography: "{typography.body}"
  search-field:
    backgroundColor: "{colors.card}"
    textColor: "{colors.foreground}"
    typography: "{typography.body-lg}"
    rounded: "{rounded.md}"
    height: "{spacing.control-lg}"
  focus-ring:
    backgroundColor: "{colors.ring}"
    height: 2px
  focus-ring-on-plum:
    backgroundColor: "{colors.action}"
    height: 2px
  badge-dangerous-drug:
    backgroundColor: "{colors.secondary}"
    textColor: "{colors.secondary-foreground}"
    typography: "{typography.label}"
    rounded: "{rounded.sm}"
    height: 28px
    padding: 0 8px
  badge-controlled-drug:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.primary-foreground}"
    typography: "{typography.label}"
    rounded: "{rounded.sm}"
    height: 28px
    padding: 0 8px
  badge-not-drug:
    backgroundColor: "{colors.card}"
    textColor: "{colors.muted-foreground}"
    typography: "{typography.label}"
    rounded: "{rounded.sm}"
    height: 28px
    padding: 0 8px
  badge-block:
    backgroundColor: "{colors.block}"
    textColor: "{colors.block-solid-foreground}"
    typography: "{typography.label}"
    rounded: "{rounded.sm}"
    height: 28px
    padding: 0 8px
  badge-warn:
    backgroundColor: "{colors.warn}"
    textColor: "{colors.warn-solid-foreground}"
    typography: "{typography.label}"
    rounded: "{rounded.sm}"
    height: 28px
    padding: 0 8px
  badge-unknown:
    backgroundColor: "{colors.unknown-surface}"
    textColor: "{colors.unknown-foreground}"
    typography: "{typography.label}"
    rounded: "{rounded.sm}"
    height: 28px
    padding: 0 8px
  badge-done:
    backgroundColor: "{colors.done-surface}"
    textColor: "{colors.done-foreground}"
    typography: "{typography.label}"
    rounded: "{rounded.sm}"
    height: 28px
    padding: 0 8px
  notice-block:
    backgroundColor: "{colors.block-surface}"
    textColor: "{colors.block-foreground}"
    typography: "{typography.body-md}"
    rounded: "{rounded.md}"
    padding: 10px 12px
  notice-block-border:
    backgroundColor: "{colors.block-border}"
    height: 1px
  notice-warn:
    backgroundColor: "{colors.warn-surface}"
    textColor: "{colors.warn-foreground}"
    typography: "{typography.body-md}"
    rounded: "{rounded.md}"
    padding: 10px 12px
  notice-warn-border:
    backgroundColor: "{colors.warn-border}"
    height: 1px
  notice-unknown:
    backgroundColor: "{colors.unknown-surface}"
    textColor: "{colors.unknown-foreground}"
    typography: "{typography.body-md}"
    rounded: "{rounded.md}"
    padding: 10px 12px
  notice-unknown-border:
    backgroundColor: "{colors.unknown-border}"
    height: 1px
  notice-none:
    backgroundColor: "{colors.card}"
    textColor: "{colors.muted-foreground}"
    typography: "{typography.body-md}"
    rounded: "{rounded.md}"
    padding: 10px 12px
  status-bar:
    backgroundColor: "{colors.bar}"
    textColor: "{colors.bar-foreground}"
    typography: "{typography.body-sm}"
    height: 56px
    padding: 0 16px
  menu-item:
    backgroundColor: "{colors.bar}"
    textColor: "{colors.bar-foreground}"
    typography: "{typography.menu}"
    rounded: "{rounded.md}"
    height: "{spacing.control-sm}"
    padding: 0 12px
  menu-item-active:
    backgroundColor: "{colors.bar-hover}"
    textColor: "{colors.action}"
    typography: "{typography.menu-active}"
  table-header:
    backgroundColor: "{colors.card}"
    textColor: "{colors.muted-foreground}"
    typography: "{typography.table-header}"
  table-row:
    backgroundColor: "{colors.card}"
    textColor: "{colors.foreground}"
    typography: "{typography.body-md}"
    padding: 10px 12px
  table-row-hover:
    backgroundColor: "{colors.accent}"
    textColor: "{colors.accent-foreground}"
  table-row-selected:
    backgroundColor: "{colors.secondary}"
    textColor: "{colors.foreground}"
  divider:
    backgroundColor: "{colors.border}"
    height: 1px
  total-amount:
    backgroundColor: "{colors.background}"
    textColor: "{colors.link}"
    typography: "{typography.amount}"
  dialog:
    backgroundColor: "{colors.card}"
    textColor: "{colors.foreground}"
    typography: "{typography.body}"
    rounded: "{rounded.xl}"
    padding: 16px 20px
---

# PharmaFlow

ร่าง 1 · 23 ธ.ค. 2569 · อ่านไฟล์นี้ก่อนเขียนหน้าจอทุกครั้ง

ค่าจริงอยู่ที่ `@design-system/tokens.css` ส่วนธีมอื่นของร้านและโหมดมืดอยู่ที่ `@design-system/themes.css` ถ้าแก้ค่าใน tokens.css ต้องแก้ไฟล์นี้ให้ตรง แล้วรัน `npm run lint` ใน `design-system/` ตัวอย่างที่เปิดดูได้อยู่ที่ `@design-system/dist/index.html`

## Overview

PharmaFlow คือโปรแกรมบริหารร้านยา ครอบคลุมยา คลัง และงานขาย คนใช้ยืนหน้าร้านทั้งวัน มีลูกค้ารอ และความผิดพลาดกระทบสุขภาพคน หน้าจอจึงต้องอ่านเร็ว กดถูก และไม่พูดเกินสิ่งที่ระบบรู้

ม่วงมังคุด `{colors.primary}` คือตัวตนของแบรนด์ เขียวตอง `{colors.action}` คือขั้นต่อไป สองสีนี้มาจากมังคุด เปลือกม่วงเข้ม เนื้อขาว ขั้วเขียว เลือกคู่นี้เพราะไม่ชนกับแดงและเหลืองที่หน้าขายใช้เตือน

บุคลิก: **แม่น** ไม่รู้ก็บอกว่าไม่รู้ **ตรง** พูดสั้น ไม่ใช้ศัพท์คอมพิวเตอร์ **อยู่ข้างร้าน** เน็ตหลุดก็ขายต่อได้

**ลักษณะสำคัญ**

- ขาวและพื้นอ่อนประมาณ 60% ม่วง 25% ม่วงจาง 10% เขียวตอง 5%
- ปุ่ม `button-action` มีได้หน้าละหนึ่งปุ่ม
- แดงและเหลืองมีความหมายเดียว ไม่ใช้ตกแต่ง
- ทุกสถานะมีข้อความ ไม่ใช้สีอย่างเดียว
- แบ่งพื้นที่ด้วยเส้น `{colors.border}` ไม่ใช้เงา
- ทำงานครบด้วยคีย์บอร์ด และปุ่มใหญ่ขึ้นเองบนจอสัมผัส

## Colors

ชื่อสีบอกหน้าที่ ใช้ชื่อเหล่านี้ในโค้ด เช่น `bg-primary` ไม่ใช้สีดิบ เช่น `bg-plum-800` ชื่อส่วนใหญ่ตรงกับ shadcn/ui

ค่าในไฟล์นี้คือธีมมังคุดโหมดสว่าง ซึ่งเป็นค่าเริ่มต้น ร้านเลือกธีมอื่นได้ คำว่าม่วงและเขียวตองในไฟล์นี้จึงหมายถึงสีหลักและสีปุ่มสำคัญของธีมที่ร้านใช้อยู่ ดูหัวข้อ "ธีมของร้าน"

### แบรนด์และปุ่ม

- **ม่วงมังคุด** (`{colors.primary}`): ปุ่มหลัก ตอนชี้ใช้ `{colors.primary-hover}` ตัวอักษรบนม่วงใช้ `{colors.primary-foreground}`
- **แถบบนและ Menu** (`{colors.bar}` คู่ `{colors.bar-foreground}`): Menu ที่ชี้หรือเปิดอยู่ใช้ `{colors.bar-hover}` โหมดสว่างเป็นสีเดียวกับ primary แต่โหมดมืดเป็นคนละสี ห้ามใช้แทนกัน
- **ตัวอักษรสีหลัก** (`{colors.link}`): หัวข้อ ลิงก์ ยอดเงิน ห้ามใช้ `text-primary` เพราะโหมดมืดอ่านไม่ออก
- **เขียวตอง** (`{colors.action}`): ปุ่มสำคัญที่สุดของหน้า และจุดเน้นบนพื้นม่วง ตอนชี้ใช้ `{colors.action-hover}` ตัวอักษรบนเขียวตองใช้ `{colors.action-foreground}` ห้ามใช้เป็นตัวอักษรบนพื้นขาว เพราะชัดแค่ 1.3:1
- **ม่วงจาง** (`{colors.secondary}` คู่ `{colors.secondary-foreground}`): ปุ่มรอง แถวที่เลือก ป้ายยาอันตราย และปุ่มขอบตอนชี้ ปุ่มรองตอนชี้ใช้ `{colors.secondary-hover}`
- **ม่วงจางมาก** (`{colors.accent}` คู่ `{colors.accent-foreground}`): แถวตอนชี้

### พื้นและตัวอักษร

- **พื้นหน้า** (`{colors.background}`) และ **ตัวอักษรหลัก** (`{colors.foreground}`): ดำอมม่วง อ่านนานแล้วสบายตากว่าดำสนิท
- **การ์ด** (`{colors.card}`): ขาว ใช้เป็นพื้นของกรอบเนื้อหา ตาราง ช่องกรอก และกล่องโต้ตอบ พื้นหน้าอ่อนกว่าการ์ดเล็กน้อยจึงแยกกรอบได้โดยไม่ใช้เงา
- **พื้นรอง** (`{colors.muted}`) และ **ตัวอักษรรอง** (`{colors.muted-foreground}`): Lot วันหมดอายุ หน่วย คำอธิบาย

### เส้น

- **เส้นแบ่ง** (`{colors.border}`): แบ่งแถวและส่วน ไม่ต้องเด่น
- **ขอบช่องกรอก** (`{colors.input}`): เข้มกว่าเส้นแบ่ง เพราะต้องเห็นว่ากรอกได้
- **วงโฟกัส** (`{colors.ring}`): คนใช้คีย์บอร์ดต้องรู้เสมอว่าอยู่ตรงไหน

### ความหมาย

- **กั้น** (`{colors.block}` `{colors.block-surface}` `{colors.block-border}` `{colors.block-foreground}`): ไปต่อไม่ได้ เช่น กั้นการขาย หรือกรอกผิดจนบันทึกไม่ได้ ตัวอักษรบนพื้น `block` ใช้ `{colors.block-solid-foreground}`
- **เตือน** (`{colors.warn}` `{colors.warn-surface}` `{colors.warn-border}` `{colors.warn-foreground}`): ควรรู้ แต่ขายต่อได้ ตัวอักษรบนพื้น `warn` ใช้ `{colors.warn-solid-foreground}`
- **ตรวจไม่ได้** (`{colors.unknown-surface}` `{colors.unknown-border}` `{colors.unknown-foreground}`): ไม่มีข้อมูล ใช้เทากับเส้นประ ห้ามเป็นเขียว เพราะไม่รู้ไม่ได้แปลว่าผ่าน
- **เสร็จแล้ว** (`{colors.done-surface}` `{colors.done-foreground}`): งานของระบบเสร็จ เช่น บันทึกบิลแล้ว ห้ามใช้กับผลตรวจยา
- **QR** (`qr` บนพื้น `qr-surface`): ดำบนพื้นขาวทุกธีมรวมโหมดมืด มีขอบขาว 4 ช่อง เพราะบางแอปอ่านสีอื่นไม่ได้ ห้ามทับใน `themes.css` และห้ามใช้กับอย่างอื่น

### ธีมของร้าน

มี 11 ธีม ทุกธีมมีโหมดสว่างและมืด รายชื่อและเหตุผลอยู่ใน `@docs/design/09-brand-ci.md` ข้อ 2

- ใส่ `data-theme="pandan"` และ `data-mode="dark"` ที่แท็ก html ไม่ใส่คือมังคุดโหมดสว่าง
- หน้าจอเรียกสีตามหน้าที่อย่างเดียว ห้ามเขียนเงื่อนไขตามชื่อธีม และห้ามใช้ `dark:` เพื่อเปลี่ยนสี
- สีกั้น เตือน ตรวจไม่ได้ และเสร็จแล้ว เหมือนกันทุกธีม ห้ามทับในธีมใด
- ฉลากยา ใบเสร็จ และโลโก้ PharmaFlow ไม่เปลี่ยนตามธีม
- เพิ่มธีม: เพิ่มสองชุดใน themes.css และหนึ่งบรรทัดใน `tokens.mjs` กับ `web/src/features/org/settings-info.ts` เพิ่มชื่อใน `shop_setting_known` ด้วย migration ใหม่ ไม่อย่างนั้นร้านเลือกไม่ได้ แล้วรัน `npm run build` กับ `npm run lint` ห้ามใช้แดงสดหรือเหลืองสดเป็นสีหลัก

### ชื่อที่มีใน tokens.css แต่ไม่อยู่ในรายการบน

- `card-foreground` `popover` `popover-foreground`: ค่าเดียวกับ card และ foreground มีไว้ให้ชิ้นส่วนของ shadcn/ui
- `destructive`: ค่าเดียวกับ block มีไว้ให้ shadcn/ui ใช้กับช่องกรอกที่ผิด ห้ามใช้ทำปุ่มลบสีแดง
- `done`: เขียวเข้มตัวเต็ม ยังไม่มีชิ้นส่วนใดใช้

## Typography

ฟอนต์สองตัวจากตระกูลเดียวกัน ใช้ตามงาน ไม่ใช่ตามความชอบ ทั้งคู่ยังเป็นข้อเสนอ

- **IBM Plex Sans Thai** ไม่มีหัว: หัวข้อ ปุ่ม ป้าย Menu ตัวเลขใหญ่ กวาดตาเร็ว
- **IBM Plex Sans Thai Looped** มีหัว: ชื่อยา เนื้อหา ตาราง แยกตัวที่คล้ายกัน เช่น ด ค ต ได้ง่ายกว่า

| ระดับ | ใช้กับ | คลาส |
|---|---|---|
| `{typography.amount}` | ยอดต้องชำระ | `text-amount` |
| `{typography.page-title}` | ชื่อหน้า | `text-2xl` |
| `{typography.section-title}` | หัวข้อใหญ่ | `text-2xl` |
| `{typography.button-lg}` | ปุ่มสำคัญที่สุดของหน้า | `text-xl` |
| `{typography.dialog-title}` | หัวกล่องโต้ตอบ | `text-lg` |
| `{typography.subheading}` | หัวข้อย่อย | `text-lg` |
| `{typography.button}` | ปุ่มทั่วไป หัวกล่องเตือน | `text-base` |
| `{typography.label}` | ชื่อช่อง ป้าย | `text-sm` |
| `{typography.table-header}` | หัวตาราง ชื่อกลุ่มใน Menu | `text-xs` |
| `{typography.caption}` | คำอธิบายและวิธีแก้ใต้ช่องกรอก | `text-xs` |
| `{typography.body-lg}` | ช่องยิง Barcode | `text-lg` |
| `{typography.body}` | เนื้อหา ช่องกรอก | `text-base` |
| `{typography.body-md}` | ตาราง กล่องคำเตือน | `text-md` |
| `{typography.menu}` | ชื่อหน้าใน Menu | `text-md` |
| `{typography.menu-active}` | หน้าที่เปิดอยู่ใน Menu | `text-md` |
| `{typography.body-strong}` | ชื่อยาในตะกร้า | `text-base` |
| `{typography.body-sm}` | Lot วันหมดอายุ คำอธิบาย | `text-sm` |
| `{typography.shortcut}` | คีย์ลัด เล็กสุดที่ใช้ได้ | `text-xs` |

- ความสูงบรรทัดกว้างกว่าฟอนต์อังกฤษ เพราะต้องเผื่อสระและวรรณยุกต์ ห้ามบีบ
- ไม่ปรับระยะตัวอักษร เพราะทำให้สระไทยเคลื่อน ยกเว้นช่อง PIN
- ใช้น้ำหนัก 400 กับ 600 เท่านั้น
- ตัวเลขในตารางและยอดเงินใช้ `tabular-nums` และชิดขวา

ฟอนต์บนฉลากยาเป็นคนละเรื่อง ดู `@docs/design/06-offline-printing.md`

## Layout

ระยะใช้ขั้นละ 4px ของในกลุ่มเดียวกันห่าง `{spacing.sm}` ถึง `{spacing.md}` ขอบในของกล่อง `{spacing.base}` ถึง `{spacing.xl}` ระหว่างส่วนใหญ่ `{spacing.section}` ใช้ `{spacing.xs}` ระหว่างชื่อช่องกับช่อง และ `{spacing.lg}` ระหว่างช่องกรอก

ความสูงของปุ่มและช่องกรอกมีสามขนาด ใช้คลาส `h-control-sm` `h-control` `h-control-lg` ห้ามใส่ตัวเลขเอง เพราะค่าจะเปลี่ยนเองบนจอสัมผัส

หน้าขายแบ่งสองคอลัมน์ ซ้ายคือช่องยิง Barcode ตะกร้า และผลตรวจยา ขวากว้าง 22rem คือลูกค้า คำเตือน ยอดเงิน และปุ่มรับเงิน ยอดเงินกับปุ่มรับเงินอยู่ล่างขวาเสมอ มือจะได้จำตำแหน่ง กติกาหน้าขายอยู่ที่ `@docs/design/03-screens-permissions.md`

## Elevation & Depth

หน้าแบนราบ แบ่งชั้นด้วยเส้นและสีพื้น เงา `shadow-overlay` ใช้ได้กับของที่ลอยเหนือหน้าเท่านั้น คือกล่องโต้ตอบและข้อความแจ้งผล ถ้าการ์ดมีเงาด้วย คนจะแยกไม่ออกว่าอะไรต้องตอบก่อน

## Shapes

มุมยิ่งใหญ่ พื้นที่ยิ่งใหญ่ ป้ายใช้ `{rounded.sm}` ปุ่มและช่องกรอกใช้ `{rounded.md}` กรอบเนื้อหาใช้ `{rounded.lg}` กล่องโต้ตอบใช้ `{rounded.xl}` ส่วน `{rounded.full}` ใช้กับของกลมเท่านั้น ปุ่มไม่เป็นทรงเม็ดยา

เส้นประใช้กับเรื่องที่ระบบไม่รู้เท่านั้น จึงแยกจากสถานะอื่นได้แม้พิมพ์ขาวดำ

## Motion & Micro-interaction

ขยับเฉพาะสีตอนชี้และกด ด้วย `state-change` ที่ 120ms เร็วพอจะรู้สึกว่าตอบทันที ไม่มีของวนซ้ำหรือขยับเพื่อตกแต่ง หน้าขายห้ามให้ใครรอภาพเคลื่อนไหว ถ้าผู้ใช้ตั้ง `prefers-reduced-motion` ให้ปิดทั้งหมด

## Voice & Content Strategy

- **น้ำเสียง:** สั้น ตรง ภาษาที่คนหน้าร้านพูด ไม่ใช้เครื่องหมายตกใจและคำโฆษณา
- **ปุ่ม:** บอกสิ่งที่จะเกิด เช่น "คืนเงิน 90.00" ไม่ใช่ "ตกลง"
- **ผลตรวจยา:** ใช้ "ไม่พบคำเตือนจากข้อมูลที่มี" ห้ามเขียนว่า "ปลอดภัย"
- **ไม่มีข้อมูล:** ใช้ "ตรวจไม่ได้ เพราะไม่มีข้อมูลยานี้" หรือ "ไม่ทราบต้นทุน" ห้ามแสดงเป็น 0 หรือเว้นว่าง
- **ผิดพลาด:** บอกวิธีแก้ เช่น "เดือนต้องเป็น 01 ถึง 12" ไม่ใช่ "เกิดข้อผิดพลาด กรุณาลองใหม่"
- **ออฟไลน์:** ใช้ "เน็ตหลุด ขายต่อได้"
- **ชื่อสินค้า:** แสดงเป็นภาษาอังกฤษ ชื่อไทยเป็นชื่อเรียกอื่นที่ค้นเจอ
- **คำทับศัพท์:** เขียนเป็นอังกฤษ เช่น Lot, Stock, Barcode, Promotion, Dashboard, Order, Online/Offline, Menu, Template, Credit คำไทยที่คนใช้กันแล้วคงไว้ ได้แก่ บิล สแกน สลิป โปรแกรม แบบฟอร์ม กราฟ การ์ด เซ็น
- **ฉลากยา:** วิธีใช้และคำเตือนเป็นภาษาไทย ฉลากภาษาอื่นไม่บังคับพิมพ์ไทยคู่
- **ตัวเลข:** เงินมีทศนิยมสองตำแหน่งและมีจุลภาค เช่น 1,250.50 วันหมดอายุเป็นเดือน/ปี พ.ศ. สองหลัก เช่น 08/70

## Components

รูปแบบนี้ไม่มีช่องสำหรับสีเส้นขอบ จึงเขียนเส้นเป็นชิ้นส่วนแยกที่สูง 1px หรือ 2px โค้ดจริงของแต่ละชิ้นกด "ดูโค้ด" ได้ใน `@design-system/dist/index.html`

ส่วนประกอบของโปรแกรมอยู่ใน `web/src/ui` ปุ่ม ช่องกรอก ตาราง และกล่องสร้างจาก shadcn/ui บน Base UI ตารางใช้ TanStack Table ลองทุกชิ้นได้ที่หน้าตัวอย่างตอนพัฒนา `/samples.html`

### ปุ่ม

ใน `Button` เลือกแบบด้วย `variant`: `action` · `default` คือ `button-primary` · `secondary` · `outline` · `ghost` ส่วน `size="sm"` คือ `button-small` และ `IconButton` คือ `button-icon`

- **`button-action`**: ขั้นสำคัญที่สุดของหน้า เช่น รับเงิน สูงกว่าปุ่มอื่นเพื่อให้กดง่าย
- **`button-action-hover`**: เขียวเข้มขึ้นหนึ่งขั้น
- **`button-primary`**: งานหลักที่ไม่ใช่การรับเงิน เช่น บันทึกใบรับ เภสัชกรยืนยัน
- **`button-primary-hover`**: ม่วงสว่างขึ้นหนึ่งขั้น
- **`button-secondary`**: งานเสริมในหน้า เช่น เพิ่มสินค้า
- **`button-secondary-hover`**: เข้มขึ้นหนึ่งขั้น
- **`button-outline`**: ทางเลือก รวมถึงลบและยกเลิก มีขอบ `input-border` ปุ่มลบไม่เป็นสีแดง แต่ถามยืนยันพร้อมบอกผลที่จะเกิด
- **`button-outline-hover`**: พื้นม่วงจาง
- **`button-ghost`**: งานเบาที่สุด เช่น ดูประวัติ
- **`button-ghost-hover`**: พื้นม่วงจาง
- **`button-small`**: ใช้ในตารางและแถวปุ่มย่อย มีขอบ `input-border`
- **`button-icon`**: ต้องมี `aria-label` ทุกปุ่ม
- **`shortcut-key`**: คีย์ลัดท้ายปุ่มที่ใช้บ่อย เช่น F4 หรือ Alt+Q แสดงค่าที่เครื่องนี้ตั้งไว้ · ไม่แสดงบนจอแคบกว่า 768px และจอสัมผัส · ใช้ได้เฉพาะ F2 F4 และ Alt กับตัวอักษรหรือเลขแถวบน เว้น Alt+D Alt+E Alt+F เพราะคีย์อื่นชนกับเบราว์เซอร์ การพิมพ์ หรือเครื่องยิง · F8 ใช้กับช่องลูกค้าเท่านั้น · ปุ่มในแถวแสดงคีย์เฉพาะแถวที่เลือกอยู่ ซึ่งมีกรอบและคำว่า "เลือกอยู่"

Enter ที่กดค้างไม่มีผลกับปุ่มและช่องกรอกใด นอกจากขึ้นบรรทัดใหม่ในช่องพิมพ์หลายบรรทัด เพราะ Enter ที่ยืนยันกล่องแล้วยังค้างอยู่จะกดปุ่มหรือส่งฟอร์มที่ได้โฟกัสกลับ แล้วเปิดกล่องเดิมซ้ำ

ปุ่มที่กดไม่ได้ใช้พื้น `{colors.muted}` ตัวอักษร `{colors.muted-foreground}` และต้องเขียนเหตุผลไว้ข้างปุ่ม · ระหว่างบันทึก ปุ่มกดซ้ำไม่ได้และบอกว่ากำลังบันทึก

### ช่องกรอก

- **`input`**: ชื่อช่องอยู่บนช่องเสมอ ไม่ใช้ข้อความในช่องแทนชื่อ
- **`input-border`**: ขอบ 1px ถ้ากรอกผิดเปลี่ยนเป็น 2px สี `{colors.block}`
- **`input-error-text`**: อยู่ใต้ช่อง บอกวิธีแก้
- **`input-disabled`**: พื้นเทา ค่าที่ไม่รู้เขียนว่าไม่ทราบ
- **ค่าที่ไม่รู้ในตัวเลือก**: รายการเลือกและชุดปุ่มเขียนว่าไม่ทราบและไม่เลือกค่าแรกให้ ช่องกามีขีดกลางและคำว่าไม่ทราบ ไม่ใช่ช่องว่าง
- **`search-field`**: ช่องค้นหาและยิง Barcode ของหน้าขาย ใหญ่กว่าช่องอื่นเพราะใช้ทุกบิล
- **`focus-ring`**: เส้น 2px ห่างจากขอบ 2px
- **`focus-ring-on-plum`**: บนพื้นม่วงใช้เขียวตอง ใส่คลาส `on-plum` ที่กรอบ

### ป้าย

- **`badge-dangerous-drug`**: ยาอันตราย ใช้ม่วงเพราะเป็นข้อมูล ไม่ใช่คำเตือน
- **`badge-controlled-drug`**: ยาควบคุมพิเศษ ม่วงเข้มกว่าเพราะคุมเข้มกว่า
- **`badge-not-drug`**: ไม่ใช่ยา มีเส้นขอบ `divider`
- **`badge-block`**: กั้นขาย หรือหมดอายุห้ามขาย มีไอคอน
- **`badge-warn`**: ใกล้หมดอายุ มีไอคอน
- **`badge-unknown`**: ตรวจไม่ได้ หรือยังไม่ระบุประเภท เส้นประ
- **`badge-done`**: บันทึกแล้ว

### กล่องคำเตือน

ผลตรวจมีสี่แบบ รวมไว้ที่เดียว ไม่เด้งซ้อนกัน

- **`notice-block`**: ขายต่อไม่ได้จนกว่าเภสัชกรยืนยันพร้อมเหตุผล ปุ่มรับเงินถูกแทนด้วยปุ่มเภสัชกรยืนยัน
- **`notice-block-border`**: เส้นทึบ
- **`notice-warn`**: ขายต่อได้ คำเตือนที่ต้องรับทราบกดครั้งเดียวต่อบิลที่ปุ่ม "รับทราบและรับเงิน" ขึ้นใหม่เมื่อมีข้อใหม่ เนื้อหาเปลี่ยน ผู้รับยา ผู้ซื้อ การซื้อแทน หรือคำตอบเปลี่ยน หรือคนขายเปลี่ยน
- **`notice-warn-border`**: เส้นทึบ
- **`notice-unknown`**: ตรวจไม่ได้ บอกว่าขาดข้อมูลอะไร
- **`notice-unknown-border`**: เส้นประ
- **`notice-none`**: ตรวจแล้วไม่พบ ไม่มีไอคอนถูกและไม่มีสีเขียว บอกด้วยว่าอะไรยังไม่ได้ตรวจ

ข้อที่ไม่ต้องกดไม่ทำให้แผงขึ้น หน้าขายบอกจำนวนในบรรทัดเดียวเหนือยอดเงิน พร้อมปุ่ม "ดู" บรรทัดนี้สูงเท่าเดิมแม้ไม่มีข้อใด ปุ่มรับเงินจึงไม่เลื่อน ในแผง ข้อเหล่านี้พับเป็นหนึ่งบรรทัดใต้ข้อที่ต้องกด ข้อที่กั้นห้ามพับ

### โครงหน้า

- **`status-bar`**: แถบบน บอก Online/Offline รอบขาย เภสัชกร และเครื่อง
- **`menu-item`**: Menu 8 กลุ่มบนพื้นม่วง ชื่อกลุ่มเป็นหัวข้อเล็ก หน้าอยู่ใต้กลุ่มและมีไอคอน ไม่ต้องกางหรือหุบ
- **`menu-item-active`**: พื้นสว่างขึ้น ตัวอักษรเขียวตองและหนา · Menu ที่เหลือแต่ไอคอนมีขีด 3px ด้านซ้าย แถบล่างของจอแคบมีขีด 3px ด้านบน เพื่อไม่ใช้สีอย่างเดียว
- **`table-header`**: ตัวเล็กสีเทา เส้นล่างเหมือนเส้นแบ่งแถว
- **`table-row`**: แถวสูงตามเนื้อหา
- **`table-row-hover`**: พื้นม่วงจางมาก
- **`table-row-selected`**: พื้นม่วงจาง
- **`divider`**: เส้นแบ่ง 1px
- **`total-amount`**: ยอดต้องชำระ ตัวใหญ่ที่สุดในหน้า
- **`dialog`**: ใช้เมื่อต้องหยุดตัดสินใจจริง รวมทุกเรื่องไว้กล่องเดียว กด Esc ปิด · หัวกล่องมีปุ่มปิด ปุ่มยืนยันอยู่ขวาล่าง · จอแคบกว่า 640px กล่องชิดขอบล่างและปุ่มเต็มความกว้าง

กล่องเปิดแล้วโฟกัสอยู่ที่ช่องกรอกแรก กด Enter ในช่องชนิดใดก็คือยืนยัน ถ้าไม่มีช่องกรอก โฟกัสอยู่ที่ตัวกล่อง ต้องกด Tab ไปที่ปุ่มยืนยันก่อน Enter จึงยืนยัน

**เครื่องยิง Barcode ห้ามยืนยันกล่องและห้ามเปลี่ยนตัวเลือกในกล่อง** เพราะเครื่องยิงพิมพ์รหัสเร็วแล้วกด Enter ให้เอง กล่องจึงไม่รับ Enter ที่ตามหลังคีย์ก่อนหน้าไม่ถึง 50 มิลลิวินาที และไม่รับ Enter ที่กดค้าง ช่องว่างในรหัสก็ไม่กดปุ่มหรือกาช่อง ส่วนกล่องเลือกในกล่องไม่รับการพิมพ์ตัวอักษรเพื่อหาตัวเลือก ใช้ลูกศรแทน กฎนี้กันไม่ได้เมื่อเครื่องยิงช้ากว่านั้นหรือตั้งให้เว้นจังหวะก่อน Enter และรหัสที่ยิงยังเข้าไปอยู่ในช่องที่โฟกัสอยู่

ระหว่างบันทึก กล่องอยู่ที่เดิม ปิด กดซ้ำ และแก้ค่าในช่องไม่ได้ ถ้าบันทึกไม่สำเร็จกล่องยังเปิดอยู่ให้ลองใหม่

คีย์ลัดของหน้าใต้กล่องที่กดแล้วทำงานไม่ได้และคนกดจะพิมพ์ต่อทันที เช่น คีย์ลงเวรที่ตามด้วย PIN ให้บอกเหตุทับกล่องนั้นด้วย `tellOver` ข้อความรับโฟกัสไว้ ที่พิมพ์ต่อจึงไม่ลงช่องของกล่อง แล้วคืนโฟกัสที่เดิม

## Do's and Don'ts

- Do ใช้ `button-action` หน้าละหนึ่งปุ่ม
- Do เขียนข้อความกำกับทุกสถานะ
- Do ใช้ `h-control` กับปุ่มและช่องกรอก
- Do บอกว่าไม่รู้ เมื่อไม่มีข้อมูล
- Do ใช้โลโก้จาก `assets/` แถบบนของทุกธีมใช้ไฟล์ที่ลงท้าย `-dark`
- Don't ใช้เขียวตองเป็นตัวอักษรบนพื้นขาว
- Don't ใช้แดงหรือเหลืองตกแต่ง หรือทำปุ่มลบสีแดง
- Don't ใช้สีเขียวหรือคำว่า "ปลอดภัย" กับผลตรวจยา
- Don't ใส่รหัสสีหรือสีดิบในหน้าจอ
- Don't ใส่เงาให้การ์ดหรือปุ่ม
- Don't โหลดฟอนต์หรือไฟล์จากเน็ต เพราะโปรแกรมต้องทำงานตอนเน็ตหลุด

## Responsive Behavior

จอสัมผัสดูจากชนิดอุปกรณ์ (`pointer: coarse`) ไม่ใช่ความกว้างจอ บังคับเองได้ด้วย `data-density="touch"` หรือ `data-density="mouse"` ที่แท็ก html

| ขนาด | เมาส์ | จอสัมผัส |
|---|---|---|
| เล็ก | `{spacing.control-sm}` (36px) | `{spacing.touch.control-sm}` (44px) |
| ทั่วไป | `{spacing.control}` (44px) | `{spacing.touch.control}` (52px) |
| ใหญ่ | `{spacing.control-lg}` (56px) | `{spacing.touch.control-lg}` (64px) |

โครงหน้าเปลี่ยนตามความกว้าง

| กว้าง | Menu |
|---|---|
| 1180px ขึ้นไป | แถบซ้ายพร้อมชื่อ ยกเว้นหน้าขายที่เหลือเฉพาะไอคอน |
| 768 ถึง 1179px | แถบซ้ายเฉพาะไอคอน ชื่อขึ้นตอนชี้ |
| ต่ำกว่า 768px | แถบล่าง 5 ปุ่ม ปุ่มสุดท้ายเปิด Menu ทั้งหมดจากด้านซ้าย |

หน้าขายสองคอลัมน์ต้องกว้างอย่างน้อย 60rem (960px) ตารางที่กว้างกว่าจอเลื่อนด้านข้างในกรอบของตัวเอง ไม่ดันทั้งหน้า ต่ำกว่า 768px แต่ละแถวของตารางเรียงเป็นบรรทัด ชื่อช่องอยู่หน้าค่า

## Known Gaps

เรื่องต่อไปนี้ยังไม่ได้ออกแบบ ให้ถามก่อน อย่าเดา

- โหมดมืดยังไม่ได้ลองบนจอจริงในร้าน และเงายังเป็นค่าของโหมดสว่าง
- หน้าขายบนจอแคบกว่า 960px
- กราฟและสีของกราฟในรายงาน
- หน้ารอโหลด
- สีที่ยังไม่มีชื่อตามหน้าที่: ข้อความแจ้งผลและม่านหลังกล่องใช้ `plum-950` สองจุดนี้จึงยังไม่เปลี่ยนตามธีม

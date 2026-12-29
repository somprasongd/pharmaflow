import { X } from 'lucide-react'
import { useId, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { IconButton } from '@/ui/button'
import { Field, FieldDescription, FieldError, FieldLabel } from '@/ui/field'
import { Input } from '@/ui/input'
import { useFocusKept } from '@/ui/use-focus-kept'
import { usePaused } from '@/ui/use-paused'
import { codeWords, hasCode, isMatched, isSamePart, unmatchedWords, withParts, type Finder, type ListTopic, type Part } from './history-words'
import type { Sale } from './use-sale'

type HistoryPickerProps = {
  topic: ListTopic; label: string; sale: Pick<Sale, 'catalogue' | 'around'>; finder: Finder
  parts: readonly Part[]; onChange: (to: (parts: readonly Part[]) => readonly Part[]) => void
  typed: string; hasToChoose: boolean; onType: (text: string) => void
}

const labels = { allergies: 'ค้นตัวยาหรือยี่ห้อที่แพ้ หรือพิมพ์เอง', conditions: 'ค้นหรือพิมพ์ชื่อโรค', medicines: 'ค้นตัวยาหรือยี่ห้อที่กินอยู่ หรือพิมพ์เอง' }

/** What somebody has or takes: found by name in what this device knows, or in their words. */
export function HistoryPicker({ topic, label, sale, finder, parts, onChange, typed, hasToChoose, onType }: HistoryPickerProps) {
  const id = useId()
  const input = useRef<HTMLInputElement>(null)
  const keepFocus = useFocusKept(input)
  const { catalogue, around } = sale
  // As in the search of the page: to look through thousands of products for each digit would hold up a scan.
  const paused = usePaused(typed, 100)
  const text = typed.trim() && paused
  const { options, isMore, first: ofAllergy } = useMemo(() => finder.find(topic, text, { catalogue, around }), [finder, topic, text, catalogue, around])
  const [chosen, setChosen] = useState<{ of: string; key: string | undefined }>()
  // The words as they are only when nothing else was found.
  const first = text && (ofAllergy === undefined ? options.find(({ isNear, key }) => !isNear && (key !== 'text' || options.length === 1))?.key : ofAllergy)
  const isChosen = chosen?.of === text
  const at = options.findIndex(({ key }) => key === (isChosen ? chosen.key : first))
  /** It is the last one, so somebody has to be told, and the arrow down goes to what was found. */
  const isAsTyped = !isChosen && ofAllergy === 'text' && options.length > 1

  function add(option: (typeof options)[number]) {
    onChange((all) => withParts(all, option.adds))
    onType('')
    setChosen(undefined)
    input.current?.focus()
  }
  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return
    // The first one is for what was typed, and the next one closes the dialog.
    if (event.key === 'Escape' && typed) { event.preventDefault(); event.stopPropagation(); onType('') }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const to = Math.max(0, Math.min(options.length - 1, (isAsTyped ? -1 : at) + (event.key === 'ArrowDown' ? 1 : -1)))
      setChosen({ of: text, key: options[to]?.key })
      document.getElementById(`${id}${to}`)?.scrollIntoView({ block: 'nearest' })
    }
    // That of a scanner was stopped before it came here (useScanGuard).
    if (event.key === 'Enter' && !event.isDefaultPrevented() && options[at] && text === typed.trim()) { event.preventDefault(); add(options[at]) }
  }

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <ul aria-label={`${label}ที่ใส่แล้ว`} className="flex flex-col gap-1 empty:hidden">
        {parts.map((part) => (
          <li key={JSON.stringify(part)} className="flex items-center gap-2 rounded-md border border-border pl-3">
            <span className="min-w-0 flex-1 py-1.5 wrap-anywhere">{finder.nameOf(part)}{!isMatched(part, around.codes) && <span className="block text-sm text-muted-foreground">{unmatchedWords(topic)}</span>}</span>
            <IconButton label={`เอาออก ${finder.nameOf(part)}`} onClick={() => { keepFocus(); onChange((all) => all.filter((each) => !isSamePart(each, part))) }}><X className="size-5" /></IconButton>
          </li>
        ))}
      </ul>
      <Field>
        <FieldLabel htmlFor={id}>{labels[topic]}</FieldLabel>
        <Input
          id={id} ref={input} type="text" autoComplete="off" spellCheck={false} maxLength={100} value={typed} onChange={(event) => onType(event.target.value)} onKeyDown={onKeyDown}
          role="combobox" aria-autocomplete="list" aria-expanded={options.length > 0} aria-controls={`${id}list`} aria-activedescendant={options[at] ? `${id}${at}` : undefined} aria-describedby={`${id}hint`}
        />
        {hasCode(typed) ? <FieldError id={`${id}hint`}>{codeWords}</FieldError> : hasToChoose ? <FieldError id={`${id}hint`}>ยังปิดไม่ได้ ชื่อนี้อาจเป็นวาร์ฟาริน ให้เลือกจากรายการ ไม่มีที่ตรงให้เลือกใส่ตามที่พิมพ์</FieldError> : <FieldDescription id={`${id}hint`}>{isAsTyped || isMore ? [isAsTyped && 'กด Enter จะใส่ตามที่พิมพ์ ถ้ามีชื่อที่ตรงให้เลือกจากรายการ', isMore && 'แสดงเฉพาะรายการแรก ๆ พิมพ์เพิ่มให้แคบลง'].filter(Boolean).join(' · ') : parts.length ? 'เพิ่มได้อีก' : 'ใส่อย่างน้อยหนึ่งชื่อ ระหว่างนี้นับเป็นไม่ทราบ จำชื่อไม่ได้ให้พิมพ์ตามที่ลูกค้าบอก'}</FieldDescription>}
      </Field>
      <div id={`${id}list`} role="listbox" aria-label={`ผลค้น ${label}`} className={options.length ? 'max-h-52 shrink-0 overflow-y-auto rounded-md border border-border bg-card' : 'hidden'}>
        {options.map((option, i) => (
          <button key={option.key} id={`${id}${i}`} type="button" role="option" aria-selected={i === at} tabIndex={-1} onMouseDown={(event) => event.preventDefault()} onClick={() => add(option)}
            className={`flex min-h-control w-full flex-col justify-center border-b border-border px-3 py-1.5 text-left last:border-b-0 ${i === at ? 'bg-secondary' : 'hover:bg-accent'}`}>
            <span className="font-semibold wrap-anywhere">{option.title}</span>
            {option.about && <span className="text-sm wrap-anywhere text-muted-foreground">{option.about}</span>}
          </button>
        ))}
      </div>
    </div>
  )
}

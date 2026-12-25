/** The first letter of the name. A vowel that is written before its letter says nothing. */
export function Avatar({ name }: { name: string }) {
  return <span aria-hidden className="inline-flex size-8.5 shrink-0 items-center justify-center rounded-full bg-action font-display font-semibold text-action-foreground">{/[^\sเ-ไ]/.exec(name)?.[0]}</span>
}

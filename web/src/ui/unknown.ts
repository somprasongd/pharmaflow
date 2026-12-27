/** What to show for a value nobody knows. Never a zero, never an empty space. */
export const UNKNOWN = 'ไม่ทราบ'

type Named = { tradeName: string; strengthText: string | null; kind?: string | null }
/** A product with its strength. Only of a drug or herbal is a missing one said: other things may have none. */
export const productName = ({ tradeName, strengthText, kind }: Named) =>
  [tradeName, strengthText || ((kind === 'drug' || kind === 'herbal') && `ความแรง${UNKNOWN}`)].filter(Boolean).join(' ')

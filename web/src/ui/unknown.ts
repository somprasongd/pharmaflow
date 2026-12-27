/** What to show for a value nobody knows. Never a zero, never an empty space. */
export const UNKNOWN = 'ไม่ทราบ'

/** A product with its strength, also when nobody knows it: a search for a strength shows those too, of any kind. */
export const productName = ({ tradeName, strengthText }: { tradeName: string; strengthText: string | null }) => `${tradeName} ${strengthText ?? `ความแรง${UNKNOWN}`}`

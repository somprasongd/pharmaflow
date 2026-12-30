/** Word for word, and with the lines as they were written. */
export const Texts = ({ title, rows }: { title: string; rows: [name: string, text: string | null][] }) => (
  <div>
    <h5 className="text-sm font-semibold text-muted-foreground">{title}</h5>
    {rows.map(([name, text], at) => <p key={at} className="whitespace-pre-line">{name && <span className="text-muted-foreground">{name}: </span>}{text ?? <span className="text-muted-foreground">ต้นฉบับไม่บอก</span>}</p>)}
  </div>
)

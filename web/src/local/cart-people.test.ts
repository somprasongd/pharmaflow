// @vitest-environment happy-dom
import { expect, test } from 'vitest'
import { cartOf, shopWith } from '@/samples/sale-gates'
import { areOfAnother, areOfThisOne, askAgain, askAnew, isAsked, setAnswer, setCustomer, setNames, type Cart } from './cart'

// Everybody is made up. What somebody said says by itself who they are, so that this knows whose it is without asking the cart.
const around = shopWith({ person: 1 })
const late = { ...around, at: around.at + 25 * 3_600_000 }
const files = ['a', 'b'].map((key) => ({ key, name: 'ชื่อซ้ำสมมติ' }))
const names = ['ชื่อซ้ำสมมติ', 'พิมพ์เองสมมติ']
type Said = Pick<Cart, 'answers'>
const idOf = (file: Cart['customer'], name: string | null, isForAnother: boolean | null) => file?.key ?? `${!!isForAnother} ${name ?? ''}`
const takerOf = (cart: Cart) => idOf(cart.customer, cart.receiver, cart.isForAnother)
const buyerOf = (cart: Cart) => idOf(cart.buyerCustomer, cart.buyer, false)
const topics = ['allergies', 'conditions'] as const
const saidIn = ({ answers }: Said, topic: (typeof topics)[number]) => { const its = answers[topic]; return its.is === 'yes' ? (its.these[0] as { text: string }).text : null }
const sayAs = <T extends Said>(its: T, to: (who: string) => string): T => topics.reduce((now, topic) => { const who = saidIn(now, topic); return who === null ? now : { ...now, answers: { ...now.answers, [topic]: { is: 'yes', these: [{ text: to(who) }] } } } }, its)
/** Whoever had no name gets the first one in their place, and a name the first file with it (POS-04/S12). */
const as = (who: string, file: Cart['customer'], name: string | null, isForAnother: boolean) => ([`${isForAnother} `, `${isForAnother} ${name}`].includes(who) ? idOf(file, name, isForAnother) : who)
function known(cart: Cart): Cart {
  const ofBuyer = (who: string) => as(who, cart.buyerCustomer, cart.buyer, false)
  return { ...sayAs(cart, (who) => { const its = as(who, cart.customer, cart.receiver, !!cart.isForAnother); return cart.isForAnother ? ofBuyer(its) : its }), ownAnswers: cart.ownAnswers && sayAs(cart.ownAnswers, ofBuyer) }
}

const keyOf = (cart: Cart) => JSON.stringify({ ...cart, prescription: cart.prescription && { ...cart.prescription, renamed: null }, changedAt: null, areAnswersCleared: null })
type Act = (cart: Cart) => Cart
/** Everything that somebody can do. */
const acts: Record<string, Act> = {
  'for another': (cart) => setNames(cart, around, { ...cart, isForAnother: true }).cart,
  'for themselves': (cart) => setNames(cart, around, { ...cart, isForAnother: false }).cart,
  'is of this one': (cart) => { const now = areOfThisOne(cart, around).cart; return cart.receiver ? sayAs(now, () => takerOf(now)) : now },
  'ask again': (cart) => askAgain(cart, around).cart,
  'ask anew': (cart) => askAnew(cart, around, cart.isForAnother).cart,
  'somebody new': (cart) => askAnew(cart, around).cart,
  'too late': (cart) => ({ ...setNames(cart, late, cart).cart, changedAt: around.at }),
}
for (const topic of topics) {
  acts[`say ${topic}`] = (cart) => setAnswer(cart, around, topic, { is: 'yes', these: [{ text: takerOf(cart) }] }).cart
  acts[`unsay ${topic}`] = (cart) => setAnswer(cart, around, topic, { is: 'not_asked' }).cart
}
for (const isBuyer of [false, true]) {
  for (const its of [...files, ...names.map((name) => ({ key: null, name })), null]) acts[`choose ${isBuyer} ${its?.key} ${its?.name}`] = (cart) => (isBuyer && !cart.isForAnother ? cart : setCustomer(cart, around, its, isBuyer).cart)
  for (const name of [...names, null]) acts[`type ${isBuyer} ${name}`] = (cart) => setNames(cart, around, { ...cart, [isBuyer ? 'buyer' : 'receiver']: name }).cart
}

test('POS-07/S130 whatever somebody does, a prescription goes when another one takes the drug, and the page knows', () => {
  const start = cartOf(around, [[1, 1]])
  const all = new Map([[keyOf(start), start]])
  const [wrong, seen]: [Record<string, string>, number[]] = [{}, [0, 0]]
  for (const cart of all.values()) for (const [what, act] of Object.entries(acts).filter(([each]) => !each.endsWith('conditions'))) {
    const plain = act(cart)
    if (!all.has(keyOf(plain))) all.set(keyOf(plain), plain)
    for (const patientName of [null, 'ผู้ป่วยสมมติ']) {
      const paper = { patientName, keys: [1] } as never
      const now = act({ ...cart, prescription: paper, changedAt: around.at })
      const isTurned = !!now.isForAnother !== !!cart.isForAnother
      const isSame = cart.customer ? cart.customer.key === now.customer?.key : !cart.receiver || cart.receiver === now.receiver
      const isNobody = !cart.customer && !cart.receiver && cart.isForAnother === null && !isAsked(cart)
      const isToStay = !['ask again', 'ask anew', 'somebody new', 'too late'].includes(what) && (isTurned ? !!patientName || isNobody || (!!cart.customer && isSame) : isSame)
      if (!!now.prescription !== isToStay || now.isPrescriptionGone === isToStay) wrong[`${what} ${patientName}`] ??= JSON.stringify([cart, now])
      if (now.customer?.key !== plain.customer?.key || now.receiver !== plain.receiver) wrong[`who ${what}`] ??= JSON.stringify([cart, now])
      seen[+isToStay]!++
    }
  }
  expect([wrong, Math.min(...seen, all.size) > 500]).toEqual([{}, true])
}, 60_000)

test('POS-04/S44 after all of these in any order, what was said is of whoever takes the drug or the page warns, and whoever buys comes back as themselves', () => {
  const start = cartOf(around, [[1, 1]])
  const ways = new Map([[keyOf(start), '']])
  const wrong: Record<string, string> = {}
  const all = [start]
  for (const cart of all) for (const [what, act] of Object.entries(acts)) {
    const [now, way] = [known(act(cart)), `${ways.get(keyOf(cart))} > ${what}`]
    const isOfOther = topics.some((topic) => ![null, takerOf(now)].includes(saidIn(now, topic)))
    if (isOfOther && !areOfAnother(now)) wrong.whose ??= way
    // Once two said something only a press says that all of it is of one again.
    if (!isOfOther && areOfAnother(now) && now.askedOf !== 'several') wrong.for_nothing ??= way
    if (what === 'for themselves' && cart.isForAnother && (takerOf(now) !== buyerOf(cart) || now.receiver !== cart.buyer || now.buyer !== null)) wrong.who ??= way
    if (now.customer && now.receiver !== now.customer.name) wrong.name ??= way
    if (ways.has(keyOf(now))) continue
    ways.set(keyOf(now), way)
    all.push(now)
  }
  expect(wrong).toEqual({})
  expect(all.length).toBeGreaterThan(3_000)
}, 60_000)

test('POS-07/S191 POS-07/S192 POS-07/S193 a name that somebody corrects keeps the prescription while it is near the one that it came to, in whatever order', () => {
  // One and two are two letters apart, and so are two and three: one and three are four.
  const [one, two, three, far] = ['คนสมมติ กขคงจฉ', 'คนสมมติ กขคงชซ', 'คนสมมติ กขฌญชซ', 'อีกคนที่ชื่อไกลสมมติ']
  const near = new Set([`${one} ${two}`, `${two} ${three}`].flatMap((pair) => { const [a, b] = pair.split(/ (?=คนสมมติ)/); return [pair, `${b} ${a}`] }).concat([one, two, three, far].map((name) => `${name} ${name}`)))
  const typing: Record<string, Act> = Object.fromEntries([one, two, three, far].flatMap((name): [string, Act][] => [
    [`type ${name}`, (cart) => setNames(cart, around, { ...cart, receiver: name }).cart], [`choose ${name}`, (cart) => setCustomer(cart, around, { key: null, name }).cart], [`file ${name}`, (cart) => setCustomer(cart, around, { key: `demo ${name}`, name }).cart],
  ]))
  const others: Record<string, Act> = {
    'no name': (cart) => setNames(cart, around, { ...cart, receiver: null }).cart, 'nobody': (cart) => setCustomer(cart, around, null).cart,
    ...Object.fromEntries(['for another', 'for themselves', 'ask again', 'ask anew', 'somebody new', 'too late', 'is of this one', 'say allergies'].map((what) => [what, acts[what]!])),
  }
  const empty = cartOf(around, [[1, 1]])
  const start = { ...setNames(empty, around, { ...empty, receiver: one }).cart, changedAt: around.at }
  for (const patientName of [null, 'ผู้ป่วยสมมติ']) {
    const first: Cart = { ...start, prescription: { patientName, keys: [1], of: one } as never }
    /** Whose name it came to, and the same of whoever buys, told apart from what the cart says of it. */
    const all = new Map([[keyOf(first), { cart: first, of: one, buys: one }]])
    const [wrong, seen]: [Record<string, string>, number[]] = [{}, [0, 0, 0]]
    for (const { cart, of, buys } of all.values()) for (const [what, act] of Object.entries({ ...typing, ...others })) {
      const now = act(cart)
      const [isTyped, isTurned] = [!cart.customer && !now.customer && !!cart.receiver && !!now.receiver, !!cart.isForAnother !== !!now.isForAnother]
      const isCorrected = isTyped && !isTurned && cart.receiver !== now.receiver
      const isAnew = ['ask again', 'ask anew', 'somebody new', 'too late'].includes(what)
      if (isTyped && !isTurned && !isAnew && !!now.prescription !== (!isCorrected || (!!patientName && near.has(`${of} ${now.receiver}`)))) wrong[what] ??= JSON.stringify([of, cart, now])
      if (isCorrected && now.prescription && now.prescription.renamed !== (cart.prescription!.renamed ?? 0) + 1) wrong[`same ${what}`] ??= JSON.stringify([cart, now])
      // Out of a file, to nobody, or to the file of a name that is only near.
      const isOther = !isTurned && !!cart.receiver && (cart.customer ? cart.customer.key !== now.customer?.key : !now.receiver || (!!now.customer && now.receiver !== cart.receiver))
      if ((isOther || isAnew) && (now.prescription || !now.isPrescriptionGone)) wrong[`other ${what}`] ??= JSON.stringify([cart, now])
      seen[isCorrected ? (now.prescription ? 0 : 1) : 2]!++
      const next = isTurned && !now.isForAnother ? buys : now.customer || !now.receiver || near.has(`${of} ${now.receiver}`) ? of : now.receiver
      const kept = { ...now, changedAt: around.at }
      if (now.prescription && !all.has(`${keyOf(kept)}${next}`)) all.set(`${keyOf(kept)}${next}`, { cart: kept, of: next, buys: isTurned ? of : buys })
    }
    expect([wrong, seen.map((n) => n > 20), all.size > (patientName ? 200 : 2)]).toEqual([{}, [!!patientName, true, true], true])
  }
})

test.each([
  ['สมมติ', 'สมมตี', true], ['สมมติ', 'สมมตี้', false], ['Demo Name', 'demo  nmae', true], ['กข', 'กค', false], ['กขค', 'กขง', true], ['คนสมมติ น้ำ', 'คนสมมติ นํ้า', true], ['คนสมมติ หนึ่ง', 'คนสมมติ', false], ['ชื่อสมมติที่ยาวมากพอ', 'ชื่อสมมติที่ยาวมากกกก', false], ['ชื่อสมมติที่ยาวมากพอ', 'ชื่อสมมติที่ยาวมากกอ', true],
  ['นางสาวเอ', 'นางสาวบี', false], ['เด็กชาย เอ', 'เด็กชาย บี', false], ['ด.ญ.เอ', 'ด.ญ.บี', false], ['นาย กขค', 'นางสาว กขค', true], ['นาย', 'นาง', false], ['นางสาวิสมมติ', 'สาวิสมมติ', true],
])('POS-07/S191 POS-07/S192 from %s to %s: it stays is %s', (from, to, is) => {
  const empty = cartOf(around, [[1, 1]])
  const named = setNames(empty, around, { ...empty, receiver: from }).cart
  const cart: Cart = { ...named, prescription: { patientName: 'ผู้ป่วยสมมติ', keys: [1], of: from } as never }
  expect([setNames(cart, around, { ...cart, receiver: to }), setCustomer(cart, around, { key: null, name: to })].map((did) => [!!did.cart.prescription, did.cart.isPrescriptionGone])).toEqual([[is, !is], [is, !is]])
})

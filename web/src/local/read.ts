import { isObject, isWhole } from './cart'

// Reads what came from outside, field by field. What is not named is left out, and what is not right says where it is.

export class NotRight extends Error {
  constructor(readonly where: string) { super('not right') }
}
/** Gives what it knows of x, or throws NotRight. */
export type Read<T> = (x: unknown) => T

export const is = <T>(isRight: (x: unknown) => boolean): Read<T> => (x) => {
  if (!isRight(x)) throw new NotRight('')
  return x as T
}
export const oneOf = <T extends string>(all: Record<string, T>) => is<T>((x) => Object.values<unknown>(all).includes(x))
export const orNull = <T>(read: Read<T>): Read<T | null> => (x) => (x === null ? null : read(x))
function at<T>(name: string | number, x: unknown, read: Read<T>) {
  try { return read(x) } catch (e) { throw e instanceof NotRight ? new NotRight(`.${name}${e.where}`) : e }
}
export const list = <T>(read: Read<T>): Read<T[]> => (x) => Array.from(is<unknown[]>(Array.isArray)(x), (each, i) => at(i, each, read))
/** A new field in one of the types does not compile until it is read here. */
export const fields = <T>(all: { [Name in keyof T]-?: Read<T[Name]> }): Read<T> => (x) => {
  const from = is<Record<string, unknown>>(isObject)(x)
  return Object.fromEntries(Object.entries<Read<unknown>>(all).map(([name, read]) => [name, at(name, from[name], read)])) as T
}

export const id = is<number>((x) => isWhole(x, 1))
export const text = is<string>((x) => typeof x === 'string' && x.trim() !== '')
export const yesOrNo = is<boolean>((x) => typeof x === 'boolean')

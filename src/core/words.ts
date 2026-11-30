/** `1 gap`, `2 gaps`: the count, then the noun in the form the count takes. */
export function plural(count: number, word: string, many = `${word}s`): string {
  return `${count} ${count === 1
    ? word
    : many}`
}

/** `value` as one POSIX sh word, single-quoted. */
export const shQuote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;

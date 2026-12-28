/** Palavra no singular ou plural conforme a quantidade: `${n} ${plural(n, "prazo", "prazos")}`. */
export function plural(count: number | bigint | string | null | undefined, one: string, many: string): string {
  return Number(count) === 1 ? one : many;
}

/** Máscaras aplicadas enquanto a pessoa digita. Só dígitos entram (letras são descartadas). */
const digits = (v: string, max: number) => v.replace(/\D/g, "").slice(0, max);

export function maskCpf(v: string): string {
  return digits(v, 11).replace(/^(\d{3})(\d)/, "$1.$2").replace(/^(\d{3}\.\d{3})(\d)/, "$1.$2").replace(/^(\d{3}\.\d{3}\.\d{3})(\d)/, "$1-$2");
}

export function maskCep(v: string): string {
  return digits(v, 8).replace(/^(\d{5})(\d)/, "$1-$2");
}

/** (11) 3456-7890, (11) 98765-4321 ou, com o código do país, +55 (11) 98765-4321. */
export function maskPhone(v: string): string {
  const d = digits(v, 13);
  if (d.length > 11) return `+${d.slice(0, 2)} ${maskPhone(d.slice(2))}`;
  if (d.length <= 2) return d;
  const rest = d.slice(2);
  const cut = rest.length > 8 ? 5 : 4;
  return `(${d.slice(0, 2)}) ${rest.length > cut ? `${rest.slice(0, cut)}-${rest.slice(cut)}` : rest}`;
}

/** Aplica a máscara no próprio campo sem jogar o cursor para o fim quando se edita no meio. */
export function applyMask(el: HTMLInputElement, mask: (v: string) => string): void {
  const caret = el.selectionStart ?? el.value.length;
  const before = el.value.slice(0, caret).replace(/\D/g, "").length;
  const atEnd = caret >= el.value.length;
  el.value = mask(el.value);
  if (atEnd) return;
  let pos = 0;
  for (let seen = 0; pos < el.value.length && seen < before; pos++) if (/\d/.test(el.value[pos]!)) seen++;
  el.setSelectionRange(pos, pos);
}

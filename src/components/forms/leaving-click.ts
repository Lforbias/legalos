/** O clique neste link tira a pessoa da tela atual? (nova aba, download, âncora e e-mail/telefone não contam) */
export function isLeavingClick(c: { button: number; modified: boolean; href: string; target: string; download: boolean; current: string }): boolean {
  if (c.button !== 0 || c.modified || c.download || (c.target && c.target !== "_self")) return false;
  const to = new URL(c.href, c.current);
  if (to.protocol !== "http:" && to.protocol !== "https:") return false;
  const from = new URL(c.current);
  return to.origin !== from.origin || to.pathname !== from.pathname || to.search !== from.search;
}

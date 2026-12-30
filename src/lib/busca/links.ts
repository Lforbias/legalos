import { UFS } from "@/lib/mni/tribunals";
import { formatCnj, isValidCnj, onlyDigits } from "@/lib/validation/br-documents";
import type { TipoRemocao } from "./types";

/** Número CNJ digitado de qualquer jeito → 20 dígitos com verificador válido, ou null. */
export function digitosCnj(entrada: string): string | null {
  if (!/^[\d.\-\s]{20,30}$/.test(entrada.trim())) return null;
  const d = onlyDigits(entrada);
  return d.length === 20 && isValidCnj(formatCnj(d)) ? d : null;
}

/** OAB válida: UF conhecida e 1 a 7 dígitos (sem zeros à esquerda). */
export function lerOab(uf: string, numero: string): { uf: string; oab: string } | null {
  const u = uf.trim().toUpperCase();
  const n = /^[\d.\s]{1,12}$/.test(numero.trim()) ? onlyDigits(numero).replace(/^0+/, "") : "";
  return UFS.includes(u) && /^\d{1,7}$/.test(n) ? { uf: u, oab: n } : null;
}

export const linkProcesso = (digitos: string) => `/consulta/processo/${digitos}`;
export const linkOab = (uf: string, oab: string) => `/consulta/oab/${uf.toLowerCase()}/${oab}`;
export const linkTema = (slug: string, tribunal?: string | null) => `/consulta/jurisprudencia?${new URLSearchParams({ tema: slug, ...(tribunal ? { tribunal } : {}) })}`;
export const linkRemocao = (tipo?: TipoRemocao, alvo?: string) => (tipo && alvo ? `/consulta/remocao?${new URLSearchParams({ tipo, alvo })}` : "/consulta/remocao");
/** Cadastro na conta pública vindo da busca. */
export const LINK_CADASTRO = "/acesso?origem=busca";

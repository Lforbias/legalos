import { existsSync } from "node:fs";
import path from "node:path";

/** Só no servidor: a foto existe em public/? Sem arquivo, a tela mostra as iniciais. */
export function founderPhotoExists(image: string): boolean {
  return existsSync(path.join(process.cwd(), "public", image));
}

/** Iniciais do primeiro e do último nome. */
export function initials(name: string): string {
  const parts = name.trim().split(/\s+/);
  return (parts[0]![0]! + (parts.length > 1 ? parts.at(-1)![0]! : "")).toUpperCase();
}

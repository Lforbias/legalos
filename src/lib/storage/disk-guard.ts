import { statfs } from "node:fs/promises";
import path from "node:path";
import { logger } from "@/lib/logging/logger";

/**
 * Piso de espaço livre no disco dos arquivos: abaixo dele, capturas automáticas (anexos dos tribunais) param e avisam,
 * para o disco não encher e derrubar o banco e o site. `STORAGE_MIN_FREE_MB` (padrão 4096).
 */
export const DISK_FLOOR_MESSAGE = "Servidor com pouco espaço em disco: a captura de anexos foi pausada. Libere espaço e sincronize de novo.";

const floorBytes = () => {
  const mb = Number(process.env.STORAGE_MIN_FREE_MB || 4096);
  return (Number.isFinite(mb) && mb >= 0 ? mb : 4096) * 1024 ** 2;
};

/** Bytes livres onde fica o STORAGE_DIR (ou na primeira pasta acima que existir). `null` se não der para medir. */
export async function storageFreeBytes(): Promise<number | null> {
  let dir = path.resolve(process.env.STORAGE_DIR ?? path.join(process.cwd(), ".storage"));
  for (;;) {
    const s = await statfs(dir).catch(() => null);
    if (s) return s.bavail * s.bsize;
    if (path.dirname(dir) === dir) return null;
    dir = path.dirname(dir);
  }
}

/** Verdadeiro se dá para gravar `bytes` sem descer do piso. Sem como medir, deixa gravar. */
export async function hasDiskRoom(bytes = 0): Promise<boolean> {
  const free = await storageFreeBytes();
  if (free === null || free - bytes >= floorBytes()) return true;
  logger.error("storage.low_disk", { freeMb: Math.floor(free / 1024 ** 2), floorMb: Math.floor(floorBytes() / 1024 ** 2) });
  return false;
}

import { afterEach, describe, expect, it, vi } from "vitest";
import { hasDiskRoom, storageFreeBytes } from "@/lib/storage/disk-guard";

describe("piso de espaço livre", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("mede o disco mesmo que a pasta dos arquivos ainda não exista", async () => {
    vi.stubEnv("STORAGE_DIR", "/tmp/nao-existe/ainda");
    expect(await storageFreeBytes()).toBeGreaterThan(0);
  });

  it("libera acima do piso e recusa quando a gravação desceria dele", async () => {
    vi.stubEnv("STORAGE_MIN_FREE_MB", "0");
    expect(await hasDiskRoom(1)).toBe(true);
    expect(await hasDiskRoom(Number.MAX_SAFE_INTEGER)).toBe(false);
    vi.stubEnv("STORAGE_MIN_FREE_MB", "999999999");
    expect(await hasDiskRoom()).toBe(false);
  });
});

import { redirect } from "next/navigation";
import { describe, expect, it } from "vitest";
import nextConfig from "../../../next.config";
import { OFFLINE_MESSAGE, safeAction } from "@/lib/safe-action";
import { WHATSAPP_FILE_MAX_BYTES } from "@/modules/whatsapp/limits";

describe("safeAction", () => {
  it("devolve o resultado da ação", async () => {
    expect(await safeAction(async () => ({ ok: true }))).toEqual({ ok: true });
  });
  it("transforma a queda de rede em aviso, sem lançar", async () => {
    const down = () => Promise.reject(new TypeError("Failed to fetch"));
    expect(await safeAction(down)).toEqual({ ok: false, message: OFFLINE_MESSAGE, offline: true });
    expect((await safeAction(down, "outro texto")).message).toBe("outro texto");
  });
  it("deixa o redirect() seguir", async () => {
    await expect(safeAction(async () => redirect("/login"))).rejects.toThrow("NEXT_REDIRECT");
  });
});

describe("limite de envio pelo WhatsApp", () => {
  it("o proxy aceita o maior arquivo prometido, com folga para o multipart", () => {
    const limit = String(nextConfig.experimental?.proxyClientMaxBodySize);
    expect(parseInt(limit, 10) * 1024 * 1024).toBeGreaterThan(WHATSAPP_FILE_MAX_BYTES + 64 * 1024);
  });
});

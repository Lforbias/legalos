import { describe, expect, it } from "vitest";
import { deviceLabel, ipLabel } from "@/lib/devices";

describe("nome do aparelho nas sessões", () => {
  it("traduz o texto do navegador", () => {
    expect(deviceLabel("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/140.0 Safari/537.36")).toBe("Chrome no Mac");
    expect(deviceLabel("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1")).toBe("Safari no iPhone");
    expect(deviceLabel("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36 Edg/140.0")).toBe("Edge no Windows");
    expect(deviceLabel(null)).toBe("Dispositivo desconhecido");
  });
  it("mostra o endereço local como este computador", () => {
    expect(ipLabel("::1")).toBe("este computador");
    expect(ipLabel("203.0.113.7")).toBe("IP 203.0.113.7");
  });
});

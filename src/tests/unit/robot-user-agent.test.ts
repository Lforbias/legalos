import { describe, expect, it } from "vitest";
import { browserUserAgent } from "@/lib/robots/user-agent";

describe("User-Agent do robô", () => {
  it("se apresenta como Chrome comum, com a versão principal do Chromium", () => {
    const ua = browserUserAgent("141.0.7390.37");
    expect(ua).toBe("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36");
    expect(ua).not.toMatch(/Headless/i);
  });

  it("versão estranha não vaza para o cabeçalho", () => {
    expect(browserUserAgent("HeadlessChrome/1")).toContain("Chrome/140.0.0.0");
  });
});

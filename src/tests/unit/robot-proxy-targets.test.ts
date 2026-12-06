import { describe, expect, it } from "vitest";
import { proxyAppliesTo, proxyBypass } from "@/lib/robots/proxy";

describe("proxy só nos tribunais que exigem", () => {
  it("sem lista, vale para todos", () => {
    expect(proxyAppliesTo("trt15-1g", undefined)).toBe(true);
    expect(proxyAppliesTo("trt15-1g", " ")).toBe(true);
  });
  it("com lista, só os listados (sem diferenciar maiúsculas e espaços)", () => {
    expect(proxyAppliesTo("trt2-1g", "trt2-1g, TRT15-1G")).toBe(true);
    expect(proxyAppliesTo("trt15-1g", "trt2-1g, TRT15-1G")).toBe(true);
    expect(proxyAppliesTo("trt3-1g", "trt2-1g,trt15-1g")).toBe(false);
    expect(proxyAppliesTo(undefined, "trt2-1g")).toBe(false);
  });
});

describe("o que não passa pelo proxy", () => {
  it("por padrão, o SSO nacional do PJe vai direto pelo servidor", () => {
    expect(proxyBypass(undefined)).toBe("sso.cloud.pje.jus.br");
    expect(proxyBypass("")).toBe("sso.cloud.pje.jus.br");
  });
  it("'none' manda tudo pelo proxy; outra lista substitui o padrão", () => {
    expect(proxyBypass("none")).toBeUndefined();
    expect(proxyBypass(" a.jus.br , b.jus.br ")).toBe("a.jus.br,b.jus.br");
  });
});

describe("slowStepTimeoutMs", () => {
  it("padrão de 20 min por etapa, configurável e com teto de 2 h", async () => {
    const { slowStepTimeoutMs } = await import("@/lib/robots/proxy");
    expect(slowStepTimeoutMs(undefined)).toBe(20 * 60_000);
    expect(slowStepTimeoutMs("45")).toBe(45 * 60_000);
    expect(slowStepTimeoutMs("0")).toBe(20 * 60_000);
    expect(slowStepTimeoutMs("lixo")).toBe(20 * 60_000);
    expect(slowStepTimeoutMs("999")).toBe(120 * 60_000);
  });
});

describe("cache de arquivos fixos pelo proxy", () => {
  it("ignora o jsessionid, só guarda script/estilo por GET e não repassa cabeçalhos de compressão", async () => {
    const { staticCacheKey, isCacheable, cacheableHeaders } = await import("@/lib/robots/static-cache");
    expect(staticCacheKey("https://pje.trt2.jus.br/primeirograu/js/jquery.min.js;jsessionid=ABC123")).toBe("https://pje.trt2.jus.br/primeirograu/js/jquery.min.js");
    expect(staticCacheKey("https://x/a.css;jsessionid=Z?v=2")).toBe("https://x/a.css?v=2");
    expect(isCacheable("GET", "script")).toBe(true);
    expect(isCacheable("GET", "stylesheet")).toBe(true);
    expect(isCacheable("GET", "document")).toBe(false);
    expect(isCacheable("GET", "xhr")).toBe(false);
    expect(isCacheable("POST", "script")).toBe(false);
    expect(cacheableHeaders({ "Content-Type": "text/css", "content-encoding": "gzip", "Content-Length": "10", "set-cookie": "a=b" })).toEqual({ "Content-Type": "text/css" });
  });
});

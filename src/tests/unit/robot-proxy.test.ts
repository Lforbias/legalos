import { describe, expect, it } from "vitest";
import { parseProxyUrl } from "@/lib/robots/proxy";

describe("proxy de saída do robô do PJe", () => {
  it("vazio desliga o proxy", () => {
    expect(parseProxyUrl(undefined)).toBeNull();
    expect(parseProxyUrl("  ")).toBeNull();
  });

  it("separa servidor, usuário e senha (decodificados) e mascara o host", () => {
    const p = parseProxyUrl("http://cliente-br%40zona:s%3Fenha@gate.proxy-exemplo.com:7777");
    expect(p).toEqual({ server: "http://gate.proxy-exemplo.com:7777", username: "cliente-br@zona", password: "s?enha", hostHint: "gat•••com" });
    expect(p!.hostHint).not.toContain("proxy-exemplo");
  });

  it("aceita sem autenticação e recusa formatos que o Chromium não usa", () => {
    expect(parseProxyUrl("http://10.0.0.5:3128")).toMatchObject({ server: "http://10.0.0.5:3128" });
    expect(() => parseProxyUrl("gate.proxy.com:7777")).toThrow(/protocolo|inválido/);
    expect(() => parseProxyUrl("ftp://h:1")).toThrow(/protocolo/);
    expect(() => parseProxyUrl("http://host-sem-porta.com")).toThrow(/porta/);
    expect(() => parseProxyUrl("socks5://u:p@h.com:1080")).toThrow(/SOCKS5/);
  });
});

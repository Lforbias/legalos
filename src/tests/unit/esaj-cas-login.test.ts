import { createHash, verify, X509Certificate } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createEsajSigner, ESAJ_LOGIN_URL, ESAJ_SERVICE, esajCertificateLogin, esajSessionClient, parseEsajLoginPage } from "@/lib/robots/esaj/cas-login";
import { makeTestPfx } from "../fixtures/make-pfx";

const loginPage = (o: { hash: string; twoFactor?: boolean; error?: string }) => `<html><script>
  $.saj.cas.hashDesafio = '${o.hash}';
  $.saj.cas.DuploFatorHabilitado = ${o.twoFactor ? "true" : "false"} || false;
</script>
${o.error ? `<p class="errorMsg" role="alert">O certificado <b>FULANO</b> ${o.error}</p>` : ""}
<form id="formCertificado" action="/sajcas/login;jsessionid=ABC.sajcas?service=https%3A%2F%2Fesaj.tjsp.jus.br%2Fesaj%2Fj_spring_cas_security_check" method="post">
  <input id="usernameForm" name="username" type="text" value=""/>
  <input id="passwordForm" name="password" type="password" value=""/>
  <input type="hidden" name="lt" value=""/>
  <input type="hidden" id="flowExecutionKey" name="execution" value="exec-123"/>
  <input type="hidden" name="_eventId" value="submit"/>
  <input type="hidden" id="token" name="token" />
  <input type="submit" name="pbEntrar" value="Entrar">
  <input id="certificadoSelecionado" type="hidden" name="certificadoSelecionado"/>
  <input type="checkbox" name="magistrado" value="true"/>
  <input type="hidden" name="signature" id="signature"/>
</form></html>`;

describe("e-SAJ: login com certificado A1", () => {
  const pfx = makeTestPfx({ password: "senha-teste", cn: "ADVOGADA TESTE:12345678909" });
  const signer = createEsajSigner(pfx, "senha-teste");

  it("assina o desafio como o Web PKI (RSA PKCS#1 v1.5 sobre o resumo SHA-256)", () => {
    const message = Buffer.from("desafio do tribunal");
    const digest = createHash("sha256").update(message).digest("base64");
    const sig = Buffer.from(signer.signDigest(digest), "base64");
    const cert = new X509Certificate(Buffer.from(signer.certificateB64, "base64"));
    expect(verify("sha256", message, cert.publicKey, sig)).toBe(true);
    expect(() => signer.signDigest(Buffer.from("curto").toString("base64"))).toThrow();
  });

  it("lê o formulário de certificado e o desafio", () => {
    const f = parseEsajLoginPage(loginPage({ hash: "KTlCKTCzpIeeMNKzXeF7Rb5EtMt71k89ah9FliUWesM=" }), ESAJ_LOGIN_URL)!;
    expect(f.hashDesafio).toBe("KTlCKTCzpIeeMNKzXeF7Rb5EtMt71k89ah9FliUWesM=");
    expect(f.action).toBe("https://esaj.tjsp.jus.br/sajcas/login;jsessionid=ABC.sajcas?service=https%3A%2F%2Fesaj.tjsp.jus.br%2Fesaj%2Fj_spring_cas_security_check");
    expect(f.fields).toMatchObject({ execution: "exec-123", _eventId: "submit", lt: "", token: "" });
    expect(f.fields).not.toHaveProperty("magistrado");
    expect(f.fields).not.toHaveProperty("pbEntrar");
    expect(f.twoFactor).toBe(false);
    expect(parseEsajLoginPage("<html>outra coisa</html>", ESAJ_LOGIN_URL)).toBeNull();
  });

  /** CAS falso: confere o envio e responde conforme o cenário. */
  function fakeCas(scenario: "ok" | "rejected" | "twoFactor") {
    const hash = createHash("sha256").update("x").digest("base64");
    const seen: { url: string; method: string; body?: URLSearchParams; cookie?: string }[] = [];
    const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      const body = typeof init?.body === "string" ? new URLSearchParams(init.body) : undefined;
      seen.push({ url, method: init?.method ?? "GET", body, cookie: headers.get("cookie") ?? undefined });
      const html = (s: string, extra: Record<string, string> = {}) => new Response(s, { status: 200, headers: { "content-type": "text/html", ...extra } });
      if (url === ESAJ_LOGIN_URL) return html(loginPage({ hash }), { "set-cookie": "JSESSIONID=ABC; Path=/sajcas" });
      if (url.includes("/sajcas/login;jsessionid=") && init?.method === "POST") {
        if (scenario === "twoFactor") return html(loginPage({ hash, twoFactor: true }));
        if (scenario === "rejected") return html(loginPage({ hash, error: "não é confiável (padrão ICP-Brasil)." }));
        return new Response("", { status: 302, headers: { location: `${ESAJ_SERVICE}?ticket=ST-1-abc`, "set-cookie": "CASTGC=TGT-1; Path=/sajcas" } });
      }
      if (url.startsWith(ESAJ_SERVICE)) return new Response("", { status: 302, headers: { location: "/esaj/portal.do?servico=740000", "set-cookie": "JSESSIONID=PORTAL; Path=/esaj" } });
      if (url.includes("/esaj/portal.do")) return html(`<a href="/sajcas/logout">Sair</a>`);
      return new Response("", { status: 404 });
    }) as typeof fetch;
    return { fetchImpl, seen, hash };
  }

  it("entra com o certificado e abre o portal", async () => {
    const cas = fakeCas("ok");
    const r = await esajCertificateLogin(esajSessionClient({ fetchImpl: cas.fetchImpl }), signer);
    expect(r).toEqual({ ok: true, landing: "https://esaj.tjsp.jus.br/esaj/portal.do?servico=740000" });
    const post = cas.seen.find((s) => s.method === "POST")!;
    expect(post.body!.get("execution")).toBe("exec-123");
    expect(post.body!.get("certificadoSelecionado")).toBe(signer.certificateB64);
    expect(post.body!.get("username")).toBe("");
    expect(post.body!.get("password")).toBe("");
    expect(post.cookie).toMatch(/loginCertificado=true/);
    const sig = Buffer.from(post.body!.get("signature")!, "base64");
    const cert = new X509Certificate(Buffer.from(signer.certificateB64, "base64"));
    expect(verify("sha256", Buffer.from("x"), cert.publicKey, sig)).toBe(true);
    // nada fora do e-SAJ, nada de intimação
    for (const s of cas.seen) {
      expect(s.url.startsWith("https://esaj.tjsp.jus.br/")).toBe(true);
      expect(s.url).not.toMatch(/intimac|receber|Hash/i);
    }
  });

  it("para e avisa quando o tribunal pede o código por e-mail ou recusa o certificado", async () => {
    expect(await esajCertificateLogin(esajSessionClient({ fetchImpl: fakeCas("twoFactor").fetchImpl }), signer)).toMatchObject({ ok: false, code: "TWO_FACTOR" });
    expect(await esajCertificateLogin(esajSessionClient({ fetchImpl: fakeCas("rejected").fetchImpl }), signer)).toMatchObject({ ok: false, code: "REJECTED", message: expect.stringMatching(/O certificado FULANO não é confiável/) });
  });
});

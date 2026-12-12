import forge from "node-forge";
import { describe, expect, it, vi } from "vitest";
import { createA1Signer, issuerPath, parseChallenge, PJE_SSO_CALLBACK, PJEOFFICE_VERSION, submitCertificateLogin } from "@/lib/robots/pje/pjeoffice";

function makeCert(subject: string, keys: forge.pki.rsa.KeyPair, issuer?: { cert: forge.pki.Certificate; key: forge.pki.rsa.PrivateKey }) {
  const cert = forge.pki.createCertificate();
  cert.publicKey = keys.publicKey;
  cert.serialNumber = String(Math.floor(Math.random() * 1e9));
  cert.validity.notBefore = new Date(Date.now() - 86_400_000);
  cert.validity.notAfter = new Date(Date.now() + 86_400_000 * 365);
  cert.setSubject([{ name: "commonName", value: subject }]);
  cert.setIssuer(issuer ? issuer.cert.subject.attributes : [{ name: "commonName", value: subject }]);
  cert.sign(issuer ? issuer.key : keys.privateKey, forge.md.sha256.create());
  return cert;
}

// Raiz → AC intermediária → titular, gravados no .p12 fora de ordem (como alguns exportadores fazem).
const rootKeys = forge.pki.rsa.generateKeyPair(1024);
const root = makeCert("AC Raiz Teste", rootKeys);
const midKeys = forge.pki.rsa.generateKeyPair(1024);
const mid = makeCert("AC Intermediaria Teste", midKeys, { cert: root, key: rootKeys.privateKey });
const leafKeys = forge.pki.rsa.generateKeyPair(1024);
const leaf = makeCert("ADVOGADA TESTE:12345678909", leafKeys, { cert: mid, key: midKeys.privateKey });
const pfx = Buffer.from(forge.asn1.toDer(forge.pkcs12.toPkcs12Asn1(leafKeys.privateKey, [root, leaf, mid], "senha", { algorithm: "3des" })).getBytes(), "binary");

describe("PJeOffice com A1 do cofre", () => {
  it("assina o desafio com MD5withRSA verificável pela chave pública do titular", () => {
    const signer = createA1Signer(pfx, "senha");
    const message = "0.047170460113182155";
    const sig = forge.util.decode64(signer.sign(message));
    const md = forge.md.md5.create();
    md.update(message, "utf8");
    expect(leafKeys.publicKey.verify(md.digest().bytes(), sig)).toBe(true);
  });

  it("monta a cadeia em PkiPath com o titular primeiro e os emissores em ordem", () => {
    const signer = createA1Signer(pfx, "senha");
    const seq = forge.asn1.fromDer(forge.util.decode64(signer.certChain()));
    const certs = (seq.value as forge.asn1.Asn1[]).map((a) => forge.pki.certificateFromAsn1(a));
    expect(certs.map((c) => c.subject.getField("CN").value)).toEqual(["ADVOGADA TESTE:12345678909", "AC Intermediaria Teste", "AC Raiz Teste"]);
    expect(issuerPath(leaf, [root, mid, leaf]).length).toBe(3);
  });

  it("senha errada não abre o certificado", () => {
    expect(() => createA1Signer(pfx, "errada")).toThrow();
  });

  it("lê o desafio do botão do SSO e recusa formatos diferentes", () => {
    expect(parseChallenge("autenticar('Y8fH+/==', '0.0471');")).toEqual({ securityCode: "Y8fH+/==", message: "0.0471" });
    expect(parseChallenge("alert('x')")).toBeNull();
    expect(parseChallenge("autenticar('a')")).toBeNull();
  });

  function fakePage(opts: { url?: string; onclick?: string | null; status?: number; hasField?: boolean }) {
    const post = vi.fn(async () => ({ status: () => opts.status ?? 204 }));
    const evaluate = vi.fn(async () => opts.hasField ?? true);
    const page = {
      url: () => opts.url ?? "https://sso.cloud.pje.jus.br/auth/realms/pje/protocol/openid-connect/auth?client_id=pje-trt12-1g",
      locator: () => ({ first: () => ({ getAttribute: async () => opts.onclick === undefined ? "autenticar('codigo', '0.123')" : opts.onclick }) }),
      context: () => ({ request: { post } }),
      evaluate,
    };
    return { page: page as never, post, evaluate };
  }

  it("envia assinatura, mensagem, token e cadeia ao endereço fixo do SSO e preenche o formulário", async () => {
    const signer = createA1Signer(pfx, "senha");
    const { page, post, evaluate } = fakePage({});
    expect(await submitCertificateLogin(page, signer)).toEqual({ ok: true });
    const [url, init] = post.mock.calls[0] as unknown as [string, { data: Record<string, string>; headers: Record<string, string> }];
    expect(url).toBe(PJE_SSO_CALLBACK);
    expect(init.headers.versao).toBe(PJEOFFICE_VERSION);
    expect(init.data.mensagem).toBe("0.123");
    expect(init.data.assinatura).toBe(signer.sign("0.123"));
    expect(init.data.certChain).toBe(signer.certChain());
    expect(init.data.uuid).toMatch(/^[0-9a-f-]{36}$/);
    expect((evaluate.mock.calls[0] as unknown[])[1]).toBe(init.data.uuid);
  });

  it("não assina fora do SSO oficial nem sem desafio; recusa do SSO vira erro de certificado", async () => {
    const signer = createA1Signer(pfx, "senha");
    const outside = fakePage({ url: "https://sso.falso.com.br/auth" });
    expect(await submitCertificateLogin(outside.page, signer)).toMatchObject({ ok: false, reason: "NO_CHALLENGE" });
    expect(outside.post).not.toHaveBeenCalled();
    const noChallenge = fakePage({ onclick: null });
    expect(await submitCertificateLogin(noChallenge.page, signer)).toMatchObject({ ok: false, reason: "NO_CHALLENGE" });
    const refused = fakePage({ status: 403 });
    expect(await submitCertificateLogin(refused.page, signer)).toMatchObject({ ok: false, reason: "CALLBACK_REFUSED" });
    expect(refused.evaluate).not.toHaveBeenCalled();
    const down = fakePage({ status: 502 });
    expect(await submitCertificateLogin(down.page, signer)).toMatchObject({ ok: false, reason: "CALLBACK_FAILED" });
  });
});

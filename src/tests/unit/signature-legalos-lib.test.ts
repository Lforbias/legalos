import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import {
  CONSENT_TEXT, codeMatches, consentTextHash, eventHash, hashCode, hashToken, isValidCpf, maskCpf, maskEmail, maskPhone, newCode, newSalt, newToken, TOKEN_RE, typedNameMatches, verifyChain,
} from "@/lib/signatures/legalos";
import { inspectPdf, sealPdf, type CertData } from "@/lib/signatures/seal";

async function blankPdf(pages = 2): Promise<Buffer> {
  const d = await PDFDocument.create();
  for (let i = 0; i < pages; i++) d.addPage([400, 400]).drawText(`Página ${i + 1}`);
  return Buffer.from(await d.save());
}

describe("assinatura LegalOS — token e código", () => {
  it("token: 43 caracteres base64url, único, hash determinístico e diferente do token", () => {
    const a = newToken();
    const b = newToken();
    expect(a).toMatch(TOKEN_RE);
    expect(a).not.toBe(b);
    expect(hashToken(a)).toBe(hashToken(a));
    expect(hashToken(a)).toHaveLength(64);
    expect(hashToken(a)).not.toContain(a);
  });
  it("código: 6 dígitos, com zeros à esquerda preservados; confere só o código certo (sal próprio)", () => {
    for (let i = 0; i < 200; i++) expect(newCode()).toMatch(/^\d{6}$/);
    const salt = newSalt();
    const h = hashCode("012345", salt);
    expect(codeMatches("012345", salt, h)).toBe(true);
    expect(codeMatches("012346", salt, h)).toBe(false);
    expect(codeMatches("12345", salt, h)).toBe(false);
    expect(codeMatches("abcdef", salt, h)).toBe(false);
    expect(codeMatches("012345", newSalt(), h)).toBe(false);
    expect(codeMatches("012345", salt, "")).toBe(false);
  });
});

describe("assinatura LegalOS — nome, CPF e máscaras", () => {
  it("nome digitado: ignora caixa e acento; aceita primeiro+último; recusa outro nome", () => {
    expect(typedNameMatches("maria da silva", "Maria da Silva")).toBe(true);
    expect(typedNameMatches("JOSÉ  AUGUSTO", "Jose Augusto")).toBe(true);
    expect(typedNameMatches("Maria Silva", "Maria Aparecida da Silva")).toBe(true);
    expect(typedNameMatches("Maria", "Maria da Silva")).toBe(false);
    expect(typedNameMatches("João da Silva", "Maria da Silva")).toBe(false);
    expect(typedNameMatches("", "Maria")).toBe(false);
  });
  it("CPF: dígitos verificadores; máscara não mostra o número inteiro", () => {
    expect(isValidCpf("529.982.247-25")).toBe(true);
    expect(isValidCpf("529.982.247-24")).toBe(false);
    expect(isValidCpf("111.111.111-11")).toBe(false);
    expect(maskCpf("52998224725")).toBe("***.982.***-**");
    expect(maskEmail("maria@example.com")).toMatch(/^m\*+@example\.com$/);
    expect(maskPhone("(11) 98765-4321")).toBe("(**) *****-4321");
    expect(maskPhone("123")).toBeNull();
  });
  it("texto de ciência tem hash estável", () => {
    expect(consentTextHash()).toHaveLength(64);
    expect(CONSENT_TEXT).toContain("14.063");
  });
});

describe("assinatura LegalOS — trilha encadeada", () => {
  const mk = () => {
    const base = { requestId: "r1", signerId: null as string | null, ip: "1.2.3.4" };
    const e1 = { ...base, type: "CREATED", at: new Date("2027-01-01T00:00:00Z"), data: { a: 1, b: [2, 3] }, prevHash: null as string | null, hash: "" };
    e1.hash = eventHash(null, e1);
    const e2 = { ...base, type: "SENT", at: new Date("2027-01-01T00:00:01Z"), data: null, prevHash: e1.hash, hash: "" };
    e2.hash = eventHash(e1.hash, e2);
    const e3 = { ...base, type: "SIGNED", at: new Date("2027-01-01T00:00:02Z"), data: { z: 1 }, prevHash: e2.hash, hash: "" };
    e3.hash = eventHash(e2.hash, e3);
    return [e1, e2, e3];
  };
  it("cadeia íntegra confere; alterar, remover ou reordenar quebra", () => {
    const [e1, e2, e3] = mk();
    expect(verifyChain([e1!, e2!, e3!])).toBe(true);
    expect(verifyChain([e1!, { ...e2!, ip: "9.9.9.9" }, e3!])).toBe(false);
    expect(verifyChain([e1!, e3!])).toBe(false);
    expect(verifyChain([e2!, e1!, e3!])).toBe(false);
    expect(verifyChain([{ ...e1!, data: { a: 2, b: [2, 3] } }, e2!, e3!])).toBe(false);
  });
  it("a ordem das chaves do JSON não altera o hash", () => {
    const at = new Date("2027-01-01T00:00:00Z");
    expect(eventHash(null, { requestId: "r", signerId: null, type: "X", at, ip: null, data: { a: 1, b: 2 } })).toBe(eventHash(null, { requestId: "r", signerId: null, type: "X", at, ip: null, data: { b: 2, a: 1 } }));
  });
});

describe("assinatura LegalOS — PDF selado", () => {
  const cert = (n = 1, name = "Maria da Silva"): CertData => ({
    requestId: "11111111-2222-4333-8444-555555555555", title: "Procuração ad judicia — Maria", orgName: "Escritório Ação & Cia", verifyUrl: "https://app.exemplo.test/verificar/11111111-2222-4333-8444-555555555555",
    originalSha256: "a".repeat(64), createdAt: new Date("2027-01-01T10:00:00Z"), completedAt: new Date("2027-01-02T12:30:00Z"), consentTextHash: "b".repeat(64),
    signers: Array.from({ length: n }, (_, i) => ({ position: i + 1, name: `${name} ${i + 1}`, cpfMasked: "***.982.***-**", channelLabel: "e-mail m***@example.com", signedAt: new Date("2027-01-02T12:30:00Z"), ip: "203.0.113.7", userAgent: "Mozilla/5.0 (X11; Linux) ".repeat(8), typedName: name, codeHashShort: "c".repeat(24) })),
  });
  it("anexa o certificado depois das páginas originais e preserva o original", async () => {
    const original = await blankPdf(3);
    const sealed = await sealPdf(original, cert(2));
    const doc = await PDFDocument.load(sealed);
    expect(doc.getPageCount()).toBeGreaterThanOrEqual(4);
    expect(sealed.subarray(0, 5).toString("latin1")).toBe("%PDF-");
    expect((await inspectPdf(sealed)).pages).toBe(doc.getPageCount());
  });
  it("é determinístico para as mesmas entradas", async () => {
    const original = await blankPdf(1);
    const a = await sealPdf(original, cert(1));
    const b = await sealPdf(original, cert(1));
    expect(a.equals(b)).toBe(true);
  });
  it("aguenta nomes fora do alfabeto Latin-1 e muitos signatários (paginação do certificado)", async () => {
    const original = await blankPdf(1);
    const sealed = await sealPdf(original, cert(10, "Łukasz 山田 Ωmega"));
    expect((await PDFDocument.load(sealed)).getPageCount()).toBeGreaterThanOrEqual(3);
  });
  it("inspectPdf recusa lixo e PDF sem páginas úteis", async () => {
    await expect(inspectPdf(Buffer.from("%PDF-1.4\nnada aqui"))).rejects.toThrow("PDF_INVALID");
    await expect(inspectPdf(Buffer.from("não é pdf"))).rejects.toThrow("PDF_INVALID");
  });
});

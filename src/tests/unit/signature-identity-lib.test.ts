import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import {
  MAX_IMAGE_BYTES, evaluateOcr, extractCpfs, identityNotice, identityNoticeHash, identityRetentionDays, imageProblem, nameEvidence, retainUntilFor, sniffImage,
} from "@/lib/signatures/identity";
import { sealPdf, type CertData } from "@/lib/signatures/seal";
import { jpegImage, pngImage } from "../fixtures/images";

describe("identidade — tipo e tamanho da imagem", () => {
  it("lê o tipo real e as dimensões de PNG e JPEG, sem confiar em nome ou Content-Type", () => {
    expect(sniffImage(pngImage(700, 500))).toEqual({ mime: "image/png", ext: "png", width: 700, height: 500 });
    expect(sniffImage(jpegImage(900, 640))).toEqual({ mime: "image/jpeg", ext: "jpg", width: 900, height: 640 });
  });
  it("recusa HTML, PDF, GIF, SVG, texto e arquivo cortado, mesmo que o nome diga .jpg", () => {
    for (const bytes of [Buffer.from("<html><script>alert(1)</script>"), Buffer.from("%PDF-1.7 ..."), Buffer.from("GIF89a\x01\x00\x01\x00"), Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>"), Buffer.from("texto"), Buffer.alloc(0), Buffer.from([0xff, 0xd8, 0xff]), pngImage().subarray(0, 12)]) {
      expect(sniffImage(bytes)).toBeNull();
    }
  });
  it("aplica limites de tamanho de arquivo e de dimensões", () => {
    expect(imageProblem(pngImage(), "Frente").image).toBeTruthy();
    expect(imageProblem(Buffer.alloc(0), "Frente").message).toMatch(/vazio/);
    expect(imageProblem(Buffer.concat([pngImage(), Buffer.alloc(MAX_IMAGE_BYTES)]), "Frente").message).toMatch(/até 3 MB/);
    expect(imageProblem(Buffer.from("GIF89a"), "Selfie").message).toMatch(/JPEG ou PNG/);
    expect(imageProblem(pngImage(300, 300), "Selfie").message).toMatch(/pequena/);
    expect(imageProblem(jpegImage(12000, 600), "Selfie").message).toMatch(/grandes demais/);
    expect(imageProblem(jpegImage(8000, 6000), "Selfie").message).toMatch(/grandes demais/); // 48 MP
  });
});

describe("identidade — CPF e nome lidos por OCR", () => {
  it("acha CPF com ou sem pontuação e ignora o que não tem dígito verificador válido ou faz parte de número maior", () => {
    expect(extractCpfs("CPF 529.982.247-25 DATA 01/02/1990")).toEqual(["52998224725"]);
    expect(extractCpfs("CPF: 52998224725")).toEqual(["52998224725"]);
    expect(extractCpfs("529 982 247 25")).toEqual(["52998224725"]);
    expect(extractCpfs("CPF 529.982.247-26")).toEqual([]); // dígito errado
    expect(extractCpfs("111.111.111-11")).toEqual([]);
    expect(extractCpfs("registro 1529982247259999")).toEqual([]); // dentro de número maior
  });
  it("nome: ignora caixa, acento e partículas; tolera 1 letra trocada pelo OCR; exige primeiro e último nome", () => {
    expect(nameEvidence("NOME\nMARIA DA SILVA\nFILIAÇÃO JOSÉ", "Maria da Silva")).toMatchObject({ score: 100, match: true });
    expect(nameEvidence("MARIA OLIVEIRA SANTOS", "Maria de Oliveira Santos").match).toBe(true);
    expect(nameEvidence("MARIA DA SILVA", "María da Sílva").match).toBe(true);
    expect(nameEvidence("MAR1A DA SILVA", "Maria da Silva").match).toBe(true); // 1 letra errada em palavra com 5+ letras
    expect(nameEvidence("MARIA DA SILVA", "Maria Souza").match).toBe(false); // sobrenome diferente
    expect(nameEvidence("JOAO PEREIRA", "Maria da Silva")).toMatchObject({ match: false, score: 0 });
    expect(nameEvidence("", "Maria da Silva")).toEqual({ score: 0, match: false });
    expect(nameEvidence("SILVA", "Maria da Silva").match).toBe(false); // só o sobrenome não basta
  });
  it("MATCH exige CPF e nome; qualquer dúvida é REVIEW; OCR ausente é UNAVAILABLE; nunca aprova sozinho", () => {
    const signer = { name: "Maria da Silva", cpf: "52998224725" };
    const ok = "REPÚBLICA FEDERATIVA DO BRASIL\nNOME MARIA DA SILVA\nCPF 529.982.247-25";
    expect(evaluateOcr({ status: "EXTRACTED", text: ok }, signer)).toEqual({ ocrStatus: "MATCH", cpfRead: true, cpfMatch: true, nameScore: 100, nameMatch: true });
    expect(evaluateOcr({ status: "EXTRACTED", text: "NOME MARIA DA SILVA CPF 111.444.777-35" }, signer)).toMatchObject({ ocrStatus: "REVIEW", cpfRead: true, cpfMatch: false, nameMatch: true });
    expect(evaluateOcr({ status: "EXTRACTED", text: "NOME JOSE LIMA CPF 529.982.247-25" }, signer)).toMatchObject({ ocrStatus: "REVIEW", cpfMatch: true, nameMatch: false });
    expect(evaluateOcr({ status: "EXTRACTED", text: ok }, { name: "Maria da Silva", cpf: null }).ocrStatus).toBe("REVIEW"); // sem CPF cadastrado
    expect(evaluateOcr({ status: "EXTRACTED", text: "borrão ilegível" }, signer)).toMatchObject({ ocrStatus: "REVIEW", cpfRead: false });
    expect(evaluateOcr({ status: "UNAVAILABLE", text: "" }, signer).ocrStatus).toBe("UNAVAILABLE");
    expect(evaluateOcr(null, signer).ocrStatus).toBe("UNAVAILABLE");
  });
});

describe("identidade — retenção e aviso (LGPD)", () => {
  it("prazo de retenção: padrão 365 dias, limitado entre 30 e 1825", () => {
    expect(identityRetentionDays(undefined)).toBe(365);
    expect(identityRetentionDays("abc")).toBe(365);
    expect(identityRetentionDays("5")).toBe(30);
    expect(identityRetentionDays("99999")).toBe(1825);
    expect(identityRetentionDays("180")).toBe(180);
  });
  it("prazo por situação: aprovada = retenção; reprovada = 30 dias; sem revisão = 90 dias", () => {
    const t = new Date("2027-03-01T00:00:00Z");
    expect(retainUntilFor("APPROVED", t, 365).toISOString()).toBe("2028-02-29T00:00:00.000Z");
    expect(retainUntilFor("REJECTED", t, 365).toISOString()).toBe("2027-03-31T00:00:00.000Z");
    expect(retainUntilFor("PENDING", t, 365).toISOString()).toBe("2027-05-30T00:00:00.000Z");
  });
  it("o aviso diz base legal, OCR local, selfie analisada no aparelho sem terceiros, prazo e direito à exclusão; o hash muda com o texto", () => {
    const n = identityNotice("Escritório Teste", 180);
    expect(n).toMatch(/art\. 7º, V e VI/);
    expect(n).toMatch(/OCR/);
    expect(n).toMatch(/sem enviar imagem a serviços de terceiros/);
    expect(n).toMatch(/só um indício/);
    expect(n).toMatch(/180 dias/);
    expect(n).toMatch(/exclusão/);
    expect(identityNoticeHash("Escritório Teste", 180)).toBe(identityNoticeHash("Escritório Teste", 180));
    expect(identityNoticeHash("Escritório Teste", 180)).not.toBe(identityNoticeHash("Escritório Teste", 365));
    expect(identityNoticeHash("Escritório Teste", 180)).not.toBe(identityNoticeHash("Outro", 180));
  });
});

describe("identidade — certificado do PDF selado", () => {
  it("inclui resultado do OCR, quem aprovou e o SHA-256 de cada imagem", async () => {
    const d = await PDFDocument.create();
    d.addPage([400, 400]).drawText("Documento");
    const original = Buffer.from(await d.save());
    const base: CertData = {
      requestId: "11111111-1111-4111-8111-111111111111", title: "Procuração", orgName: "Escritório", verifyUrl: "http://localhost:3000/verificar/x", originalSha256: "a".repeat(64),
      createdAt: new Date("2027-03-01T10:00:00Z"), completedAt: new Date("2027-03-01T11:00:00Z"), consentTextHash: "b".repeat(64),
      signers: [{ position: 1, name: "Maria da Silva", cpfMasked: "***.982.***-**", channelLabel: "e-mail m***@x.com", signedAt: new Date("2027-03-01T10:30:00Z"), ip: "10.0.0.1", userAgent: "ua", typedName: "Maria da Silva", codeHashShort: "c".repeat(24) }],
    };
    const without = await sealPdf(original, base);
    const withId = await sealPdf(original, { ...base, signers: [{ ...base.signers[0]!, identity: { ocrLabel: "Conferido pelo OCR", approvedAt: new Date("2027-03-01T10:45:00Z"), reviewerName: "Dra. Ana", files: [{ label: "Frente do documento", sha256: "d".repeat(64) }, { label: "Selfie", sha256: "e".repeat(64) }] } }] });
    expect(withId.length).toBeGreaterThan(without.length);
    expect((await PDFDocument.load(withId)).getPageCount()).toBeGreaterThan(1);
  });
});

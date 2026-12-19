import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { isAllowedSignedPdfUrl, brPhone, buildEnvelopeBody, isAssinaAiKey, keyHint, outcomeFromEnvelope, verifyWebhookSignature } from "@/lib/signatures/assinaai";

describe("Assina AI — funções puras", () => {
  it("valida o formato da chave e esconde o miolo", () => {
    expect(isAssinaAiKey("sk_live_abcdefgh1234")).toBe(true);
    expect(isAssinaAiKey("sk_test_abcdefgh1234")).toBe(false);
    expect(isAssinaAiKey("sk_live_curta")).toBe(false);
    expect(keyHint("sk_live_abcdefgh1234")).toBe("sk_live_…1234");
  });

  it("webhook: HMAC-SHA256 em Base64 do corpo cru", () => {
    const body = Buffer.from('{"eventType":"DOCUMENT_COMPLETED","envelopeId":"abc"}');
    const sig = createHmac("sha256", "segredo").update(body).digest("base64");
    expect(verifyWebhookSignature(body, sig, "segredo")).toBe(true);
    expect(verifyWebhookSignature(body, sig, "outro")).toBe(false);
    expect(verifyWebhookSignature(Buffer.from('{"eventType":"X"}'), sig, "segredo")).toBe(false); // corpo alterado
    expect(verifyWebhookSignature(body, null, "segredo")).toBe(false);
    expect(verifyWebhookSignature(body, "", "segredo")).toBe(false);
    expect(verifyWebhookSignature(body, sig.slice(0, -2), "segredo")).toBe(false);
  });

  it("status do envelope → resultado no LegalOS", () => {
    expect(outcomeFromEnvelope("COMPLETED")).toBe("SIGNED");
    expect(outcomeFromEnvelope("DELETED")).toBe("CANCELED");
    expect(outcomeFromEnvelope("SENT_FOR_SIGNATURE", ["PENDING"])).toBeNull();
    expect(outcomeFromEnvelope("PARTIALLY_SIGNED", ["SIGNED", "PENDING"])).toBeNull();
    expect(outcomeFromEnvelope("SENT_FOR_SIGNATURE", ["DELETED"])).toBe("CANCELED");
    expect(outcomeFromEnvelope(undefined)).toBeNull();
  });

  it("celular: só dígitos, com DDD, sem o 55", () => {
    expect(brPhone("+55 (11) 98765-4321")).toBe("11987654321");
    expect(brPhone("11987654321")).toBe("11987654321");
  });

  it("corpo do envelope: e-mail e WhatsApp", () => {
    const pdf = Buffer.from("%PDF-1.4 teste");
    const mail = buildEnvelopeBody({ fileName: "proc", pdf, documentName: "Procuração", signerName: "Maria", channel: "EMAIL", email: "m@x.com", deadline: "2026-12-30" }) as { fileName: string; fileBase64: string; envelope: { documentSendConfig: Record<string, string>; signatures: { recipient: Record<string, unknown> }[] } };
    expect(mail.fileName).toBe("proc.pdf");
    expect(Buffer.from(mail.fileBase64, "base64").toString()).toBe("%PDF-1.4 teste");
    expect(mail.envelope.documentSendConfig).toMatchObject({ documentName: "Procuração", signatureDeadline: "2026-12-30" });
    expect(mail.envelope.signatures[0]!.recipient).toMatchObject({ name: "Maria", email: "m@x.com", senderType: "EMAIL", authenticationType: "DEFAULT_SIGN", routingOrder: 1 });
    expect(mail.envelope.signatures[0]!.recipient.phone).toBeUndefined();
    const wa = buildEnvelopeBody({ fileName: "a.PDF", pdf, documentName: "D", signerName: "João", channel: "WHATSAPP", phone: "+55 11 98765-4321" }) as typeof mail;
    expect(wa.fileName).toBe("a.PDF");
    expect(wa.envelope.signatures[0]!.recipient).toMatchObject({ senderType: "WHATSAPP", phone: "11987654321" });
    expect(wa.envelope.signatures[0]!.recipient.email).toBeUndefined();
  });
});

describe("Assina AI — hosts permitidos para baixar o PDF assinado", () => {
  const saved = { api: process.env.ASSINAAI_API_URL, hosts: process.env.ASSINAAI_DOWNLOAD_HOSTS };
  const restore = () => { for (const [k, v] of [["ASSINAAI_API_URL", saved.api], ["ASSINAAI_DOWNLOAD_HOSTS", saved.hosts]] as const) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } };

  it("aceita só https em hosts conhecidos", () => {
    delete process.env.ASSINAAI_API_URL;
    delete process.env.ASSINAAI_DOWNLOAD_HOSTS;
    try {
      for (const u of ["https://api.assinaai.com/x.pdf", "https://arquivos.assinaai.com/a?sig=1", "https://meu-bucket.s3.sa-east-1.amazonaws.com/a.pdf", "https://d111.cloudfront.net/a.pdf"]) expect(isAllowedSignedPdfUrl(u), u).toBe(true);
      for (const u of [
        "http://api.assinaai.com/x.pdf", "https://assinaai.com.evil.test/x.pdf", "https://evil-assinaai.com/x.pdf", "https://user:pw@api.assinaai.com/x", "https://api.assinaai.com:8443/x",
        "https://169.254.169.254/latest/meta-data/", "http://localhost:3000/x", "https://127.0.0.1/x", "ftp://api.assinaai.com/x", "file:///etc/passwd", "isso-nao-e-url", "https://amazonaws.com.evil.test/x",
      ]) expect(isAllowedSignedPdfUrl(u), u).toBe(false);
      process.env.ASSINAAI_DOWNLOAD_HOSTS = "arquivos.parceiro.com.br, outro.exemplo.com";
      expect(isAllowedSignedPdfUrl("https://arquivos.parceiro.com.br/a.pdf")).toBe(true);
      expect(isAllowedSignedPdfUrl("https://parceiro.com.br/a.pdf")).toBe(false);
    } finally { restore(); }
  });

  it("com a API em http (desenvolvimento), vale só o mesmo host e porta dela", () => {
    process.env.ASSINAAI_API_URL = "http://127.0.0.1:3197/api";
    try {
      expect(isAllowedSignedPdfUrl("http://127.0.0.1:3197/arquivo/a.pdf")).toBe(true);
      expect(isAllowedSignedPdfUrl("http://127.0.0.1:3198/arquivo/a.pdf")).toBe(false);
      expect(isAllowedSignedPdfUrl("http://localhost:3197/arquivo/a.pdf")).toBe(false);
      expect(isAllowedSignedPdfUrl("http://169.254.169.254/")).toBe(false);
    } finally { restore(); }
  });
});

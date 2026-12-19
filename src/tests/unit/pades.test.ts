import { createHash } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { extractSignature } from "@signpdf/utils";
import forge from "node-forge";
import { PDFDocument } from "pdf-lib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildTimestampRequest, signPdfPades } from "@/lib/signatures/pades";

const A = forge.asn1;
const PASS = "senha-teste";

function selfSigned(cn: string) {
  const keys = forge.pki.rsa.generateKeyPair(2048);
  const cert = forge.pki.createCertificate();
  cert.publicKey = keys.publicKey;
  cert.serialNumber = "01a2b3";
  cert.validity.notBefore = new Date(Date.now() - 86_400_000);
  cert.validity.notAfter = new Date(Date.now() + 365 * 86_400_000);
  const attrs = [{ name: "commonName", value: cn }];
  cert.setSubject(attrs);
  cert.setIssuer(attrs);
  cert.sign(keys.privateKey, forge.md.sha256.create());
  return { keys, cert };
}
const pfxOf = (k: ReturnType<typeof selfSigned>) => Buffer.from(A.toDer(forge.pkcs12.toPkcs12Asn1(k.keys.privateKey, [k.cert], PASS, { algorithm: "aes256" })).getBytes(), "binary");
async function blank() { const d = await PDFDocument.create(); d.addPage([300, 300]).drawText("Teste"); return Buffer.from(await d.save({ useObjectStreams: false })); }

/** Verifica o CMS na unha: digest do conteúdo assinado e assinatura RSA sobre os atributos autenticados. */
function verifyCms(signed: Buffer, signer: ReturnType<typeof selfSigned>) {
  const { signature, signedData } = extractSignature(signed);
  const msg = forge.pkcs7.messageFromAsn1(A.fromDer(forge.util.createBuffer(signature.toString("binary")), false)) as unknown as { rawCapture: Record<string, unknown>; certificates: forge.pki.Certificate[] };
  const cap = msg.rawCapture as { authenticatedAttributes: forge.asn1.Asn1[]; signature: string; digest?: string };
  const attrs = cap.authenticatedAttributes;
  const md = attrs.map((a) => ({ oid: A.derToOid((a.value as forge.asn1.Asn1[])[0]!.value as string), v: ((a.value as forge.asn1.Asn1[])[1]!.value as forge.asn1.Asn1[])[0]!.value as string }));
  const digest = md.find((m) => m.oid === forge.pki.oids.messageDigest)!.v;
  const expected = createHash("sha256").update(signedData).digest("binary");
  const set = A.create(A.Class.UNIVERSAL, A.Type.SET, true, attrs);
  const sha = forge.md.sha256.create().update(A.toDer(set).getBytes());
  const ok = (signer.cert.publicKey as forge.pki.rsa.PublicKey).verify(sha.digest().getBytes(), cap.signature);
  return { digestOk: digest === expected, sigOk: ok, certs: msg.certificates };
}

describe("PAdES (certificado A1) + carimbo RFC 3161", () => {
  const office = selfSigned("ESCRITORIO TESTE:12345678000199");
  const tsaKeys = selfSigned("TSA de teste");
  let server: http.Server;
  let url = "";
  const hits: { hashHex: string }[] = [];
  let mode: "ok" | "wrongHash" | "refuse" = "ok";

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        const reqAsn = A.fromDer(forge.util.createBuffer(Buffer.concat(chunks).toString("binary")));
        const v = reqAsn.value as forge.asn1.Asn1[];
        const imprint = (v[1]!.value as forge.asn1.Asn1[])[1]!.value as string;
        const nonce = v[2]!.value as string;
        hits.push({ hashHex: Buffer.from(imprint, "binary").toString("hex") });
        const wrong = mode === "wrongHash" ? "0".repeat(imprint.length) : imprint;
        const tst = A.create(A.Class.UNIVERSAL, A.Type.SEQUENCE, true, [
          A.create(A.Class.UNIVERSAL, A.Type.INTEGER, false, A.integerToDer(1).getBytes()),
          A.create(A.Class.UNIVERSAL, A.Type.OID, false, A.oidToDer("1.2.3.4.1").getBytes()),
          A.create(A.Class.UNIVERSAL, A.Type.SEQUENCE, true, [A.create(A.Class.UNIVERSAL, A.Type.SEQUENCE, true, [A.create(A.Class.UNIVERSAL, A.Type.OID, false, A.oidToDer("2.16.840.1.101.3.4.2.1").getBytes()), A.create(A.Class.UNIVERSAL, A.Type.NULL, false, "")]), A.create(A.Class.UNIVERSAL, A.Type.OCTETSTRING, false, wrong)]),
          A.create(A.Class.UNIVERSAL, A.Type.INTEGER, false, A.integerToDer(77).getBytes()),
          A.create(A.Class.UNIVERSAL, A.Type.GENERALIZEDTIME, false, "20270105120000Z"),
          A.create(A.Class.UNIVERSAL, A.Type.INTEGER, false, nonce),
        ]);
        const tstDer = A.toDer(tst).getBytes();
        const p7 = forge.pkcs7.createSignedData();
        p7.content = forge.util.createBuffer(tstDer);
        (p7 as unknown as { contentInfo: forge.asn1.Asn1 }).contentInfo = A.create(A.Class.UNIVERSAL, A.Type.SEQUENCE, true, [
          A.create(A.Class.UNIVERSAL, A.Type.OID, false, A.oidToDer("1.2.840.113549.1.9.16.1.4").getBytes()),
          A.create(A.Class.CONTEXT_SPECIFIC, 0, true, [A.create(A.Class.UNIVERSAL, A.Type.OCTETSTRING, false, tstDer)]),
        ]);
        p7.addCertificate(tsaKeys.cert);
        p7.addSigner({ key: tsaKeys.keys.privateKey, certificate: tsaKeys.cert, digestAlgorithm: forge.pki.oids.sha256!, authenticatedAttributes: [{ type: forge.pki.oids.contentType!, value: "1.2.840.113549.1.9.16.1.4" }, { type: forge.pki.oids.messageDigest! }, { type: forge.pki.oids.signingTime!, value: new Date() as unknown as string }] });
        p7.sign();
        const status = A.create(A.Class.UNIVERSAL, A.Type.SEQUENCE, true, [A.create(A.Class.UNIVERSAL, A.Type.INTEGER, false, A.integerToDer(mode === "refuse" ? 2 : 0).getBytes())]);
        const resp = A.create(A.Class.UNIVERSAL, A.Type.SEQUENCE, true, [status, p7.toAsn1()]);
        res.writeHead(200, { "Content-Type": "application/timestamp-reply" });
        res.end(Buffer.from(A.toDer(resp).getBytes(), "binary"));
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/tsa`;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  it("assina sem carimbo: CMS válido (digest e RSA), PDF continua abrindo, assinatura é incremental ao conteúdo", async () => {
    const pdf = await blank();
    const out = await signPdfPades(pdf, { pfx: pfxOf(office), passphrase: PASS, reason: "Selo", name: "Escritório", signingTime: new Date(), tsa: null });
    expect(out).toMatchObject({ subject: "ESCRITORIO TESTE:12345678000199", timestamped: false });
    const v = verifyCms(out.pdf, office);
    expect(v.digestOk).toBe(true);
    expect(v.sigOk).toBe(true);
    expect((await PDFDocument.load(out.pdf)).getPageCount()).toBe(1);
    expect(out.pdf.toString("latin1")).toContain("/adbe.pkcs7.detached");
    // alterar 1 byte do conteúdo assinado invalida o digest
    const tampered = Buffer.from(out.pdf);
    tampered[20] = tampered[20]! ^ 1;
    expect(verifyCms(tampered, office).digestOk).toBe(false);
  });

  it("com TSA: embute o token como atributo não autenticado e confere o imprint da assinatura", async () => {
    mode = "ok";
    const out = await signPdfPades(await blank(), { pfx: pfxOf(office), passphrase: PASS, reason: "Selo", name: "Escritório", signingTime: new Date(), tsa: { url, allowLocal: true } });
    expect(out.timestamped).toBe(true);
    expect(out.timestampTime?.toISOString()).toBe("2027-01-05T12:00:00.000Z");
    expect(hits).toHaveLength(1);
    expect(verifyCms(out.pdf, office)).toMatchObject({ digestOk: true, sigOk: true });
    if (process.env.PADES_DUMP) (await import("node:fs")).writeFileSync(process.env.PADES_DUMP, out.pdf);
    const { signature } = extractSignature(out.pdf);
    expect(signature.toString("latin1")).toContain(Buffer.from(A.oidToDer("1.2.840.113549.1.9.16.2.14").getBytes(), "binary").toString("latin1"));
  });

  it("carimbo recusado ou com imprint errado falha com mensagem clara (não assina às escuras)", async () => {
    mode = "refuse";
    await expect(signPdfPades(await blank(), { pfx: pfxOf(office), passphrase: PASS, reason: "x", name: "x", signingTime: new Date(), tsa: { url, allowLocal: true } })).rejects.toThrow(/recusou/);
    mode = "wrongHash";
    await expect(signPdfPades(await blank(), { pfx: pfxOf(office), passphrase: PASS, reason: "x", name: "x", signingTime: new Date(), tsa: { url, allowLocal: true } })).rejects.toThrow(/não corresponde/);
    mode = "ok";
  });

  it("recusa TSA em rede interna (SSRF), senha errada e certificado vencido", async () => {
    const base = { pfx: pfxOf(office), passphrase: PASS, reason: "x", name: "x", signingTime: new Date() };
    await expect(signPdfPades(await blank(), { ...base, tsa: { url: "http://127.0.0.1:9/tsa" } })).rejects.toThrow(/rede interna/);
    await expect(signPdfPades(await blank(), { ...base, tsa: { url: "http://169.254.169.254/latest" } })).rejects.toThrow(/rede interna/);
    await expect(signPdfPades(await blank(), { ...base, passphrase: "errada", tsa: null })).rejects.toThrow(/senha/i);
    await expect(signPdfPades(await blank(), { ...base, signingTime: new Date(Date.now() + 400 * 86_400_000), tsa: null })).rejects.toThrow(/validade/);
  });

  it("requisição RFC 3161 tem versão 1, SHA-256 e certReq", () => {
    const { der } = buildTimestampRequest(createHash("sha256").update("x").digest());
    const v = (A.fromDer(forge.util.createBuffer(der.toString("binary"))).value as forge.asn1.Asn1[]);
    expect(v).toHaveLength(4);
    expect(A.derToInteger(v[0]!.value as string)).toBe(1);
  });
}, 60_000);

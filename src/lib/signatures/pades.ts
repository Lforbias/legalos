import { createHash, randomBytes } from "node:crypto";
import { Signer } from "@signpdf/utils";
import signpdf from "@signpdf/signpdf";
import { pdflibAddPlaceholder } from "@signpdf/placeholder-pdf-lib";
import forge from "node-forge";
import { PDFDocument } from "pdf-lib";
import { parsePfx } from "@/lib/security/pfx";

/**
 * Assinatura digital ICP-Brasil do PDF (CMS destacado, adbe.pkcs7.detached) com certificado A1 + carimbo do tempo RFC 3161 opcional
 * (atributo signature-time-stamp: PAdES-T). Sem rede quando não há TSA. A conformidade com a política do ITI (AD-RB/AD-RT) deve ser
 * conferida no verificador oficial: aqui garantimos CMS válido, cadeia incluída e carimbo com imprint conferido.
 */
const OID = { sha256: "2.16.840.1.101.3.4.2.1", tstInfo: "1.2.840.113549.1.9.16.1.4", sigTimeStamp: "1.2.840.113549.1.9.16.2.14", signedData: "1.2.840.113549.1.7.2" };
const A = forge.asn1;

export type PadesOptions = { pfx: Buffer; passphrase: string; reason: string; name: string; location?: string; signingTime: Date; tsa?: { url: string; allowLocal?: boolean; timeoutMs?: number } | null };
export type PadesResult = { pdf: Buffer; subject: string; issuer: string | null; serial: string; timestamped: boolean; timestampTime: Date | null };

function loadP12(pfx: Buffer, passphrase: string) {
  parsePfx(pfx, passphrase); // mesma validação do cofre (senha, chave, correspondência)
  const p12 = forge.pkcs12.pkcs12FromAsn1(A.fromDer(forge.util.createBuffer(pfx.toString("binary"))), false, passphrase);
  const certBags = (p12.getBags({ bagType: forge.pki.oids.certBag! })[forge.pki.oids.certBag!] ?? []).map((b) => b.cert).filter((c): c is forge.pki.Certificate => Boolean(c));
  const keyBags = [...(p12.getBags({ bagType: forge.pki.oids.pkcs8ShroudedKeyBag! })[forge.pki.oids.pkcs8ShroudedKeyBag!] ?? []), ...(p12.getBags({ bagType: forge.pki.oids.keyBag! })[forge.pki.oids.keyBag!] ?? [])];
  const key = keyBags.map((b) => b.key).find((k): k is forge.pki.rsa.PrivateKey => Boolean(k))!;
  const leaf = certBags.find((c) => (c.publicKey as forge.pki.rsa.PublicKey).n.compareTo(key.n) === 0)!;
  return { key, leaf, chain: certBags.filter((c) => c !== leaf) };
}
const cn = (c: forge.pki.Certificate, side: "subject" | "issuer") => (c[side].getField("CN")?.value as string | undefined) ?? null;

/** Requisição RFC 3161 (SHA-256, certReq). */
export function buildTimestampRequest(hash: Buffer): { der: Buffer; nonce: string } {
  const nonce = randomBytes(8);
  nonce[0]! &= 0x7f;
  const req = A.create(A.Class.UNIVERSAL, A.Type.SEQUENCE, true, [
    A.create(A.Class.UNIVERSAL, A.Type.INTEGER, false, A.integerToDer(1).getBytes()),
    A.create(A.Class.UNIVERSAL, A.Type.SEQUENCE, true, [
      A.create(A.Class.UNIVERSAL, A.Type.SEQUENCE, true, [A.create(A.Class.UNIVERSAL, A.Type.OID, false, A.oidToDer(OID.sha256).getBytes()), A.create(A.Class.UNIVERSAL, A.Type.NULL, false, "")]),
      A.create(A.Class.UNIVERSAL, A.Type.OCTETSTRING, false, hash.toString("binary")),
    ]),
    A.create(A.Class.UNIVERSAL, A.Type.INTEGER, false, nonce.toString("binary")),
    A.create(A.Class.UNIVERSAL, A.Type.BOOLEAN, false, String.fromCharCode(0xff)),
  ]);
  return { der: Buffer.from(A.toDer(req).getBytes(), "binary"), nonce: nonce.toString("hex") };
}

/** Lê a resposta: exige status concedido, devolve o token (ContentInfo) e confere o imprint (e o nonce, se vier) dentro do TSTInfo. */
export function parseTimestampResponse(der: Buffer, expectedHash: Buffer, nonceHex: string): { token: forge.asn1.Asn1; genTime: Date | null } {
  let resp: forge.asn1.Asn1;
  try { resp = A.fromDer(forge.util.createBuffer(der.toString("binary"))); } catch { throw new Error("Resposta do carimbo do tempo ilegível."); }
  const status = (resp.value as forge.asn1.Asn1[])[0]?.value as forge.asn1.Asn1[] | undefined;
  const code = status?.[0] ? Number(A.derToInteger(status[0].value as string)) : -1;
  if (code !== 0 && code !== 1) throw new Error(`Servidor de carimbo do tempo recusou o pedido (status ${code}).`);
  const token = (resp.value as forge.asn1.Asn1[])[1];
  if (!token) throw new Error("Resposta do carimbo do tempo sem token.");
  const tst = extractTstInfo(token);
  if (!tst) throw new Error("Token de carimbo do tempo sem TSTInfo.");
  const f = tst.value as forge.asn1.Asn1[];
  const imprint = f[2]?.value as forge.asn1.Asn1[];
  const got = Buffer.from((imprint?.[1]?.value as string) ?? "", "binary");
  if (!got.equals(expectedHash)) throw new Error("O carimbo do tempo não corresponde à assinatura enviada.");
  const nonceNode = f.slice(4).find((n) => n.tagClass === A.Class.UNIVERSAL && n.type === A.Type.INTEGER);
  if (nonceNode && Buffer.from(nonceNode.value as string, "binary").toString("hex").replace(/^0+/, "") !== nonceHex.replace(/^0+/, "")) throw new Error("Nonce do carimbo do tempo não confere.");
  const gt = f[4]?.type === A.Type.GENERALIZEDTIME ? (f[4].value as string) : null;
  const genTime = gt ? new Date(`${gt.slice(0, 4)}-${gt.slice(4, 6)}-${gt.slice(6, 8)}T${gt.slice(8, 10)}:${gt.slice(10, 12)}:${gt.slice(12, 14)}Z`) : null;
  return { token, genTime };
}
function extractTstInfo(token: forge.asn1.Asn1): forge.asn1.Asn1 | null {
  try {
    const signedData = ((token.value as forge.asn1.Asn1[])[1]!.value as forge.asn1.Asn1[])[0]!;
    const encap = (signedData.value as forge.asn1.Asn1[])[2]!;
    const octets = ((encap.value as forge.asn1.Asn1[])[1]!.value as forge.asn1.Asn1[])[0]!;
    return A.fromDer(forge.util.createBuffer(octets.value as string));
  } catch { return null; }
}

function tsaUrlOk(raw: string, allowLocal?: boolean): URL {
  const u = new URL(raw);
  const local = /^(localhost|127\.|\[?::1\]?$|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/i.test(u.hostname);
  if (u.username || u.password) throw new Error("URL do carimbo do tempo não pode ter usuário e senha.");
  if (allowLocal) return u; // só testes
  if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error("URL do carimbo do tempo inválida.");
  if (local) throw new Error("URL do carimbo do tempo aponta para rede interna.");
  return u;
}

export async function requestTimestamp(url: string, hash: Buffer, opts: { allowLocal?: boolean; timeoutMs?: number } = {}) {
  const u = tsaUrlOk(url, opts.allowLocal);
  const { der, nonce } = buildTimestampRequest(hash);
  const res = await fetch(u, { method: "POST", headers: { "Content-Type": "application/timestamp-query", Accept: "application/timestamp-reply" }, body: new Uint8Array(der), redirect: "error", signal: AbortSignal.timeout(opts.timeoutMs ?? 10_000) });
  if (!res.ok) throw new Error(`Servidor de carimbo do tempo respondeu ${res.status}.`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > 256 * 1024) throw new Error("Resposta do carimbo do tempo grande demais.");
  return parseTimestampResponse(buf, hash, nonce);
}

class ForgeSigner extends Signer {
  timestampTime: Date | null = null;
  timestamped = false;
  constructor(private readonly p12: ReturnType<typeof loadP12>, private readonly tsa: PadesOptions["tsa"]) { super(); }
  override async sign(pdfBuffer: Buffer, signingTime?: Date): Promise<Buffer> {
    const { key, leaf, chain } = this.p12;
    const p7 = forge.pkcs7.createSignedData();
    p7.content = forge.util.createBuffer(pdfBuffer.toString("binary"));
    p7.addCertificate(leaf);
    for (const c of chain) p7.addCertificate(c);
    p7.addSigner({
      key, certificate: leaf, digestAlgorithm: forge.pki.oids.sha256!,
      authenticatedAttributes: [
        { type: forge.pki.oids.contentType!, value: forge.pki.oids.data! },
        { type: forge.pki.oids.messageDigest! },
        { type: forge.pki.oids.signingTime!, value: (signingTime ?? new Date()) as unknown as string },
      ],
    });
    p7.sign({ detached: true });
    const asn1 = p7.toAsn1();
    if (this.tsa?.url) {
      const sigValue = Buffer.from((p7 as unknown as { signers: { signature: string }[] }).signers[0]!.signature, "binary");
      const ts = await requestTimestamp(this.tsa.url, createHash("sha256").update(sigValue).digest(), { allowLocal: this.tsa.allowLocal, timeoutMs: this.tsa.timeoutMs });
      const signerInfo = findSignerInfo(asn1);
      (signerInfo.value as forge.asn1.Asn1[]).push(
        A.create(A.Class.CONTEXT_SPECIFIC, 1, true, [
          A.create(A.Class.UNIVERSAL, A.Type.SEQUENCE, true, [
            A.create(A.Class.UNIVERSAL, A.Type.OID, false, A.oidToDer(OID.sigTimeStamp).getBytes()),
            A.create(A.Class.UNIVERSAL, A.Type.SET, true, [ts.token]),
          ]),
        ]),
      );
      this.timestamped = true;
      this.timestampTime = ts.genTime;
    }
    return Buffer.from(A.toDer(asn1).getBytes(), "binary");
  }
}
function findSignerInfo(contentInfo: forge.asn1.Asn1): forge.asn1.Asn1 {
  const signedData = ((contentInfo.value as forge.asn1.Asn1[])[1]!.value as forge.asn1.Asn1[])[0]!;
  const sd = signedData.value as forge.asn1.Asn1[];
  const signerInfos = sd[sd.length - 1]!;
  return (signerInfos.value as forge.asn1.Asn1[])[0]!;
}

/** Assina o PDF. Lança erro (em português) se o certificado for inválido ou o carimbo falhar quando pedido. */
export async function signPdfPades(pdf: Buffer, o: PadesOptions): Promise<PadesResult> {
  const p12 = loadP12(o.pfx, o.passphrase);
  if (p12.leaf.validity.notAfter.getTime() <= o.signingTime.getTime() || p12.leaf.validity.notBefore.getTime() > o.signingTime.getTime()) throw new Error("O certificado está fora da validade.");
  const doc = await PDFDocument.load(pdf, { updateMetadata: false });
  const last = doc.getPage(doc.getPageCount() - 1);
  pdflibAddPlaceholder({
    pdfDoc: doc, pdfPage: last, reason: o.reason, contactInfo: "LegalOS", name: o.name, location: o.location ?? "Brasil", signingTime: o.signingTime, signatureLength: 24_000, appName: "LegalOS",
  });
  const withPlaceholder = Buffer.from(await doc.save({ useObjectStreams: false }));
  const signer = new ForgeSigner(p12, o.tsa);
  const signed = await signpdf.sign(withPlaceholder, signer, o.signingTime);
  return { pdf: signed, subject: cn(p12.leaf, "subject") ?? "certificado", issuer: cn(p12.leaf, "issuer"), serial: p12.leaf.serialNumber, timestamped: signer.timestamped, timestampTime: signer.timestampTime };
}

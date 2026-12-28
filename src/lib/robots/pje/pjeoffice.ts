import { randomUUID } from "node:crypto";
import forge from "node-forge";
import type { Page } from "playwright-core";
import { PJE_SSO_ORIGIN } from "./targets";
import { chromiumNetError } from "../net-error";

/**
 * Login por certificado no SSO nacional do PJe (PDPJ) sem o PJeOffice instalado.
 *
 * O botão "Seu certificado digital" da tela do SSO chama `autenticar(codigoSeguranca, mensagem)`, que pede ao PJeOffice
 * (http://localhost:8800) para assinar `mensagem`. O PJeOffice responde ao próprio SSO, em `/auth/realms/pje/pjeoffice-rest`,
 * com a assinatura e a cadeia do certificado, ligadas a um `token` gerado pela página; a página então envia o formulário de
 * login com `pjeoffice-code = token`. Aqui o robô faz o papel do PJeOffice com o certificado A1 do cofre:
 *   1. lê o desafio da tela (nunca de fonte externa);
 *   2. assina com MD5withRSA (PKCS#1 v1.5), o algoritmo que o PJeOffice usa nesse fluxo;
 *   3. envia ao endereço fixo do SSO com os cookies da própria sessão do navegador isolado;
 *   4. preenche o código e envia o formulário, como a página faria.
 * A chave privada só existe em memória durante a tentativa e nunca vai para a página.
 */

export const PJE_SSO_CALLBACK = `${PJE_SSO_ORIGIN}/auth/realms/pje/pjeoffice-rest`;
/** Versão informada no cabeçalho `versao`, como o PJeOffice Pro envia. */
export const PJEOFFICE_VERSION = "2.5.16";

export type PjeOfficeSigner = {
  /** Assinatura MD5withRSA (PKCS#1 v1.5) do texto em UTF-8, em base64. */
  sign(message: string): string;
  /** Cadeia do certificado em PkiPath (DER SEQUENCE OF Certificate, titular primeiro), em base64. */
  certChain(): string;
};

const sameKey = (c: forge.pki.Certificate, k: forge.pki.rsa.PrivateKey) => (c.publicKey as forge.pki.rsa.PublicKey).n?.compareTo(k.n) === 0;

/** Titular seguido dos emissores que estiverem no arquivo, até a raiz (o .p12 pode guardar as ACs em qualquer ordem). */
export function issuerPath(leaf: forge.pki.Certificate, others: forge.pki.Certificate[]): forge.pki.Certificate[] {
  const path = [leaf];
  const pool = others.filter((c) => c !== leaf);
  let current = leaf;
  while (pool.length && !current.isIssuer(current)) {
    const idx = pool.findIndex((c) => current.isIssuer(c));
    if (idx < 0) break;
    current = pool.splice(idx, 1)[0]!;
    path.push(current);
  }
  return path;
}

/** PkiPath: SEQUENCE OF Certificate, na ordem recebida. */
export function pkiPathBase64(certs: forge.pki.Certificate[]): string {
  const seq = forge.asn1.create(forge.asn1.Class.UNIVERSAL, forge.asn1.Type.SEQUENCE, true, certs.map((c) => forge.pki.certificateToAsn1(c)));
  return forge.util.encode64(forge.asn1.toDer(seq).getBytes());
}

/** O arquivo A1 do cofre não abriu (senha do certificado errada ou arquivo danificado): não é falha de rede nem do tribunal. */
export class CertificateOpenError extends Error {
  readonly code = "CERTIFICATE_UNREADABLE";
  constructor(message = "Não foi possível abrir o certificado A1 guardado no cofre (senha do certificado errada ou arquivo danificado). Envie o certificado de novo.") {
    super(message);
    this.name = "CertificateOpenError";
  }
}

/** Abre o A1 (.pfx/.p12) em memória e devolve só as operações necessárias ao login. */
export function createA1Signer(pfx: Buffer, passphrase: string): PjeOfficeSigner {
  try {
    return openA1(pfx, passphrase);
  } catch (error) {
    throw error instanceof CertificateOpenError ? error : new CertificateOpenError();
  }
}

function openA1(pfx: Buffer, passphrase: string): PjeOfficeSigner {
  const p12 = forge.pkcs12.pkcs12FromAsn1(forge.asn1.fromDer(forge.util.createBuffer(pfx.toString("binary"))), false, passphrase);
  const certOid = forge.pki.oids.certBag!;
  const keyOid = forge.pki.oids.keyBag!;
  const shroudedOid = forge.pki.oids.pkcs8ShroudedKeyBag!;
  const certs = (p12.getBags({ bagType: certOid })[certOid] ?? []).map((b) => b.cert).filter((c): c is forge.pki.Certificate => Boolean(c));
  const keys = [...(p12.getBags({ bagType: keyOid })[keyOid] ?? []), ...(p12.getBags({ bagType: shroudedOid })[shroudedOid] ?? [])].map((b) => b.key).filter((k): k is forge.pki.rsa.PrivateKey => Boolean(k));
  const key = keys.find((k) => certs.some((c) => sameKey(c, k)));
  const leaf = key && certs.find((c) => sameKey(c, key));
  if (!key || !leaf) throw new CertificateOpenError("O certificado A1 não tem chave privada correspondente. Envie o certificado de novo.");
  const chain = pkiPathBase64(issuerPath(leaf, certs));
  return {
    sign(message: string) {
      const md = forge.md.md5.create();
      md.update(message, "utf8");
      return forge.util.encode64(key.sign(md));
    },
    certChain: () => chain,
  };
}

/** Extrai `mensagem` do `onclick="autenticar('<codigo>', '<mensagem>')"` do botão de certificado. */
export function parseChallenge(onclick: string): { securityCode: string; message: string } | null {
  const m = /autenticar\(\s*'([^']{1,4096})'\s*,\s*'([^']{1,512})'\s*\)/.exec(onclick);
  return m ? { securityCode: m[1]!, message: m[2]! } : null;
}

export type CertificateLoginStep = { ok: true } | { ok: false; reason: "NO_CHALLENGE" | "CALLBACK_REFUSED" | "CALLBACK_FAILED"; detail?: string; /** O botão do certificado não apareceu a tempo (portal lento). */ missing?: boolean };

/**
 * Na tela de login do SSO do PJe: assina o desafio com o A1 e envia o formulário. Não espera o resultado: quem chama
 * observa a próxima tela (autenticador, área logada ou de volta ao formulário = certificado recusado).
 */
export async function submitCertificateLogin(page: Page, signer: PjeOfficeSigner): Promise<CertificateLoginStep> {
  const host = new URL(page.url()).host;
  if (new URL(page.url()).origin !== PJE_SSO_ORIGIN) return { ok: false, reason: "NO_CHALLENGE", detail: `fora do SSO do PJe (${host})` };
  // Pelo proxy e no modo compatível (TRF3) a tela do SSO pode demorar a montar o botão: espera até 20 s.
  const onclick = await page.locator("[onclick*='autenticar(']").first().getAttribute("onclick", { timeout: 20_000 }).catch(() => null);
  const challenge = onclick ? parseChallenge(onclick) : null;
  if (!challenge) return { ok: false, reason: "NO_CHALLENGE", missing: !onclick, detail: onclick ? `botão de certificado em formato diferente (${host})` : `botão de certificado não apareceu em 20 s (${host})` };
  const token = randomUUID();
  let status = 0;
  let firewall = false;
  try {
    const res = await page.context().request.post(PJE_SSO_CALLBACK, {
      data: { uuid: token, mensagem: challenge.message, assinatura: signer.sign(challenge.message), certChain: signer.certChain() },
      headers: { Accept: "application/json", versao: PJEOFFICE_VERSION },
      maxRedirects: 0,
      timeout: 30_000,
    });
    status = res.status();
    // 403 de firewall (página de bloqueio) não é o SSO recusando o certificado.
    if (status === 403) {
      const headers = res.headers?.() ?? {};
      const body = (await res.text?.().catch(() => "")) ?? "";
      firewall = Boolean(headers["cf-ray"] || headers["x-amzn-waf-action"]) || /<html|request blocked|access denied|cloudfront|akamai/i.test(body);
    }
  } catch (e) {
    const raw = e instanceof Error ? e.message : String(e);
    return { ok: false, reason: "CALLBACK_FAILED", detail: (chromiumNetError(raw) ?? raw.split("\n")[0] ?? "").slice(0, 120) };
  }
  if (firewall) return { ok: false, reason: "CALLBACK_FAILED", detail: "HTTP 403 (firewall)" };
  if (status < 200 || status >= 300) return { ok: false, reason: status === 401 || status === 403 || status === 400 ? "CALLBACK_REFUSED" : "CALLBACK_FAILED", detail: `HTTP ${status}` };
  const submitted = await page.evaluate((code) => {
    const input = document.getElementById("pjeoffice-code") as HTMLInputElement | null;
    const form = input?.form ?? document.forms[0];
    if (!input || !form) return false;
    input.value = code;
    form.submit();
    return true;
  }, token);
  return submitted ? { ok: true } : { ok: false, reason: "NO_CHALLENGE", detail: "formulário sem o campo pjeoffice-code" };
}

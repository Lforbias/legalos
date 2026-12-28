/**
 * Login no e-SAJ (TJSP) com certificado A1, só por HTTP.
 *
 * A página de login (sajcas) traz um desafio `$.saj.cas.hashDesafio`: um resumo SHA-256 já calculado, em base64.
 * No navegador, o Web PKI assina esse resumo com o certificado (RSA PKCS#1 v1.5 sobre o DigestInfo SHA-256)
 * e o formulário `formCertificado` é enviado com a assinatura (`signature`) e o certificado em base64
 * (`certificadoSelecionado`). Aqui fazemos o mesmo com o A1 do cofre, sem navegador.
 *
 * Não digita senha nem código: se o tribunal pedir o código do duplo fator por e-mail, o login para e avisa.
 */
import { createHash, createPrivateKey, privateEncrypt, constants, X509Certificate } from "node:crypto";
import forge from "node-forge";

export const ESAJ_ORIGIN = "https://esaj.tjsp.jus.br";
export const ESAJ_SERVICE = `${ESAJ_ORIGIN}/esaj/j_spring_cas_security_check`;
export const ESAJ_LOGIN_URL = `${ESAJ_ORIGIN}/sajcas/login?service=${encodeURIComponent(ESAJ_SERVICE)}`;
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";

/** Prefixo DER do DigestInfo para SHA-256 (RFC 8017, 9.2). */
const SHA256_DIGEST_INFO = Buffer.from("3031300d060960864801650304020105000420", "hex");

export type EsajCertSigner = {
  /** Assina um resumo SHA-256 já calculado (32 bytes, base64) e devolve a assinatura em base64. */
  signDigest(digestB64: string): string;
  /** Certificado do titular em DER, base64 (o que o Web PKI devolve em readCertificate). */
  certificateB64: string;
  /** Impressão SHA-256 do certificado, base64 (vai no campo `certificado`, como o valor da lista do Web PKI). */
  thumbprint: string;
  /** CPF do titular, quando o certificado é ICP-Brasil de pessoa física. */
  cpf: string | null;
};

const sameKey = (c: forge.pki.Certificate, k: forge.pki.rsa.PrivateKey) => (c.publicKey as forge.pki.rsa.PublicKey).n?.compareTo(k.n) === 0;

/** CPF no otherName 2.16.76.1.3.1 (ICP-Brasil): data de nascimento (8) + CPF (11) + ... */
function icpCpf(cert: X509Certificate): string | null {
  const alt = cert.subjectAltName ?? "";
  const m = alt.match(/2\.16\.76\.1\.3\.1[^,]*?(\d{19,})/);
  return m ? m[1]!.slice(8, 19) : null;
}

/** Abre o A1 (.pfx/.p12) em memória e devolve só o necessário para o login do e-SAJ. */
export function createEsajSigner(pfx: Buffer, passphrase: string): EsajCertSigner {
  const p12 = forge.pkcs12.pkcs12FromAsn1(forge.asn1.fromDer(forge.util.createBuffer(pfx.toString("binary"))), false, passphrase);
  const certOid = forge.pki.oids.certBag!;
  const keyOid = forge.pki.oids.keyBag!;
  const shroudedOid = forge.pki.oids.pkcs8ShroudedKeyBag!;
  const certs = (p12.getBags({ bagType: certOid })[certOid] ?? []).map((b) => b.cert).filter((c): c is forge.pki.Certificate => Boolean(c));
  const keys = [...(p12.getBags({ bagType: keyOid })[keyOid] ?? []), ...(p12.getBags({ bagType: shroudedOid })[shroudedOid] ?? [])].map((b) => b.key).filter((k): k is forge.pki.rsa.PrivateKey => Boolean(k));
  const key = keys.find((k) => certs.some((c) => sameKey(c, k)));
  const leaf = key && certs.find((c) => sameKey(c, key));
  if (!key || !leaf) throw new Error("O certificado A1 não tem chave privada correspondente.");
  const der = Buffer.from(forge.asn1.toDer(forge.pki.certificateToAsn1(leaf)).getBytes(), "binary");
  const privateKey = createPrivateKey(forge.pki.privateKeyToPem(key));
  let cpf: string | null = null;
  try { cpf = icpCpf(new X509Certificate(der)); } catch { cpf = null; }
  return {
    signDigest(digestB64: string) {
      const digest = Buffer.from(digestB64, "base64");
      if (digest.length !== 32) throw new Error("O desafio do e-SAJ não é um resumo SHA-256.");
      return privateEncrypt({ key: privateKey, padding: constants.RSA_PKCS1_PADDING }, Buffer.concat([SHA256_DIGEST_INFO, digest])).toString("base64");
    },
    certificateB64: der.toString("base64"),
    thumbprint: createHash("sha256").update(der).digest("base64"),
    cpf,
  };
}

export type EsajHttpRes = { url: string; status: number; body: string; location: string | null };

/** Cliente HTTP com cookies, preso ao site do e-SAJ. Não segue redirecionamentos sozinho (o login precisa ver cada passo). */
export function esajSessionClient(opts: { timeoutMs?: number; fetchImpl?: typeof fetch } = {}) {
  const jar = new Map<string, string>();
  const doFetch = opts.fetchImpl ?? fetch;
  const request = async (url: string, init: { method?: "GET" | "POST"; form?: URLSearchParams; referer?: string } = {}): Promise<EsajHttpRes> => {
    if (!url.startsWith(`${ESAJ_ORIGIN}/`)) throw new Error("Endereço fora do e-SAJ recusado.");
    const res = await doFetch(url, {
      method: init.method ?? "GET",
      redirect: "manual",
      signal: AbortSignal.timeout(opts.timeoutMs ?? 30_000),
      headers: {
        "user-agent": UA,
        accept: "text/html,application/xhtml+xml,*/*;q=0.8",
        "accept-language": "pt-BR,pt;q=0.9",
        ...(init.referer ? { referer: init.referer } : {}),
        ...(init.form ? { "content-type": "application/x-www-form-urlencoded", origin: ESAJ_ORIGIN } : {}),
        ...(jar.size ? { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; ") } : {}),
      },
      ...(init.form ? { body: init.form.toString() } : {}),
    });
    for (const c of res.headers.getSetCookie?.() ?? []) {
      const kv = c.split(";")[0] ?? "";
      const i = kv.indexOf("=");
      if (i > 0) jar.set(kv.slice(0, i).trim(), kv.slice(i + 1).trim());
    }
    const loc = res.headers.get("location");
    return { url, status: res.status, body: await res.text(), location: loc ? new URL(loc, url).href : null };
  };
  /** GET seguindo redirecionamentos, só dentro do e-SAJ. */
  const follow = async (url: string, first?: EsajHttpRes): Promise<EsajHttpRes> => {
    let r = first ?? (await request(url));
    for (let hop = 0; hop < 8 && r.status >= 300 && r.status < 400 && r.location; hop++) r = await request(r.location);
    return r;
  };
  const setCookie = (name: string, value: string) => jar.set(name, value);
  return { request, follow, setCookie, cookies: () => new Map(jar) };
}
export type EsajSessionClient = ReturnType<typeof esajSessionClient>;

export type EsajLoginForm = { action: string; fields: Record<string, string>; hashDesafio: string; twoFactor: boolean };

const attr = (tag: string, name: string) => tag.match(new RegExp(`\\b${name}="([^"]*)"`))?.[1] ?? null;

/** Lê o formulário de certificado e o desafio da página de login. */
export function parseEsajLoginPage(html: string, pageUrl: string): EsajLoginForm | null {
  const hashDesafio = html.match(/\$\.saj\.cas\.hashDesafio\s*=\s*'([A-Za-z0-9+/=]+)'/)?.[1];
  const formStart = html.search(/<form\b[^>]*id="formCertificado"/);
  if (!hashDesafio || formStart < 0) return null;
  const formEnd = html.indexOf("</form>", formStart);
  const form = html.slice(formStart, formEnd > 0 ? formEnd : undefined);
  const action = attr(form.match(/<form\b[^>]*>/)![0], "action");
  if (!action) return null;
  const fields: Record<string, string> = {};
  for (const tag of form.match(/<input\b[^>]*>/g) ?? []) {
    const name = attr(tag, "name");
    const type = attr(tag, "type");
    if (!name || type === "submit" || type === "button" || type === "checkbox") continue;
    fields[name] = (attr(tag, "value") ?? "").replace(/&amp;/g, "&");
  }
  const twoFactor = /\$\.saj\.cas\.DuploFatorHabilitado\s*=\s*true\b/.test(html);
  return { action: new URL(action.replace(/&amp;/g, "&"), pageUrl).href, fields, hashDesafio, twoFactor };
}

/** Mensagem de erro que o CAS mostra depois de uma tentativa recusada. */
export function esajLoginError(html: string): string | null {
  const block = html.match(/<p\b[^>]*class="[^"]*\berrorMsg\b[^"]*"[^>]*>([\s\S]*?)<\/p>/)?.[1]
    ?? html.match(/id="mensagemRetorno"[^>]*>([\s\S]*?)<\/(?:div|table)>/)?.[1]
    ?? html.match(/class="[^"]*\berrors?\b[^"]*"[^>]*>([\s\S]*?)<\/div>/)?.[1];
  const text = block?.replace(/<[^>]*>/g, " ").replace(/&[a-z]+;/g, " ").replace(/\s+/g, " ").trim();
  return text ? text.slice(0, 300) : null;
}

export type EsajLoginResult =
  | { ok: true; landing: string }
  | { ok: false; code: "NO_FORM" | "TWO_FACTOR" | "REJECTED" | "BLOCKED" | "HTTP"; message: string };

/**
 * Entra no e-SAJ com o A1. Sucesso = o CAS devolve um tíquete para o serviço do e-SAJ e a sessão do portal abre.
 * Nunca acessa intimações nem documentos.
 */
export async function esajCertificateLogin(client: EsajSessionClient, signer: EsajCertSigner): Promise<EsajLoginResult> {
  const page = await client.follow(ESAJ_LOGIN_URL);
  if (page.status === 403 || page.status === 429) return { ok: false, code: "BLOCKED", message: `O e-SAJ recusou o acesso agora (HTTP ${page.status}).` };
  if (page.status !== 200) return { ok: false, code: "HTTP", message: `Resposta inesperada do login do e-SAJ (HTTP ${page.status}).` };
  const form = parseEsajLoginPage(page.body, page.url);
  if (!form) return { ok: false, code: "NO_FORM", message: "A tela de login do e-SAJ mudou: não achei o formulário de certificado." };

  // o navegador grava estas preferências antes de enviar (aba "Certificado digital")
  client.setCookie("magistrado", "false");
  client.setCookie("loginCertificado", "true");
  client.setCookie("loginCertificadoCofreDigital", "false");

  const body = new URLSearchParams();
  for (const [k, v] of Object.entries(form.fields)) body.set(k, v);
  body.set("username", "");
  body.set("password", "");
  body.set("certificado", signer.thumbprint);
  body.set("certificadoSelecionado", signer.certificateB64);
  body.set("signature", signer.signDigest(form.hashDesafio));
  if (!body.has("_eventId")) body.set("_eventId", "submit");

  const posted = await client.request(form.action, { method: "POST", form: body, referer: page.url });
  if (posted.status === 403 || posted.status === 429) return { ok: false, code: "BLOCKED", message: `O e-SAJ recusou o envio do login (HTTP ${posted.status}).` };
  if (posted.status >= 300 && posted.status < 400 && posted.location) {
    if (!posted.location.startsWith(ESAJ_SERVICE) || !/[?&]ticket=ST-/.test(posted.location)) {
      return { ok: false, code: "REJECTED", message: "O e-SAJ não devolveu a sessão depois do certificado." };
    }
    const landing = await client.follow(posted.location);
    if (landing.status !== 200) return { ok: false, code: "HTTP", message: `O portal do e-SAJ não abriu depois do login (HTTP ${landing.status}).` };
    return { ok: true, landing: landing.url };
  }
  // erro do servidor não é recusa do certificado
  if (posted.status >= 500) return { ok: false, code: "HTTP", message: `O e-SAJ está com erro no envio do login (HTTP ${posted.status}).` };
  const again = parseEsajLoginPage(posted.body, form.action);
  if (again?.twoFactor || /DuploFatorHabilitado\s*=\s*true/.test(posted.body)) {
    return { ok: false, code: "TWO_FACTOR", message: "O e-SAJ pediu o código de verificação enviado por e-mail; o robô não digita códigos." };
  }
  return { ok: false, code: "REJECTED", message: esajLoginError(posted.body) ?? "O e-SAJ recusou o login com este certificado." };
}

/** Confere se a sessão do portal está aberta (página inicial mostra a saída/identificação do usuário). */
export async function esajSessionAlive(client: EsajSessionClient): Promise<boolean> {
  const r = await client.follow(`${ESAJ_ORIGIN}/esaj/portal.do?servico=740000`);
  if (r.status !== 200 || r.url.includes("/sajcas/login")) return false;
  return /logout|j_spring_security_logout|sajcas\/logout|Sair/i.test(r.body);
}

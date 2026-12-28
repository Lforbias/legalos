import dns from "node:dns";
import https from "node:https";
import http from "node:http";
import net from "node:net";
import tls from "node:tls";
import fs from "node:fs";
import { MniError } from "./xml";
import { mniHttpError, mniNetworkError } from "./transport-errors";
import { decodeSoapBody } from "./mtom";

const MAX_RESPONSE_BYTES = 20 * 1024 * 1024;
const TIMEOUT_MS = 60_000;
const allowLocal = () => process.env.NODE_ENV === "test" || process.env.MNI_ALLOW_LOCAL_ENDPOINTS === "1";

/** IP privado/loopback/link-local/metadata: o endpoint do tribunal NUNCA pode apontar para rede interna (SSRF). */
export function isPrivateAddress(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a = 0, b = 0] = ip.split(".").map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  if (net.isIPv6(ip)) {
    const l = ip.toLowerCase();
    if (l.startsWith("::ffff:")) return isPrivateAddress(l.slice(7));
    return l === "::1" || l === "::" || l.startsWith("fc") || l.startsWith("fd") || l.startsWith("fe8") || l.startsWith("fe9") || l.startsWith("fea") || l.startsWith("feb");
  }
  return true;
}

/** Valida a URL cadastrada (formato). A resolução de DNS é revalidada no momento da conexão. */
export function assertEndpointUrl(raw: string): URL {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new MniError("Endereço do serviço inválido.");
  }
  const okProto = u.protocol === "https:" || (allowLocal() && u.protocol === "http:");
  if (!okProto) throw new MniError("O endereço do serviço deve começar com https://.");
  if (u.username || u.password) throw new MniError("O endereço não pode conter usuário/senha.");
  if (!allowLocal()) {
    const host = u.hostname.replace(/^\[|\]$/g, "");
    if (net.isIP(host) || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal") || !host.includes(".")) throw new MniError("Use o nome de domínio do tribunal (não IP nem endereço interno).");
  }
  return u;
}

export const safeLookup: net.LookupFunction = (hostname, options, cb) => {
  dns.lookup(hostname, options as dns.LookupOptions, (err, address, family) => {
    if (err) return cb(err, address as never, family as never);
    const list = Array.isArray(address) ? address : [{ address: address as string, family: family as number }];
    if (!allowLocal() && list.some((a) => isPrivateAddress(a.address))) return cb(new Error("endereço interno bloqueado") as NodeJS.ErrnoException, "", 4);
    cb(null, address as never, family as never);
  });
};

function extraCas(): string[] | undefined {
  const file = process.env.MNI_EXTRA_CA_FILE?.trim();
  if (!file) return undefined;
  try {
    return [...tls.rootCertificates, fs.readFileSync(file, "utf8")];
  } catch {
    throw new MniError("Não foi possível ler o arquivo de autoridades certificadoras extras (MNI_EXTRA_CA_FILE).");
  }
}

export type Mtls = { pfx: Buffer; passphrase: string };

/** POST SOAP. Certificado A1 (mTLS) opcional. Verificação TLS sempre ligada; nada do conteúdo é registrado em log. */
export function postSoap(endpoint: string, xml: string, mtls?: Mtls, soapAction = ""): Promise<string> {
  return requestXml(endpoint, xml, mtls, soapAction);
}
/** Consulta somente o WSDL do endpoint cadastrado; sem redirects, sem seguir imports, DNS protegido. */
export function fetchWsdl(endpoint: string, mtls?: Mtls, direct = false): Promise<string> {
  const u = assertEndpointUrl(endpoint);
  if (!direct && ![...u.searchParams.keys()].some(k => k.toLowerCase() === "wsdl")) u.searchParams.set("wsdl", "");
  return requestXml(u.href, null, mtls);
}
function requestXml(endpoint: string, xml: string | null, mtls?: Mtls, soapAction = ""): Promise<string> {
  if (soapAction.length > 500 || /[\x00-\x20\x7f"\\]/.test(soapAction)) return Promise.reject(new MniError("SOAPAction inválido.", { notFiled: true }));
  const url = assertEndpointUrl(endpoint);
  const isHttps = url.protocol === "https:";
  return new Promise((resolve, reject) => {
    let connected = false; // só depois da conexão (e do TLS) o pedido pode ter chegado ao tribunal
    const body = Buffer.from(xml ?? "", "utf8");
    const opts: https.RequestOptions = {
      method: xml === null ? "GET" : "POST",
      hostname: url.hostname,
      port: url.port || (isHttps ? 443 : 80),
      path: `${url.pathname}${url.search}`,
      headers: { "content-type": "text/xml; charset=UTF-8", "content-length": body.length, soapaction: `"${soapAction}"`, accept: "text/xml, application/xml" },
      lookup: safeLookup,
      timeout: TIMEOUT_MS,
      ...(isHttps ? { rejectUnauthorized: true, ca: extraCas(), ...(mtls ? { pfx: mtls.pfx, passphrase: mtls.passphrase } : {}) } : {}),
    };
    const req = (isHttps ? https : http).request(opts, (res) => {
      const chunks: Buffer[] = [];
      let size = 0;
      res.on("data", (c: Buffer) => {
        size += c.length;
        if (size > (xml === null ? 2 * 1024 * 1024 : MAX_RESPONSE_BYTES)) {
          req.destroy();
          return reject(new MniError("Resposta do tribunal grande demais."));
        }
        chunks.push(c);
      });
      res.on("end", () => {
        let text: string;
        try {
          text = decodeSoapBody(res.headers["content-type"], Buffer.concat(chunks));
        } catch (e) {
          return reject(e);
        }
        const status = res.statusCode ?? 0;
        // SOAP Fault chega como HTTP 500 com corpo XML: deixamos o parser mostrar a mensagem
        if (status >= 200 && status < 300) return resolve(text);
        if (status === 500 && text.includes("Fault")) return resolve(text);
        reject(new MniError(mniHttpError(status, text), { notFiled: status === 401 || status === 403 }));
      });
      res.on("error", e => reject(new MniError(mniNetworkError(e))));
    });
    req.on("timeout", () => req.destroy(new MniError("O tribunal demorou demais para responder.")));
    req.on("socket", (socket) => {
      if (req.reusedSocket) connected = true;
      else socket.once(isHttps ? "secureConnect" : "connect", () => { connected = true; });
    });
    req.on("error", (e) => reject(new MniError(e instanceof MniError ? e.message : mniNetworkError(e), { notFiled: !connected })));
    req.end(body);
  });
}

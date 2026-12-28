import "./load-env";
import { db } from "../src/lib/db/client";
import { rotateKeys, type KeyPair } from "../src/lib/security/rotate-keys";

/**
 * Troca MFA_ENCRYPTION_KEY e/ou CERT_ENCRYPTION_KEY sem perder dados.
 *   Simulação (não grava):  npx tsx scripts/rotate-keys.ts
 *   Gravar:                 npx tsx scripts/rotate-keys.ts --apply
 * A chave ANTIGA é a que está em MFA_ENCRYPTION_KEY / CERT_ENCRYPTION_KEY (ambiente atual).
 * A chave NOVA vem de NEW_MFA_ENCRYPTION_KEY / NEW_CERT_ENCRYPTION_KEY (base64, 32 bytes). Informe uma ou as duas.
 * Pare o app e o robô antes de gravar; depois troque as chaves no .env.production e recrie os dois (no servidor,
 * scripts/server/rotate-secrets.sh keys faz tudo isso). STORAGE_DIR precisa apontar para os arquivos do app. Guarde as novas fora do servidor.
 */
const LABEL: Record<string, string> = {
  userMfa: "2FA", webhooks: "webhooks", datajud: "DataJud", assistant: "assistente", asaas: "Asaas", legalMail: "LegalMail", chatEmail: "e-mail do atendimento",
  certificates: "certificados", connections: "conexões MNI", whatsapp: "WhatsApp", courtCredentials: "credenciais de tribunais", clientCredentials: "cofre de clientes", pixItau: "Pix Itaú",
  portals: "acessos aos portais", sessions: "sessões de tribunal", otp: "autenticadores", itauStatement: "extrato Itaú", google: "Google Drive", signatureProvider: "Assina AI", identityFiles: "fotos de identidade",
};

function pair(oldName: string, newName: string): KeyPair | undefined {
  const next = process.env[newName]?.trim();
  if (!next) return undefined;
  const old = process.env[oldName]?.trim();
  if (!old) throw new Error(`${oldName} (chave atual) não está definida.`);
  const o = Buffer.from(old, "base64");
  const n = Buffer.from(next, "base64");
  if (o.length !== 32) throw new Error(`${oldName} deve ter 32 bytes em base64.`);
  if (n.length !== 32) throw new Error(`${newName} deve ter 32 bytes em base64 (openssl rand -base64 32).`);
  if (o.equals(n)) throw new Error(`${newName} é igual à chave atual.`);
  return { old: o, next: n };
}

(async () => {
  const apply = process.argv.includes("--apply");
  const mfa = pair("MFA_ENCRYPTION_KEY", "NEW_MFA_ENCRYPTION_KEY");
  const cert = pair("CERT_ENCRYPTION_KEY", "NEW_CERT_ENCRYPTION_KEY");
  if (!mfa && !cert) throw new Error("Informe NEW_MFA_ENCRYPTION_KEY e/ou NEW_CERT_ENCRYPTION_KEY.");
  const r = await rotateKeys(db, { mfa, cert }, { apply });
  const count = (o: Record<string, number>) => Object.entries(o).map(([k, n]) => `${LABEL[k] ?? k}: ${n}`).join("; ");
  if (r.mfa) console.log(`Chave MFA: ${count(r.mfa)}.`);
  if (r.cert) console.log(`Chave do cofre: ${count(r.cert)}.`);
  if (r.discarded) console.log(`${r.discarded} cópia(s) descartável(is) não abriram e serão apagadas (sessão, convite ou relatório).`);
  console.log(r.applied ? "GRAVADO. Agora troque as chaves no .env.production e recrie o app e o robô." : apply ? "Nada a gravar." : "SIMULAÇÃO: tudo abre com a chave antiga. Rode de novo com --apply para gravar.");
  await db.$disconnect();
})().catch((e) => {
  console.error(String(e instanceof Error ? e.message : e));
  process.exit(1);
});

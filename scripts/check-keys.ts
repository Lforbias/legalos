import "./load-env";
import { db } from "../src/lib/db/client";
import { certKey } from "../src/lib/security/pfx";
import { rotateKeys, UnreadableSecretsError } from "../src/lib/security/rotate-keys";
import { mfaKey } from "../src/lib/security/totp";

/**
 * Uso: npm run check-keys
 * Confere se as chaves atuais (MFA_ENCRYPTION_KEY, CERT_ENCRYPTION_KEY) abrem o que já foi gravado no banco.
 * Usa a mesma lista da troca de chaves, em modo simulação (não grava). Nunca imprime segredo.
 */
(async () => {
  const mk = mfaKey();
  const ck = certKey();
  console.log(`MFA_ENCRYPTION_KEY: ${mk ? "válida" : "AUSENTE ou inválida"}  |  CERT_ENCRYPTION_KEY: ${ck ? "válida" : "AUSENTE ou inválida"}\n`);
  let failures: string[] = [];
  let missing: string[] = [];
  try {
    const r = await rotateKeys(db, { ...(mk ? { mfa: { old: mk, next: mk } } : {}), ...(ck ? { cert: { old: ck, next: ck } } : {}) }, { apply: false });
    if (r.discarded) console.log(`Aviso: ${r.discarded} cópia(s) descartável(is) (sessão, convite ou relatório) não abrem com as chaves atuais.`);
  } catch (e) {
    if (!(e instanceof UnreadableSecretsError)) throw e;
    failures = e.failures;
    missing = e.missingFiles;
  }
  for (const f of failures) console.log(`FALHA  ${f.replace("chave MFA antiga", "MFA_ENCRYPTION_KEY atual").replace("chave de cofre antiga", "CERT_ENCRYPTION_KEY atual")}`);
  for (const f of missing) console.log(`SEM ARQUIVO  ${f}`);
  if (missing.length) console.log(`\n${missing.length} arquivo(s) não encontrado(s): não é problema de chave. Confira se o volume de arquivos está montado e STORAGE_DIR aponta para ele.`);
  const bad = failures.length + missing.length + (mk ? 0 : 1) + (ck ? 0 : 1);
  console.log(failures.length ? `\n${failures.length} item(ns) não abrem com as chaves atuais: foram gravados com outra chave. Veja docs/producao.md (seção "Chave trocada").` : bad ? "\nSem a chave não dá para conferir o que foi cifrado com ela." : "\nTudo abre com as chaves atuais.");
  await db.$disconnect();
  process.exit(bad ? 2 : 0);
})().catch((e) => {
  console.error(String(e instanceof Error ? e.message : e));
  process.exit(1);
});

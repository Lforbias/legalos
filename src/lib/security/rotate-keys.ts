import { randomUUID } from "node:crypto";
import { chown, readFile, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Prisma, PrismaClient } from "@prisma/client";
import { decryptSecret, encryptSecret } from "./totp";

export type KeyPair = { old: Buffer; next: Buffer };
export type RotateInput = { mfa?: KeyPair; cert?: KeyPair };
export type RotateReport = {
  mfa: { userMfa: number; webhooks: number; datajud: number; assistant: number; asaas: number; legalMail: number; chatEmail: number } | null;
  cert: { certificates: number; connections: number; whatsapp: number; courtCredentials: number; clientCredentials: number; pixItau: number; portals: number; sessions: number; otp: number; itauStatement: number; google: number; signatureProvider: number; identityFiles: number } | null;
  /** Cópias descartáveis (sessões de tribunal, link de convite, relatórios do eproc) que não abriram: são apagadas, não travam a troca. */
  discarded: number;
  applied: boolean;
};

export class UnreadableSecretsError extends Error {
  constructor(readonly failures: string[], readonly missingFiles: string[] = []) {
    super([
      "Nada foi alterado.",
      ...(failures.length ? [`Segredos que não abrem com a chave antiga:\n- ${failures.join("\n- ")}`] : []),
      ...(missingFiles.length ? [`Arquivos que não foram encontrados (confira o volume de arquivos / STORAGE_DIR):\n- ${missingFiles.join("\n- ")}`] : []),
    ].join("\n"));
  }
}

/** Arquivos cifrados no disco (fotos de documento da assinatura). */
export type SealedFiles = {
  read(key: string): Promise<string>;
  /** Grava um arquivo NOVO com o mesmo dono do antigo (a troca roda em outro contêiner, como root). */
  write(key: string, data: string, likeKey: string): Promise<void>;
  remove(key: string): Promise<void>;
};

const fileAt = (key: string) => path.resolve(process.env.STORAGE_DIR ?? path.join(process.cwd(), ".storage"), key);
const diskFiles: SealedFiles = {
  read: (key) => readFile(fileAt(key), "utf8"),
  async write(key, data, likeKey) {
    const like = await stat(fileAt(likeKey));
    await writeFile(fileAt(key), data, { flag: "wx", mode: 0o600 });
    const made = await stat(fileAt(key));
    if (made.uid !== like.uid || made.gid !== like.gid) await chown(fileAt(key), like.uid, like.gid);
  },
  remove: (key) => unlink(fileAt(key)).catch(() => undefined),
};

/**
 * Troca as chaves de cifra em repouso SEM perder dados: abre cada segredo com a chave antiga e regrava com a nova.
 * MFA_ENCRYPTION_KEY protege: 2FA, webhooks, chaves DataJud, chave da assistente, Asaas, LegalMail, e-mail do atendimento e links de convite.
 * CERT_ENCRYPTION_KEY protege: certificados, conexões MNI, acessos aos portais dos tribunais (credencial, sessões e autenticador), cofres,
 * WhatsApp, Google Drive, Itaú (Pix e extrato), Assina AI, relatórios do eproc e as fotos de identidade da assinatura.
 * Tudo ou nada: numa única transação; se QUALQUER segredo não abrir com a chave antiga, nada é gravado (evita meia-troca).
 * Com `apply: false` só confere e conta. Coluna cifrada nova precisa entrar aqui (há um teste que cobra isso).
 */
export async function rotateKeys(db: PrismaClient, input: RotateInput, opts: { apply: boolean; files?: SealedFiles }): Promise<RotateReport> {
  const report: RotateReport = { mfa: null, cert: null, discarded: 0, applied: false };
  type Tx = Prisma.TransactionClient;
  const work: ((tx: Tx) => Promise<unknown>)[] = [];
  const failures: string[] = [];
  const missingFiles: string[] = [];
  const files = opts.files ?? diskFiles;
  const newFiles: { key: string; data: string; likeKey: string }[] = [];

  /** Recifra as colunas preenchidas de uma linha; devolve null (e anota a falha) se alguma não abrir. */
  const resealer = (pair: KeyPair, keyName: string) => <T extends Record<string, string | null>>(label: string, values: T): T | null => {
    try {
      return Object.fromEntries(Object.entries(values).map(([k, v]) => [k, v ? encryptSecret(decryptSecret(v, pair.old), pair.next) : v])) as T;
    } catch {
      failures.push(`${label}: não abre com a chave ${keyName} antiga`);
      return null;
    }
  };
  const tryReseal = (pair: KeyPair, v: string) => {
    try {
      return encryptSecret(decryptSecret(v, pair.old), pair.next);
    } catch {
      report.discarded++;
      return null;
    }
  };

  if (input.mfa) {
    const pair = input.mfa;
    const re = resealer(pair, "MFA");
    const [mfas, hooks, streams, datajud, rute, asaas, legalMail, emails, invites] = await Promise.all([
      db.userMfa.findMany({ select: { userId: true, secretEnc: true, user: { select: { email: true } } } }),
      db.webhookEndpoint.findMany({ select: { id: true, secretEnc: true, previousSecretEnc: true } }),
      db.auditStream.findMany({ select: { id: true, secretEnc: true } }),
      db.organization.findMany({ where: { datajudApiKeyEnc: { not: null } }, select: { id: true, datajudApiKeyEnc: true } }),
      db.ruteSettings.findMany({ where: { apiKeyEnc: { not: null } }, select: { id: true, apiKeyEnc: true } }),
      db.feeAsaasConfig.findMany({ select: { organizationId: true, apiKeyEnc: true } }),
      db.legalMailPilot.findMany({ where: { apiKeyEnc: { not: null } }, select: { singleton: true, apiKeyEnc: true } }),
      db.$queryRaw<{ id: string; config_enc: string }[]>`SELECT id::text AS id, config_enc FROM chat_email_accounts`,
      db.invitation.findMany({ where: { tokenEnc: { not: null } }, select: { id: true, tokenEnc: true } }),
    ]);
    for (const m of mfas) {
      const data = re(`2FA do usuário ${m.user.email}`, { secretEnc: m.secretEnc });
      if (data) work.push((tx) => tx.userMfa.update({ where: { userId: m.userId }, data }));
    }
    for (const h of hooks) {
      const data = re(`webhook ${h.id}`, { secretEnc: h.secretEnc, previousSecretEnc: h.previousSecretEnc });
      if (data) work.push((tx) => tx.webhookEndpoint.update({ where: { id: h.id }, data }));
    }
    for (const s of streams) {
      const data = re("cópia da auditoria", { secretEnc: s.secretEnc });
      if (data) work.push((tx) => tx.auditStream.update({ where: { id: s.id }, data }));
    }
    for (const org of datajud) {
      const data = re(`DataJud do escritório ${org.id}`, { datajudApiKeyEnc: org.datajudApiKeyEnc });
      if (data) work.push((tx) => tx.organization.update({ where: { id: org.id }, data }));
    }
    for (const r of rute) {
      const data = re(`chave da assistente ${r.id}`, { apiKeyEnc: r.apiKeyEnc });
      if (data) work.push((tx) => tx.ruteSettings.update({ where: { id: r.id }, data }));
    }
    for (const a of asaas) {
      const data = re(`Asaas do escritório ${a.organizationId}`, { apiKeyEnc: a.apiKeyEnc });
      if (data) work.push((tx) => tx.feeAsaasConfig.update({ where: { organizationId: a.organizationId }, data: { apiKeyEnc: data.apiKeyEnc! } }));
    }
    for (const l of legalMail) {
      const data = re("chave do LegalMail", { apiKeyEnc: l.apiKeyEnc });
      if (data) work.push((tx) => tx.legalMailPilot.update({ where: { singleton: l.singleton }, data }));
    }
    for (const e of emails) {
      const data = re(`e-mail do atendimento ${e.id}`, { config: e.config_enc });
      if (data) work.push((tx) => tx.$executeRaw`UPDATE chat_email_accounts SET config_enc = ${data.config} WHERE id = ${e.id}::uuid`);
    }
    // Cópia do link de convite do portal: se não abrir, apaga (dá para convidar de novo).
    for (const i of invites) {
      const v = tryReseal(pair, i.tokenEnc!);
      work.push((tx) => tx.invitation.updateMany({ where: { id: i.id, tokenEnc: i.tokenEnc }, data: { tokenEnc: v } }));
    }
    report.mfa = { userMfa: mfas.length, webhooks: hooks.length, datajud: datajud.length, assistant: rute.length, asaas: asaas.length, legalMail: legalMail.length, chatEmail: emails.length };
  }

  if (input.cert) {
    const pair = input.cert;
    const re = resealer(pair, "de cofre");

    const certs = (await db.certificate.findMany({ select: { id: true, pfxEnc: true, passEnc: true, revokedAt: true } })).filter((c) => !c.revokedAt && (c.pfxEnc || c.passEnc)); // revogado: o conteúdo já foi apagado
    for (const c of certs) {
      const data = re(`certificado ${c.id}`, { pfxEnc: c.pfxEnc, passEnc: c.passEnc });
      if (data) work.push((tx) => tx.certificate.update({ where: { id: c.id }, data }));
    }
    const conns = await db.courtConnection.findMany({ select: { id: true, secretEnc: true } });
    for (const c of conns) {
      const data = re(`conexão ${c.id}`, { secretEnc: c.secretEnc });
      if (data) work.push((tx) => tx.courtConnection.update({ where: { id: c.id }, data }));
    }

    const accesses = await db.portalAccess.findMany({ select: { id: true, secretEnc: true } });
    for (const a of accesses) {
      const data = re(`acesso ao tribunal ${a.id}`, { secretEnc: a.secretEnc });
      if (data) work.push((tx) => tx.portalAccess.updateMany({ where: { id: a.id }, data }));
    }
    const identities = await db.portalIdentity.findMany({ select: { id: true, secretEnc: true, ssoCookiesEnc: true } });
    for (const i of identities) {
      const data = re(`credencial do PJe ${i.id}`, { secretEnc: i.secretEnc });
      if (!data) continue;
      const sso = i.ssoCookiesEnc ? tryReseal(pair, i.ssoCookiesEnc) : null;
      work.push((tx) => tx.portalIdentity.updateMany({ where: { id: i.id }, data: { ...data, ssoCookiesEnc: sso, ...(sso ? {} : { ssoExpiresAt: null }) } }));
    }
    const sessions = await db.portalSession.findMany({ select: { accessId: true, cookiesEnc: true } });
    for (const s of sessions) {
      const v = tryReseal(pair, s.cookiesEnc);
      work.push((tx) => (v ? tx.portalSession.updateMany({ where: { accessId: s.accessId }, data: { cookiesEnc: v } }) : tx.portalSession.deleteMany({ where: { accessId: s.accessId } })));
    }
    const otps = await db.courtOtpAuthenticator.findMany({ where: { revokedAt: null }, select: { id: true, secretEnc: true } });
    for (const o of otps) {
      const data = re(`autenticador de tribunal ${o.id}`, { secretEnc: o.secretEnc });
      if (data) work.push((tx) => tx.courtOtpAuthenticator.update({ where: { id: o.id }, data }));
    }
    const reports = await db.robotJob.findMany({ where: { summary: { path: ["eprocReportsEnc"], string_starts_with: "v1." } }, select: { id: true, summary: true } });
    for (const j of reports) {
      const { eprocReportsEnc, ...summary } = j.summary as Record<string, Prisma.InputJsonValue>;
      const v = tryReseal(pair, String(eprocReportsEnc));
      work.push((tx) => tx.robotJob.updateMany({ where: { id: j.id }, data: { summary: { ...summary, ...(v ? { eprocReportsEnc: v } : {}) } } }));
    }

    const wa = (await db.whatsappAccount.findMany({ select: { id: true, tokenEnc: true } })).filter((w) => w.tokenEnc); // conexão por QR-Code: não há token
    for (const w of wa) {
      const data = re(`WhatsApp ${w.id}`, { tokenEnc: w.tokenEnc });
      if (data) work.push((tx) => tx.whatsappAccount.update({ where: { id: w.id }, data }));
    }
    const qr = await db.whatsappQrAuth.findMany({ select: { accountId: true, key: true, valueEnc: true } });
    for (const q of qr) {
      const data = re(`WhatsApp QR ${q.accountId}/${q.key}`, { valueEnc: q.valueEnc });
      if (data) work.push((tx) => tx.whatsappQrAuth.update({ where: { accountId_key: { accountId: q.accountId, key: q.key } }, data }));
    }
    const queued = await db.whatsappHistoryQueue.findMany({ select: { accountId: true, waMessageId: true, payloadEnc: true } });
    for (const q of queued) {
      const data = re(`Fila de histórico do WhatsApp ${q.accountId}`, { payloadEnc: q.payloadEnc });
      if (data) work.push((tx) => tx.whatsappHistoryQueue.updateMany({ where: { accountId: q.accountId, waMessageId: q.waMessageId }, data }));
    }
    const refs = await db.whatsappMessage.findMany({ where: { mediaRef: { not: null } }, select: { id: true, mediaRef: true } });
    for (const r of refs) {
      const data = re(`Arquivo pendente do WhatsApp ${r.id}`, { mediaRef: r.mediaRef });
      if (data) work.push((tx) => tx.whatsappMessage.updateMany({ where: { id: r.id }, data }));
    }

    const courtCreds = await db.courtCredential.findMany({ select: { id: true, secretEnc: true } });
    for (const c of courtCreds) {
      const data = re(`credencial de tribunal ${c.id}`, { secretEnc: c.secretEnc });
      if (data) work.push((tx) => tx.courtCredential.update({ where: { id: c.id }, data }));
    }
    const clientCreds = await db.clientCredential.findMany({ select: { id: true, secretEnc: true } });
    for (const c of clientCreds) {
      const data = re(`cofre de cliente ${c.id}`, { secretEnc: c.secretEnc });
      if (data) work.push((tx) => tx.clientCredential.update({ where: { id: c.id }, data }));
    }
    const pixCfgs = await db.feeItauPixConfig.findMany({ select: { id: true, clientIdEnc: true, clientSecretEnc: true, certEnc: true, keyEnc: true } });
    for (const { id, ...enc } of pixCfgs) {
      const data = re(`Pix Itaú ${id}`, enc);
      if (data) work.push((tx) => tx.feeItauPixConfig.update({ where: { id }, data }));
    }
    const statements = await db.itauStatementConfig.findMany({ select: { id: true, clientIdEnc: true, clientSecretEnc: true, certEnc: true, keyEnc: true } });
    for (const { id, ...enc } of statements) {
      const data = re(`extrato Itaú ${id}`, enc);
      if (data) work.push((tx) => tx.itauStatementConfig.update({ where: { id }, data }));
    }
    const google = await db.googleIntegration.findMany({ select: { organizationId: true, clientSecretEnc: true, refreshTokenEnc: true } });
    for (const { organizationId, ...enc } of google) {
      const data = re(`Google Drive do escritório ${organizationId}`, enc);
      if (data) work.push((tx) => tx.googleIntegration.update({ where: { organizationId }, data }));
    }
    const providers = await db.signatureProviderAccount.findMany({ select: { id: true, apiKeyEnc: true, webhookSecretEnc: true } });
    for (const { id, ...enc } of providers) {
      const data = re(`Assina AI ${id}`, enc);
      if (data) work.push((tx) => tx.signatureProviderAccount.update({ where: { id }, data }));
    }

    // Arquivos: grava uma cópia com nome novo e aponta para ela na mesma transação; o antigo só sai depois de gravar tudo.
    const identityFiles = await db.signatureIdentityFile.findMany({ where: { purgedAt: null }, select: { id: true, organizationId: true, storageKey: true } });
    for (const f of identityFiles) {
      let sealed: string;
      try {
        sealed = await files.read(f.storageKey);
      } catch {
        missingFiles.push(`foto de identidade ${f.id}`);
        continue;
      }
      const data = re(`foto de identidade ${f.id}`, { sealed });
      if (!data) continue;
      const key = `${f.organizationId}/${randomUUID()}`;
      newFiles.push({ key, data: data.sealed!, likeKey: f.storageKey });
      work.push((tx) => tx.signatureIdentityFile.update({ where: { id: f.id }, data: { storageKey: key } }));
    }

    report.cert = {
      certificates: certs.length, connections: conns.length, whatsapp: wa.length + qr.length, courtCredentials: courtCreds.length, clientCredentials: clientCreds.length, pixItau: pixCfgs.length,
      portals: accesses.length + identities.length, sessions: sessions.length, otp: otps.length, itauStatement: statements.length, google: google.length, signatureProvider: providers.length, identityFiles: identityFiles.length,
    };
  }

  if (failures.length || missingFiles.length) throw new UnreadableSecretsError(failures, missingFiles);
  if (opts.apply && work.length) {
    const written: string[] = [];
    try {
      for (const f of newFiles) {
        await files.write(f.key, f.data, f.likeKey);
        written.push(f.key);
      }
      await db.$transaction(async (tx) => {
        for (const w of work) await w(tx);
      }, { maxWait: 30_000, timeout: 10 * 60_000 });
    } catch (e) {
      for (const key of written) await files.remove(key);
      throw e;
    }
    for (const f of newFiles) await files.remove(f.likeKey);
    report.applied = true;
  }
  return report;
}

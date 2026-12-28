import { db } from "@/lib/db/client";

/**
 * A troca de chaves é global: ela recusa gravar se QUALQUER segredo do banco não abrir com a chave antiga. Os testes que a
 * usam apagam antes o que outros arquivos deixaram cifrado com outras chaves. `keepOrgs` preserva o WhatsApp desses escritórios.
 */
export async function clearSealedLeftovers(keepOrgs: string[] = []) {
  await db.organization.updateMany({ data: { datajudApiKeyEnc: null } });
  await db.webhookEndpoint.deleteMany({});
  await db.userMfa.deleteMany({ where: { user: { memberships: { none: { organizationId: { in: keepOrgs } } } } } });
  await db.courtConnection.deleteMany({});
  await db.certificate.deleteMany({});
  await db.clientCredential.deleteMany({});
  await db.courtCredential.deleteMany({});
  await db.whatsappAccount.deleteMany({ where: { organizationId: { notIn: keepOrgs } } });
  await db.feeItauPixConfig.deleteMany({});
  await db.portalSession.deleteMany({});
  await db.portalAccess.deleteMany({});
  await db.portalIdentity.deleteMany({});
  await db.courtOtpAuthenticator.deleteMany({});
  await db.robotJob.deleteMany({});
  await db.whatsappHistoryQueue.deleteMany({ where: { account: { organizationId: { notIn: keepOrgs } } } });
  await db.whatsappMessage.updateMany({ where: { organizationId: { notIn: keepOrgs } }, data: { mediaRef: null } });
  await db.ruteSettings.updateMany({ data: { apiKeyEnc: null } });
  await db.feeAsaasConfig.deleteMany({});
  await db.legalMailPilot.updateMany({ data: { apiKeyEnc: null } });
  await db.$executeRaw`DELETE FROM chat_email_accounts`;
  await db.itauStatementConfig.deleteMany({});
  await db.googleIntegration.deleteMany({});
  await db.signatureProviderAccount.deleteMany({});
  await db.signatureIdentityFile.deleteMany({});
}

/**
 * Trabalho do robô para o e-SAJ (TJSP) com o certificado A1 da credencial única do advogado.
 * Só HTTP (sem navegador). Nesta etapa: testar o login e confirmar que o portal abre.
 * Não acessa intimações nem documentos.
 */
import { db } from "@/lib/db/client";
import { createEsajSigner, esajCertificateLogin, esajSessionAlive, esajSessionClient } from "@/lib/robots/esaj/cas-login";
import { certKey } from "@/lib/security/pfx";
import { audit } from "@/server/services/audit.service";
import { getCertificateMaterial } from "@/server/services/certificate.service";
import { effectiveCredential } from "@/server/services/portal-access.service";
import { resolveTenantContext } from "@/server/services/tenant.service";

type Level = "INFO" | "SUCCESS" | "WARN" | "ERROR";
const MAX_ATTEMPTS = 3;

/** Falha de rede ou de tempo do próprio fetch (não é resposta do tribunal). */
const isNetworkError = (e: unknown) => e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError" || /fetch failed|ECONN|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|terminated|socket/i.test(e.message));

type EsajJob = { id: string; kind: string; attempts: number; access: { id: string; organizationId: string; userId: string; enabled: boolean; system: string; target: string; secretEnc: string; certificateId: string | null; authMethod: string; identity: { secretEnc: string; certificateId: string | null; authMethod: string } | null } };

export async function runEsajJob(args: {
  job: EsajJob;
  now: () => Date;
  recordProgress: (message: string, level?: Level) => Promise<void>;
  finishJob: (status: string, message: string, summary?: object) => Promise<void>;
  fetchImpl?: typeof fetch;
}): Promise<{ status: string }> {
  const { job, now, recordProgress, finishJob } = args;
  const access = job.access;
  const needsAction = async (msg: string, code: string, status: "NEEDS_ACTION" | "ERROR" = "NEEDS_ACTION") => {
    await finishJob("FAILED", msg, { code });
    await db.portalAccess.update({ where: { id: access.id }, data: { status, statusMessage: msg, statusAt: now() } });
    await audit({ action: "portal_access.login_fail", organizationId: access.organizationId, userId: access.userId, resourceType: "portal_access", resourceId: access.id, metadata: { system: access.system, target: access.target, kind: job.kind, code }, result: "FAILURE" });
    return { status: "FAILED" };
  };

  /** Falha transitória: tenta de novo (cabe na validade do pedido); só depois de 3 tentativas vira erro. */
  const transient = async (msg: string, code: string) => {
    const retry = job.attempts < MAX_ATTEMPTS;
    const wait = 2 ** Math.max(1, job.attempts) * 60_000; // 2 min, 4 min
    const nextAttemptAt = new Date(now().getTime() + wait);
    const message = `${msg} ${retry ? "Nova tentativa automática em instantes." : "Use \"Testar acesso\" mais tarde."}`.slice(0, 400);
    if (retry) await db.robotJob.update({ where: { id: job.id }, data: { runAfter: nextAttemptAt } });
    await finishJob(retry ? "QUEUED" : "FAILED", message, { code });
    await db.portalAccess.update({ where: { id: access.id }, data: { status: retry ? "CONNECTING" : "ERROR", statusMessage: message, statusAt: now(), failureCount: { increment: 1 }, nextAttemptAt: retry ? nextAttemptAt : null } });
    return { status: retry ? "QUEUED" : "FAILED" };
  };

  if (job.kind !== "LOGIN_TEST") return needsAction("No e-SAJ, por enquanto, o robô só testa o login.", "UNSUPPORTED", "ERROR");
  if (!access.enabled) return needsAction("Este acesso está desligado.", "DISABLED", "ERROR");
  if (!certKey()) return needsAction("O cofre não está configurado neste sistema.", "VAULT", "ERROR");
  const credential = effectiveCredential(access);
  if (!credential.certificateId || credential.authMethod !== "CERTIFICATE") return needsAction("O e-SAJ usa o certificado da credencial do PJe: cadastre um certificado A1 nela.", "CERTIFICATE_REQUIRED");
  const tenant = await resolveTenantContext(access.userId, access.organizationId, {});
  if (!tenant) return needsAction("A pessoa não tem mais acesso ativo a este escritório.", "CERTIFICATE_REJECTED");

  let material: Awaited<ReturnType<typeof getCertificateMaterial>> | null = null;
  try {
    material = await getCertificateMaterial(tenant, credential.certificateId, "portal:login", null, "portal");
    const signer = createEsajSigner(material.pfx, material.passphrase);
    await recordProgress("Certificado aberto em memória; assinando o desafio do login do e-SAJ (dados privados ocultos).");
    const client = esajSessionClient({ ...(args.fetchImpl ? { fetchImpl: args.fetchImpl } : {}) });
    const r = await esajCertificateLogin(client, signer);
    if (!r.ok) {
      await recordProgress(r.message, "WARN");
      if (r.code === "BLOCKED" || r.code === "HTTP") return transient(r.message, r.code);
      return needsAction(r.message, r.code);
    }
    const alive = await esajSessionAlive(client);
    const msg = alive ? "Login no e-SAJ com certificado aceito; portal aberto." : "Login no e-SAJ aceito, mas o portal não confirmou a sessão.";
    await recordProgress(msg, alive ? "SUCCESS" : "WARN");
    if (!alive) return needsAction(msg, "SESSION_NOT_CONFIRMED", "ERROR");
    await finishJob("DONE", msg, { code: "OK" });
    await db.portalAccess.update({ where: { id: access.id }, data: { status: "CONNECTED", statusMessage: msg, statusAt: now(), lastLoginAt: now(), failureCount: 0, nextAttemptAt: null } });
    await audit({ action: "portal_access.login_ok", organizationId: access.organizationId, userId: access.userId, resourceType: "portal_access", resourceId: access.id, metadata: { system: access.system, target: access.target, kind: job.kind, code: "OK" }, result: "SUCCESS" });
    return { status: "DONE" };
  } catch (e) {
    const msg = e instanceof Error ? e.message.slice(0, 300) : "Falha no login do e-SAJ.";
    if (isNetworkError(e)) return transient("Não foi possível falar com o e-SAJ agora (rede ou demora).", "NETWORK");
    return needsAction(msg, "INTERNAL", "ERROR");
  } finally {
    material?.pfx.fill(0);
  }
}
